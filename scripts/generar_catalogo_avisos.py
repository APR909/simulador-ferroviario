#!/usr/bin/env python3
"""Catálogo compacto de rutas de Cercanías para situar los avisos GTFS-RT.

Los avisos de Renfe identifican rutas con route_id (p. ej. 30T0009C5). El
horario publicado en la aplicación solo conserva el nombre corto (C5), que se
repite en varios núcleos. Este catálogo guarda, por núcleo y nombre corto, las
estaciones de esas rutas para saber a qué línea de la aplicación corresponde.

Uso: python scripts/generar_catalogo_avisos.py [--zip fomento_transit.zip]
"""
import argparse
import csv
import io
import json
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GTFS_URL = 'https://ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip'
OUTPUT = ROOT / 'data' / 'avisos-rutas-cercanias.json'


def rows(archive, name):
    with archive.open(name) as raw:
        reader = csv.DictReader(io.TextIOWrapper(raw, encoding='utf-8-sig'))
        reader.fieldnames = [field.strip() for field in reader.fieldnames or []]
        for row in reader:
            yield {key: (value or '').strip() for key, value in row.items() if key}


def build(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        routes = {row['route_id']: row.get('route_short_name', '') for row in rows(archive, 'routes.txt')}
        trips = {row['trip_id']: row['route_id'] for row in rows(archive, 'trips.txt')}
        groups = {}
        names = {}
        for row in rows(archive, 'stop_times.txt'):
            route = trips.get(row['trip_id'])
            if not route or route not in routes or len(route) < 3:
                continue
            key = f'{route[:2]}|{routes[route]}'
            names[route] = key
            code = row['stop_id'].lstrip('0') or '0'
            groups.setdefault(key, set()).add(code)
    if not groups:
        raise SystemExit('El GTFS de Cercanías no contiene rutas.')
    return {
        'kind': 'renfe-cercanias-alert-routes',
        'source': GTFS_URL,
        'license': 'https://creativecommons.org/licenses/by/4.0/',
        'attribution': 'Horarios GTFS de Renfe Cercanías (CC BY 4.0).',
        'routes': dict(sorted(names.items())),
        'groups': {key: sorted(stops, key=lambda code: (len(code), code)) for key, stops in sorted(groups.items())},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--zip', type=Path, help='GTFS de Cercanías ya descargado')
    args = parser.parse_args()
    if args.zip:
        data = args.zip.read_bytes()
    else:
        request = urllib.request.Request(GTFS_URL, headers={'User-Agent': 'ViaLab-Espana'})
        with urllib.request.urlopen(request, timeout=120) as response:
            data = response.read()
    catalog = build(data)
    OUTPUT.write_text(json.dumps(catalog, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    print(f'{OUTPUT.name}: {len(catalog["routes"])} rutas, {len(catalog["groups"])} líneas')


if __name__ == '__main__':
    main()
