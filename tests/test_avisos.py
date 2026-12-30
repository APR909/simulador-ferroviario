import json
import threading
import unittest
from pathlib import Path
from urllib.request import urlopen

import avisos
import servidor

ROOT = Path(__file__).resolve().parent.parent
NOW = 1798640000


def feed():
    return {'header': {'timestamp': str(NOW - 20)}, 'entity': [
        {'id': 'AVISO_1', 'alert': {'activePeriod': [{'start': str(NOW - 10)}],
                                   'informedEntity': [{'routeId': '30T0001C1'}, {'stopId': '051003'}],
                                   'descriptionText': {'translation': [{'text': 'Línea C1\nsin servicio', 'language': 'es'}]}}},
        {'id': 'INFO_2', 'alert': {'informedEntity': [], 'descriptionText': {'translation': [{'text': 'sin entidad'}]}}},
    ]}


class AlertsTest(unittest.TestCase):
    def test_compacta_el_feed_igual_que_el_worker(self):
        parsed = avisos.parse_alerts(feed(), NOW)
        self.assertEqual(len(parsed['alerts']), 1)
        self.assertEqual(parsed['alerts'][0]['stops'], ['51003'])
        self.assertEqual(parsed['alerts'][0]['routes'], ['30T0001C1'])
        self.assertEqual(parsed['alerts'][0]['text'], 'Línea C1 sin servicio')
        self.assertEqual(parsed['alerts'][0]['periods'], [[NOW - 10, None]])
        self.assertEqual(avisos.present_alerts(parsed, NOW)['status'], 'fresh')
        self.assertEqual(avisos.present_alerts(parsed, NOW + 7200)['status'], 'stale')
        error = avisos.present_alerts(None, NOW)
        self.assertEqual(error['status'], 'error')
        self.assertIsNone(error['count'])

    def test_feed_no_valido(self):
        with self.assertRaises(ValueError):
            avisos.parse_alerts({'entity': []}, NOW)

    def test_conserva_el_ultimo_dato_bueno_si_falla_la_fuente(self):
        calls = []

        def fetcher():
            calls.append(1)
            if len(calls) > 1:
                raise OSError('sin red')
            return feed()

        clock = [NOW]
        cache = avisos.AlertsCache(fetcher=fetcher, clock=lambda: clock[0])
        self.assertEqual(cache.get()['count'], 1)
        clock[0] += 120
        self.assertEqual(cache.get()['count'], 1)
        empty = avisos.AlertsCache(fetcher=lambda: (_ for _ in ()).throw(OSError('sin red')), clock=lambda: NOW)
        self.assertEqual(empty.get()['status'], 'error')

    def test_api_local_de_avisos(self):
        cache = avisos.AlertsCache(fetcher=feed, clock=lambda: NOW)
        httpd = servidor.ThreadingHTTPServer(('127.0.0.1', 0), servidor.Handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        original = servidor.ALERTS_CACHE
        servidor.ALERTS_CACHE = cache
        thread.start()
        try:
            with urlopen(f'http://127.0.0.1:{httpd.server_port}/api/alertas-cercanias?url=https://evil.example/') as response:
                body = json.load(response)
                self.assertEqual(response.headers['Cache-Control'], 'no-store')
                self.assertEqual(body['kind'], 'renfe-cercanias-alerts')
                self.assertEqual(body['count'], 1)
        finally:
            servidor.ALERTS_CACHE = original
            httpd.shutdown(); thread.join(); httpd.server_close()

    def test_catalogo_de_rutas_para_avisos(self):
        catalog = json.loads((ROOT / 'data' / 'avisos-rutas-cercanias.json').read_text(encoding='utf-8'))
        self.assertEqual(catalog['kind'], 'renfe-cercanias-alert-routes')
        self.assertEqual(catalog['routes']['30T0001C1'], '30|C1')
        self.assertEqual(catalog['routes']['31T0001C1'], '31|C1')
        self.assertTrue(catalog['groups']['30|C1'])


if __name__ == '__main__':
    unittest.main()
