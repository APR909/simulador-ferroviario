#!/usr/bin/env python3
"""Empaqueta la demo en un HTML: lógica, CSS, Leaflet y muestra OSM integrados.
El mapa base de teselas sigue requiriendo red; la geometría de vías funciona sin ella.
"""
import json
import re
from pathlib import Path

root = Path(__file__).resolve().parent.parent
html = (root / 'index.html').read_text(encoding='utf-8')
leaflet_css = (root / 'vendor/leaflet.css').read_text(encoding='utf-8')
maplibre_css = (root / 'vendor/maplibre-gl.css').read_text(encoding='utf-8')
style = (root / 'styles.css').read_text(encoding='utf-8')
leaflet_js = (root / 'vendor/leaflet.js').read_text(encoding='utf-8')
modules = []
for name in ('i18n.js', 'host.js', 'cluster.js', 'realtime.js', 'live-placement.js', 'timetable.js', 'renfe-rt.js', 'live-source.js', 'live-motion.js', 'infrastructure.js', 'theme.js', 'limitations.js', 'cancellations.js', 'route-track.js', 'map-popup.js', 'map-overlay.js', 'national.js', 'timetable-follow.js', 'timetable-lines.js', 'timetable-focus.js', 'focus-alerts.js', 'corridor-alerts.js', 'live-journeys.js', 'timetable-ui.js', 'app.js'):
    code = (root / 'src' / name).read_text(encoding='utf-8')
    code = re.sub(r'^import .+? from [\'"].+?[\'"];\s*$', '', code, flags=re.MULTILINE)
    code = re.sub(r'^export (?=(?:async )?(?:function|class|const|let|var)\b)', '', code, flags=re.MULTILINE)
    modules.append(f'\n// --- {name} ---\n{code}')
embedded_spain = json.dumps(json.loads((root / 'data/espana-osm.json').read_text(encoding='utf-8')), ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')
embedded_infrastructure = json.dumps(json.loads((root / 'data/infraestructura-osm.json').read_text(encoding='utf-8')), ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')
embedded_ltv = json.dumps(json.loads((root / 'data/limitaciones-adif.json').read_text(encoding='utf-8')), ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')
embedded_timetable = json.dumps(json.loads((root / 'data/itinerarios-renfe.json').read_text(encoding='utf-8')), ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')
embedded_alert_routes = json.dumps(json.loads((root / 'data/avisos-rutas-cercanias.json').read_text(encoding='utf-8')), ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')
embedded_overlay = json.dumps(json.loads((root / 'data/mapa-overlay.json').read_text(encoding='utf-8')), ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')

def js_string(path):
    source = (root / path).read_text(encoding='utf-8')
    source = re.sub(r'\n//# sourceMappingURL=.*?\s*$', '', source)
    return json.dumps(source, ensure_ascii=True).replace('<', '\\u003c')

# The blob URLs make the vector renderer and its worker self-contained even
# when this single file is opened from disk. Basemap tiles still need network.
embedded_maplibre = (
    '<script>try { const jsUrl = source => URL.createObjectURL(new Blob([source], {type:"text/javascript"}));'
    'window.RAIL_BASEMAP_URLS = {'
    'library:jsUrl(' + js_string('vendor/maplibre-gl.mjs') + '),'
    # Browsers can block module workers under file://. The classic worker is
    # bundled from the same MapLibre version and .cjs selects classic mode.
    'worker:jsUrl(' + js_string('vendor/maplibre-gl-worker.classic.js') + ') + "#worker.cjs",'
    'plugin:jsUrl(' + js_string('vendor/leaflet-maplibre-gl.js') + ')};'
    '} catch (_) { /* Railway overlays still work without a basemap. */ }</script>\n'
)
def replace_required(content, old, new):
    if old not in content:
        raise SystemExit(f'No se encontró el recurso que debe integrarse: {old}')
    return content.replace(old, new, 1)

html = replace_required(html, '<link rel="stylesheet" href="vendor/leaflet.css">', f'<style>\n{leaflet_css}\n</style>')
html = replace_required(html, '<link rel="stylesheet" href="vendor/maplibre-gl.css">', f'<style>\n{maplibre_css}\n</style>')
html = replace_required(html, '<link rel="stylesheet" href="styles.css?v=43">', f'<style>\n{style}\n</style>')
html = replace_required(html, '<script src="vendor/leaflet.js"></script>', '<script>\n' + leaflet_js.replace('</script', '<\\/script') + '\n</script>')
html = replace_required(html, '<script type="module" src="src/app.js?v=44"></script>', '<script>window.RAIL_SPAIN_SAMPLE = ' + embedded_spain + '; window.RAIL_INFRASTRUCTURE = ' + embedded_infrastructure + '; window.RAIL_LTV_SAMPLE = ' + embedded_ltv + '; window.RAIL_TIMETABLE_SAMPLE = ' + embedded_timetable + '; window.RAIL_OVERLAY_SAMPLE = ' + embedded_overlay + '; window.RAIL_ALERT_ROUTES = ' + embedded_alert_routes + ';</script>\n' + embedded_maplibre + '<script type="module">\n' + ''.join(modules).replace('</script', '<\\/script') + '\n</script>')
# El HTML autocontenido debe funcionar sin red: se quita la baliza de analíticas.
html = re.sub(r'[ \t]*<!-- Cloudflare Web Analytics -->.*?<!-- End Cloudflare Web Analytics -->\s*', '', html, flags=re.DOTALL)
# Abierto desde el disco no tiene al lado las páginas legales: sus enlaces apuntan a la web publicada.
for page in ('aviso-legal.html', 'privacidad.html'):
    needle = f'class="legal-link" href="{page}"'
    if html.count(needle) != 2:
        raise SystemExit(f'Se esperaban 2 enlaces legales a {page} en el HTML autocontenido.')
    html = html.replace(needle, f'class="legal-link" href="https://vialab.pages.dev/{page}" target="_blank" rel="noopener noreferrer"')
output = root / 'simulador.html'
output.write_text(html, encoding='utf-8')
print(f'Generado {output} ({output.stat().st_size:,} bytes)')
