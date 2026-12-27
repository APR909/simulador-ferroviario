#!/usr/bin/env python3
"""Compact GTFS catalog so a free Cloudflare Worker can resolve AV cancellations.

The Worker must stay within the free 10 ms CPU budget. Unzipping Renfe's
static GTFS (stop_times.txt is about 16 MB) would exceed that limit, so this
script publishes only the fields needed to join trip_updates_LD.json.
"""
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen
import argparse
import csv
import io
import json
import sys
import zipfile

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from cancelaciones import EXPRESS, MAX_MEMBER_BYTES, STATIC_DATASET, TRIP_UPDATES_DATASET  # noqa: E402
from servidor import STATIC_GTFS_URL, STATIC_MAX_RESPONSE_BYTES  # noqa: E402

TARGET = ROOT / 'data' / 'cancelaciones-catalogo.json'
WORKER_CATALOG = ROOT / 'workers' / 'live-proxy' / 'src' / 'bundled-catalog.js'
MAX_TRIPS = 20_000
MAX_KNOWN = 50_000
MAX_STOPS = 5_000


def clean(value, limit=150):
    return str(value).strip()[:limit] if isinstance(value, (str, int)) and not isinstance(value, bool) else ''


def set_unique(mapping, key, value):
    if not key:
        return
    if key not in mapping:
        mapping[key] = value
    elif mapping[key] != value:
        mapping[key] = None


def records(archive, name, required, optional=False):
    try:
        info = archive.getinfo(name)
    except KeyError:
        if optional:
            return
        raise ValueError(f'Falta {name} en el GTFS estático')
    if info.file_size > MAX_MEMBER_BYTES:
        raise ValueError(f'{name} excede el tamaño permitido')
    with archive.open(info) as raw, io.TextIOWrapper(raw, encoding='utf-8-sig', newline='') as stream:
        reader = csv.DictReader(stream)
        if not reader.fieldnames:
            raise ValueError(f'{name} no tiene cabecera')
        reader.fieldnames = [str(value).strip() for value in reader.fieldnames]
        if not set(required).issubset(reader.fieldnames):
            raise ValueError(f'Esquema inválido en {name}')
        for row in reader:
            yield {key: (value.strip() if isinstance(value, str) else value) for key, value in row.items() if key is not None}


def download_gtfs():
    request = Request(STATIC_GTFS_URL, headers={'User-Agent': 'ViaLab-Espana/0.5 (educational GTFS viewer)'})
    with urlopen(request, timeout=20) as response:
        body = response.read(STATIC_MAX_RESPONSE_BYTES + 1)
    if len(body) > STATIC_MAX_RESPONSE_BYTES:
        raise ValueError('GTFS estático demasiado grande')
    return body


def build_catalog(body, generated_at=None):
    if not isinstance(body, (bytes, bytearray)):
        raise ValueError('GTFS estático no disponible')
    with zipfile.ZipFile(io.BytesIO(body)) as archive:
        if not ({'calendar.txt', 'calendar_dates.txt'} & set(archive.namelist())):
            raise ValueError('GTFS estático sin calendario de servicios')
        routes = {}
        for row in records(archive, 'routes.txt', ('route_id', 'route_short_name')):
            set_unique(routes, clean(row.get('route_id')), clean(row.get('route_short_name')).upper())
        trips = {}
        known = {}
        for row in records(archive, 'trips.txt', ('trip_id', 'route_id', 'service_id')):
            trip_id = clean(row.get('trip_id'))
            route_id, service_id = clean(row.get('route_id')), clean(row.get('service_id'))
            set_unique(trips, trip_id, (route_id, service_id))
            set_unique(known, trip_id, routes.get(route_id) or '')
        if not trips or len(trips) > MAX_KNOWN:
            raise ValueError('Catálogo de viajes GTFS vacío o demasiado grande')
        express = {}
        service_ids = set()
        for trip_id, value in trips.items():
            if not value:
                continue
            route_id, service_id = value
            name = routes.get(route_id)
            if name in EXPRESS:
                express[trip_id] = {'service_name': name, 'service_id': service_id}
                service_ids.add(service_id)
        if not express or len(express) > MAX_TRIPS:
            raise ValueError('No hay viajes AV identificables en el GTFS')
        calendars = {}
        weekdays = ('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday')
        for row in records(archive, 'calendar.txt', ('service_id', 'start_date', 'end_date', *weekdays), optional=True):
            service = clean(row.get('service_id'))
            if service in service_ids:
                days = ''.join(row.get(key) or '' for key in weekdays)
                cal = {'start': clean(row.get('start_date'), 8), 'end': clean(row.get('end_date'), 8), 'weekdays': days}
                if any(value not in ('0', '1') for value in days) or len(days) != 7:
                    cal = None
                set_unique(calendars, service, cal)
        exceptions = {}
        for row in records(archive, 'calendar_dates.txt', ('service_id', 'date', 'exception_type'), optional=True):
            service, day = clean(row.get('service_id')), clean(row.get('date'), 8)
            if service in service_ids and len(day) == 8 and day.isdigit():
                value = row.get('exception_type')
                value = value if value in ('1', '2') else 'ambiguous'
                current = exceptions.setdefault(service, {})
                if day in current and current[day] != value:
                    current[day] = 'ambiguous'
                else:
                    current[day] = value
        times, ambiguous_times = {}, set()
        for row in records(archive, 'stop_times.txt', ('trip_id', 'stop_id', 'stop_sequence', 'departure_time', 'arrival_time')):
            trip_id = clean(row.get('trip_id'))
            if trip_id not in express:
                continue
            try:
                sequence = int(row.get('stop_sequence', ''))
            except ValueError:
                ambiguous_times.add(trip_id)
                continue
            entry = (sequence, clean(row.get('stop_id')), clean(row.get('departure_time')), clean(row.get('arrival_time')))
            info = times.get(trip_id)
            if info is None:
                times[trip_id] = {'first': entry, 'last': entry}
            else:
                if sequence == info['first'][0] and entry != info['first']:
                    ambiguous_times.add(trip_id)
                if sequence == info['last'][0] and entry != info['last']:
                    ambiguous_times.add(trip_id)
                if sequence < info['first'][0]:
                    info['first'] = entry
                if sequence > info['last'][0]:
                    info['last'] = entry
        wanted_stops = {entry[i][1] for trip_id, entry in times.items() if trip_id not in ambiguous_times for i in ('first', 'last')}
        stops = {}
        for row in records(archive, 'stops.txt', ('stop_id', 'stop_name', 'stop_lat', 'stop_lon')):
            stop_id = clean(row.get('stop_id'))
            if stop_id in wanted_stops:
                set_unique(stops, stop_id, {
                    'name': clean(row.get('stop_name')) or 'Estación sin nombre',
                    'lat': clean(row.get('stop_lat'), 20),
                    'lon': clean(row.get('stop_lon'), 20),
                })
        if len(stops) > MAX_STOPS:
            raise ValueError('Demasiadas paradas AV en el catálogo')
        catalog_trips = {}
        ambiguous = []
        for trip_id, meta in express.items():
            if trip_id not in times or trip_id in ambiguous_times:
                ambiguous.append(trip_id)
                continue
            first, last = times[trip_id]['first'], times[trip_id]['last']
            catalog_trips[trip_id] = {
                'service_name': meta['service_name'],
                'service_id': meta['service_id'],
                'departure_time': first[2],
                'origin_id': first[1],
                'destination_id': last[1],
            }
        if not catalog_trips:
            raise ValueError('Ningún viaje AV tiene horario de salida utilizable')
        known_trips = {trip_id: (name or None) for trip_id, name in known.items()}
        return {
            'kind': 'renfe-av-cancellation-catalog',
            'generated_at': int(generated_at if generated_at is not None else datetime.now(timezone.utc).timestamp()),
            'source_url': TRIP_UPDATES_DATASET,
            'static_url': STATIC_DATASET,
            'static_gtfs_url': STATIC_GTFS_URL,
            'attribution': 'Origen de los datos: Renfe Operadora · CC BY 4.0',
            'known_trips': known_trips,
            'trips': catalog_trips,
            'ambiguous_trips': sorted(ambiguous),
            'calendars': calendars,
            'exceptions': exceptions,
            'stops': {stop_id: value for stop_id, value in stops.items() if value},
        }


def write_worker_catalog(catalog, path=WORKER_CATALOG):
    """Keep a JS module fallback for Worker uploads that cannot take JSON modules."""
    path.write_text(
        '// Generated from data/cancelaciones-catalogo.json. Do not edit by hand.\n'
        'export default ' + json.dumps(catalog, ensure_ascii=False, separators=(',', ':')) + ';\n',
        encoding='utf-8',
    )


def valid_catalog(payload):
    return (isinstance(payload, dict) and payload.get('kind') == 'renfe-av-cancellation-catalog'
            and isinstance(payload.get('trips'), dict) and payload['trips']
            and isinstance(payload.get('known_trips'), dict) and payload['known_trips']
            and isinstance(payload.get('stops'), dict)
            and isinstance(payload.get('calendars'), dict)
            and isinstance(payload.get('exceptions'), dict))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--gtfs', type=Path, help='ZIP GTFS local; si falta se descarga la URL oficial fija')
    parser.add_argument('--output', type=Path, default=TARGET)
    args = parser.parse_args()
    body = args.gtfs.read_bytes() if args.gtfs else download_gtfs()
    catalog = build_catalog(body)
    if not valid_catalog(catalog):
        raise SystemExit('El catálogo generado no es válido; no se modificó el archivo.')
    temporary = args.output.with_suffix('.json.tmp')
    temporary.write_text(json.dumps(catalog, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    temporary.replace(args.output)
    if args.output.resolve() == TARGET.resolve():
        write_worker_catalog(catalog)
    print(f"Guardados {len(catalog['trips'])} viajes AV y {len(catalog['known_trips'])} trip_id en {args.output}")
    print('Origen de los datos: Renfe Operadora · CC BY 4.0')


if __name__ == '__main__':
    main()
