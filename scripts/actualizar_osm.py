#!/usr/bin/env python3
"""Renueva los extractos OSM nacionales desde Geofabrik.

Descarga los PBF latest de España y Canarias, reconstruye
data/espana-osm.json y data/infraestructura-osm.json y, si algo falla,
restaura la instantánea anterior. No inventa geometría ni estados en vivo.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SPAIN_LATEST = 'https://download.geofabrik.de/europe/spain-latest.osm.pbf'
CANARY_LATEST = 'https://download.geofabrik.de/africa/canary-islands-latest.osm.pbf'
DATED_PBF = re.compile(r'(?:spain|canary-islands)-(\d{2})(\d{2})(\d{2})\.osm\.pbf(?:$|\?)')
NETWORK = ROOT / 'data/espana-osm.json'
INFRA = ROOT / 'data/infraestructura-osm.json'
OVERVIEW = ROOT / 'data/espana-osm-resumen.json'


def snapshot_date_from_url(url: str) -> str:
    match = DATED_PBF.search(url.split('#')[0])
    if not match:
        raise ValueError(f'No se pudo leer la fecha OSM en {url}')
    year, month, day = match.groups()
    return f'20{year}-{month}-{day}'


def resolve_dated_url(latest_url: str) -> str:
    result = subprocess.run(
        ['curl', '--silent', '--show-error', '--location', '--head', '--max-redirs', '5',
         '--proto', '=https', '--connect-timeout', '20', '--max-time', '60', latest_url],
        check=True, capture_output=True, text=True,
    )
    locations = re.findall(r'(?im)^location:\s*(\S+)', result.stdout)
    final = locations[-1] if locations else latest_url
    if final.startswith('/'):
        final = 'https://download.geofabrik.de' + final
    snapshot_date_from_url(final)
    return final


def download(url: str, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ['curl', '--fail', '--silent', '--show-error', '--location', '--proto', '=https',
         '--connect-timeout', '20', '--max-time', '900', '--retry', '4', '--retry-delay', '4',
         '-o', str(destination), url],
        check=True,
    )
    if destination.stat().st_size < 1_000_000:
        raise RuntimeError(f'Descarga demasiado pequeña: {destination}')


def run(command: list[str]) -> None:
    print('+', ' '.join(command), flush=True)
    subprocess.run(command, check=True)


def validate_outputs(expected_date: str) -> None:
    network = json.loads(NETWORK.read_text(encoding='utf-8'))
    infra = json.loads(INFRA.read_text(encoding='utf-8'))
    if network.get('source_date') != expected_date or infra.get('source_date') != expected_date:
        raise RuntimeError('La fecha OSM generada no coincide con el extracto descargado.')
    if not isinstance(network.get('features'), list) or len(network['features']) < 30000:
        raise RuntimeError('El extracto nacional OSM es demasiado pequeño o no es válido.')
    if network.get('missing_node_references'):
        raise RuntimeError('El extracto nacional tiene referencias de nodos ausentes.')
    if not isinstance(infra.get('features'), list) or infra.get('counts', {}).get('signal', 0) < 500:
        raise RuntimeError('La infraestructura OSM no contiene suficientes señales.')
    if infra.get('license') != network.get('license'):
        raise RuntimeError('La licencia OSM no coincide entre extractos.')


def restore(backup_dir: Path) -> None:
    for name in ('espana-osm.json', 'infraestructura-osm.json', 'espana-osm-resumen.json'):
        source = backup_dir / name
        if source.exists():
            shutil.copy2(source, ROOT / 'data' / name)


def refresh(work_dir: Path) -> str:
    spain_url = resolve_dated_url(SPAIN_LATEST)
    canary_url = resolve_dated_url(CANARY_LATEST)
    spain_date = snapshot_date_from_url(spain_url)
    canary_date = snapshot_date_from_url(canary_url)
    if spain_date != canary_date:
        raise RuntimeError(f'Las fechas Geofabrik no coinciden: España {spain_date}, Canarias {canary_date}.')
    spain_pbf = work_dir / Path(spain_url).name
    canary_pbf = work_dir / Path(canary_url).name
    print(f'Descargando {spain_url}', flush=True)
    download(spain_url, spain_pbf)
    print(f'Descargando {canary_url}', flush=True)
    download(canary_url, canary_pbf)
    run([
        sys.executable, str(ROOT / 'scripts/importar_espana_osm.py'),
        str(spain_pbf), str(canary_pbf),
        '--date', spain_date,
        '--spain-source', spain_url,
        '--canary-source', canary_url,
    ])
    filtered = []
    for pbf in (spain_pbf, canary_pbf):
        ways = work_dir / f'{pbf.stem}-ways.osm.pbf'
        nodes = work_dir / f'{pbf.stem}-infra.osm.pbf'
        run(['osmium', 'tags-filter', '-R', str(pbf),
             'w/railway=rail,narrow_gauge,subway,light_rail,tram', '-o', str(ways), '--overwrite'])
        run(['osmium', 'tags-filter', '-R', str(pbf),
             'n/railway=signal,switch,level_crossing,crossing,milestone', '-o', str(nodes), '--overwrite'])
        filtered.append((ways, nodes))
        pbf.unlink(missing_ok=True)
    run([
        sys.executable, str(ROOT / 'scripts/importar_infraestructura_osm.py'),
        '--ways', str(filtered[0][0]), str(filtered[1][0]),
        '--nodes', str(filtered[0][1]), str(filtered[1][1]),
        '--date', spain_date,
    ])
    validate_outputs(spain_date)
    run([sys.executable, str(ROOT / 'scripts/generar_resumen_osm.py')])
    return spain_date


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work-dir', type=Path, help='Directorio temporal para los PBF')
    args = parser.parse_args()
    backup_dir = Path(tempfile.mkdtemp(prefix='vialab-osm-backup-'))
    shutil.copy2(NETWORK, backup_dir / NETWORK.name)
    shutil.copy2(INFRA, backup_dir / INFRA.name)
    shutil.copy2(OVERVIEW, backup_dir / OVERVIEW.name)
    work_dir = args.work_dir or Path(tempfile.mkdtemp(prefix='vialab-osm-work-'))
    work_dir.mkdir(parents=True, exist_ok=True)
    try:
        date = refresh(work_dir)
    except Exception as error:
        restore(backup_dir)
        raise SystemExit(f'No se renovó la instantánea OSM: {error}') from error
    print(f'Instantánea OSM renovada · {date}', flush=True)


if __name__ == '__main__':
    main()
