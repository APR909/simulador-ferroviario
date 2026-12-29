#!/usr/bin/env python3
"""Prepara los archivos públicos para GitHub Pages o Cloudflare Pages.

Las rutas de la aplicación son relativas, así que el mismo contenido sirve en
ambos alojamientos. Cloudflare Pages es el sitio principal; con --principal-cloudflare
la copia de GitHub Pages apunta su URL canónica allí y redirige si responde.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
FILES = ('index.html', 'styles.css', 'simulador.html', 'aviso-legal.html', 'privacidad.html',
         'legal-datos.js', 'og-preview.png', 'favicon.svg', 'favicon.ico',
         'favicon-32.png', 'apple-touch-icon.png', 'robots.txt', 'sitemap.xml')
DIRS = ('src', 'data', 'vendor')
NEEDLE = '<script>try { document.documentElement.dataset.theme'
DEFAULT_PROXY = 'https://vialab-live.vialab-live.workers.dev'
GITHUB_SITE = 'https://apr909.github.io/simulador-ferroviario/'
CLOUDFLARE_SITE = 'https://vialab.pages.dev/'
CLOUDFLARE_MAX_BYTES = 25 * 1024 * 1024
HEADERS = """/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
/vialab-ok.txt
  Access-Control-Allow-Origin: *
  Cache-Control: no-store
"""
PROBE = 'vialab-ok'
IMMUTABLE = '  Cache-Control: public, max-age=31536000, immutable\n'
ASSET_REF = re.compile(r'''(["'])((?:\.\./|\./)?(?:src/|vendor/)?[\w-]+\.(?:m?js|css))(?:\?v=\w+)?\1''')
# Solo se ejecuta en GitHub Pages, así que no puede entrar en bucle.
FAILOVER = """<script>(function () {
  var primary = 'https://vialab.pages.dev', base = '/simulador-ferroviario';
  if (location.hostname !== 'apr909.github.io' || location.pathname.indexOf(base) !== 0) return;
  if (new URLSearchParams(location.search).has('nofailover')) return;
  var controller = new AbortController(), timer = setTimeout(function () { controller.abort(); }, 2500);
  fetch(primary + '/vialab-ok.txt', { cache: 'no-store', credentials: 'omit', signal: controller.signal })
    .then(function (r) { return r.ok ? r.text() : ''; })
    .then(function (text) {
      clearTimeout(timer);
      if (text.trim() !== 'vialab-ok' || controller.signal.aborted) return;
      var path = location.pathname.slice(base.length) || '/';
      location.replace(primary + path + location.search + location.hash);
    })
    .catch(function () { clearTimeout(timer); });
})();</script>
  """
NOT_FOUND = ('<!doctype html><html lang="es"><meta charset="utf-8"><title>404 · Vía Lab</title>'
             '<p>Página no encontrada. <a href="/">Volver a Vía Lab</a></p></html>\n')


def proxy_origin(value):
    parsed = urlparse((value or '').strip() or DEFAULT_PROXY)
    if parsed.scheme != 'https' or not parsed.netloc or parsed.username or parsed.password:
        raise SystemExit('VIALAB_LIVE_PROXY debe ser un origen HTTPS público.')
    return parsed.scheme + '://' + parsed.netloc


def version_assets(output):
    """Pone el mismo ?v=<hash> en cada referencia a JS y CSS y devuelve sus cabeceras.

    El hash cubre todo el código: si cambia cualquier archivo cambian todas las
    URL, y un módulo importado desde varios sitios conserva una única URL.
    """
    assets = sorted(p for p in [*output.glob('*.js'), *output.glob('*.css'), *output.glob('src/*'), *output.glob('vendor/*')]
                    if p.suffix in ('.js', '.mjs', '.css'))
    digest = hashlib.sha256()
    for path in assets:
        digest.update(path.relative_to(output).as_posix().encode() + b'\0' + path.read_bytes())
    version = digest.hexdigest()[:12]
    known = {asset.resolve(): asset.relative_to(output).as_posix() for asset in assets}
    versioned = set()
    for path in [*output.glob('*.html'), *output.glob('src/*.js')]:
        def stamp(match):
            quote, ref = match.groups()
            name = known.get((path.parent / ref).resolve())
            if not name:
                return match.group(0)
            versioned.add(name)
            return f'{quote}{ref}?v={version}{quote}'
        path.write_text(ASSET_REF.sub(stamp, path.read_text(encoding='utf-8')), encoding='utf-8', newline='\n')
    return ''.join(f'/{name}\n{IMMUTABLE}' for name in sorted(versioned))


def build(output, proxy='', cloudflare=False, root=ROOT, primary_cloudflare=False):
    insert = ('<script>window.VIALAB_LIVE_PROXY = ' + json.dumps(proxy_origin(proxy)) + ';</script>\n  '
              '<script>window.VIALAB_STATIC_HOST = true;</script>\n  ' + NEEDLE)
    if output.exists():
        shutil.rmtree(output)
    output.mkdir(parents=True)
    for name in FILES:
        # El HTML autocontenido roza el límite de 25 MiB por archivo de Cloudflare Pages.
        if not (cloudflare and name == 'simulador.html'):
            shutil.copy2(root / name, output / name)
    for name in DIRS:
        shutil.copytree(root / name, output / name)
    for name in ('index.html', 'simulador.html'):
        path = output / name
        if not path.exists():
            continue
        text = path.read_text(encoding='utf-8')
        if NEEDLE not in text:
            raise SystemExit(f'No se pudo marcar la publicación estática en {name}.')
        head = FAILOVER + insert if primary_cloudflare and not cloudflare and name == 'index.html' else insert
        path.write_text(text.replace(NEEDLE, head, 1), encoding='utf-8', newline='\n')
    # Las páginas legales del espejo de GitHub Pages redirigen a Cloudflare conservando su ruta.
    if primary_cloudflare and not cloudflare:
        for name in ('aviso-legal.html', 'privacidad.html'):
            path = output / name
            text = path.read_text(encoding='utf-8')
            if NEEDLE not in text:
                raise SystemExit(f'No se pudo añadir la redirección en {name}.')
            path.write_text(text.replace(NEEDLE, FAILOVER + NEEDLE, 1), encoding='utf-8', newline='\n')
    if cloudflare or primary_cloudflare:
        for name in ('index.html', 'robots.txt', 'sitemap.xml'):
            path = output / name
            path.write_text(path.read_text(encoding='utf-8').replace(GITHUB_SITE, CLOUDFLARE_SITE), encoding='utf-8', newline='\n')
    if cloudflare:
        (output / 'vialab-ok.txt').write_text(PROBE, encoding='utf-8')
        (output / '_headers').write_text(HEADERS + version_assets(output), encoding='utf-8', newline='\n')
        # Sin 404.html, Cloudflare Pages responde a rutas inexistentes con index.html.
        (output / '404.html').write_text(NOT_FOUND, encoding='utf-8', newline='\n')
        for path in output.rglob('*'):
            if path.is_file() and path.stat().st_size > CLOUDFLARE_MAX_BYTES:
                raise SystemExit(f'{path} supera los 25 MiB por archivo de Cloudflare Pages.')
    return output


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--cloudflare', action='store_true')
    parser.add_argument('--principal-cloudflare', action='store_true')
    args = parser.parse_args()
    print(f'Publicación preparada en {build(args.output, os.environ.get("VIALAB_LIVE_PROXY", ""), args.cloudflare, primary_cloudflare=args.principal_cloudflare)}')
