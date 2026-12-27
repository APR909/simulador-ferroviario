"""Catálogo compacto sintético; no contiene avisos reales."""
import importlib.util
import io
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('catalogo_cancelaciones', ROOT / 'scripts/generar_catalogo_cancelaciones.py')
catalogo = importlib.util.module_from_spec(spec)
spec.loader.exec_module(catalogo)


def gtfs_zip():
    data = {
        'routes.txt': 'route_id,route_short_name\nr-av,AVE\nr-md,MD\n',
        'trips.txt': 'route_id,service_id,trip_id\nr-av,s-one,t-one\nr-md,s-one,t-md\n',
        'calendar.txt': ('service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n'
                         's-one,1,1,1,1,1,1,1,20261030,20261030\n'),
        'calendar_dates.txt': 'service_id,date,exception_type\n',
        'stops.txt': 'stop_id,stop_name,stop_lat,stop_lon\na,Origen A,40.4,-3.7\nb,Destino B,37.39,-5.99\n',
        'stop_times.txt': 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\n'
                          't-one,11:00:00,11:00:00,a,1\nt-one,13:00:00,13:00:00,b,2\n'
                          't-md,11:00:00,11:00:00,a,1\nt-md,13:00:00,13:00:00,b,2\n',
    }
    output = io.BytesIO()
    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as archive:
        for name, text in data.items():
            archive.writestr(name, text)
    return output.getvalue()


class CatalogoCancelacionesTests(unittest.TestCase):
    def test_catalogo_solo_guarda_viajes_av_y_trip_id_conocidos(self):
        payload = catalogo.build_catalog(gtfs_zip(), generated_at=1793394000)
        self.assertTrue(catalogo.valid_catalog(payload))
        self.assertEqual(payload['kind'], 'renfe-av-cancellation-catalog')
        self.assertEqual(set(payload['trips']), {'t-one'})
        self.assertEqual(payload['known_trips']['t-md'], 'MD')
        self.assertEqual(payload['trips']['t-one']['origin_id'], 'a')
        self.assertEqual(payload['stops']['a']['lat'], '40.4')
        self.assertNotIn('t-md', payload['trips'])

    def test_el_modulo_js_del_worker_exporta_el_mismo_catalogo(self):
        payload = catalogo.build_catalog(gtfs_zip(), generated_at=1793394000)
        destino = ROOT / 'tests' / '_catalogo_worker.js'
        try:
            catalogo.write_worker_catalog(payload, destino)
            texto = destino.read_text(encoding='utf-8')
            self.assertTrue(texto.startswith('// Generated from data/cancelaciones-catalogo.json.'))
            self.assertIn('export default {', texto)
            self.assertIn('"kind":"renfe-av-cancellation-catalog"', texto)
        finally:
            if destino.exists():
                destino.unlink()


if __name__ == '__main__':
    unittest.main()
