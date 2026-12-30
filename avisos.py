"""Avisos de servicio GTFS-RT de Renfe Cercanías para el modo foco.

Fuente oficial fija: https://gtfsrt.renfe.com/alerts.json (CC BY 4.0).
Devuelve el mismo JSON compacto que el Worker en /api/alertas-cercanias.
"""
import json
import threading
import time
from urllib.request import Request, urlopen

ALERTS_URL = 'https://gtfsrt.renfe.com/alerts.json'
ALERTS_CACHE_SECONDS = 60
ALERTS_STALE_SECONDS = 3600
MAX_ALERTS = 2000
MAX_TEXT = 700
MAX_BYTES = 8_000_000


def _stamp(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, str) and value.isdigit():
        value = int(value)
    if isinstance(value, (int, float)) and 0 < value < 253402300800:
        return int(value)
    return None


def _code(value):
    return value.strip()[:40] if isinstance(value, str) else ''


def _text(alert):
    translations = (alert.get('descriptionText') or {}).get('translation') if isinstance(alert.get('descriptionText'), dict) else None
    if not isinstance(translations, list):
        return ''
    chosen = next((item for item in translations if isinstance(item, dict) and item.get('language') == 'es'), None)
    if chosen is None:
        chosen = translations[0] if translations and isinstance(translations[0], dict) else None
    text = chosen.get('text') if chosen else None
    return ' '.join(text.split())[:MAX_TEXT] if isinstance(text, str) else ''


def parse_alerts(payload, now):
    header = _stamp((payload.get('header') or {}).get('timestamp')) if isinstance(payload, dict) else None
    entities = payload.get('entity', []) if isinstance(payload, dict) else None
    if not header or not isinstance(entities, list) or len(entities) > MAX_ALERTS:
        raise ValueError('Feed de avisos no válido')
    alerts = []
    for entity in entities:
        alert = entity.get('alert') if isinstance(entity, dict) else None
        if not isinstance(alert, dict):
            continue
        text = _text(alert)
        if not text:
            continue
        routes, stops = [], []
        for item in alert.get('informedEntity') or []:
            if not isinstance(item, dict):
                continue
            route = _code(item.get('routeId', item.get('route_id')))
            stop = _code(item.get('stopId', item.get('stop_id')))
            if route and route not in routes:
                routes.append(route)
            if stop:
                stop = stop.lstrip('0') or '0'
                if stop not in stops:
                    stops.append(stop)
        if not routes and not stops:
            continue
        periods = []
        for period in alert.get('activePeriod') or []:
            if not isinstance(period, dict):
                continue
            start, end = _stamp(period.get('start')), _stamp(period.get('end'))
            if start is not None or end is not None:
                periods.append([start, end])
        alerts.append({'id': _code(entity.get('id')) or str(len(alerts)), 'text': text,
                       'routes': routes, 'stops': stops, 'periods': periods})
    return {'header': header, 'alerts': alerts, 'fetched_at': int(now)}


def present_alerts(snapshot, now):
    base = {'kind': 'renfe-cercanias-alerts', 'generated_at': int(now), 'cache_seconds': ALERTS_CACHE_SECONDS,
            'source_url': ALERTS_URL, 'attribution': 'Origen de los datos: Renfe Operadora', 'license': 'CC BY 4.0'}
    if not snapshot or snapshot.get('error'):
        return {**base, 'status': 'error', 'header_timestamp': None, 'count': None, 'alerts': []}
    age = now - snapshot['header']
    status = 'stale' if age > ALERTS_STALE_SECONDS or age < -300 else 'fresh'
    return {**base, 'status': status, 'header_timestamp': snapshot['header'], 'fetched_at': snapshot['fetched_at'],
            'count': len(snapshot['alerts']), 'alerts': snapshot['alerts']}


def fetch_alerts():
    request = Request(ALERTS_URL, headers={'Accept': 'application/json', 'User-Agent': 'ViaLab-Espana/0.20.0'})
    with urlopen(request, timeout=20) as response:
        data = response.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError('Respuesta demasiado grande')
    return json.loads(data.decode('utf-8'))


class AlertsCache:
    def __init__(self, fetcher=fetch_alerts, clock=time.time):
        self.fetcher, self.clock = fetcher, clock
        self.snapshot, self.attempt = None, None
        self.lock = threading.Lock()

    def get(self):
        with self.lock:
            now = self.clock()
            if self.attempt is None or now - self.attempt >= ALERTS_CACHE_SECONDS:
                self.attempt = now
                try:
                    self.snapshot = parse_alerts(self.fetcher(), now)
                except Exception:
                    # Keep the last good feed; present_alerts marks it stale by its own header.
                    if self.snapshot is None:
                        self.snapshot = {'error': True}
            return present_alerts(self.snapshot, self.clock())
