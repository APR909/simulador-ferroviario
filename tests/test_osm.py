"""La renovación OSM solo acepta extractos Geofabrik fechados."""
import importlib.util
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('via_actualizar_osm', ROOT / 'scripts/actualizar_osm.py')
osm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(osm)
spec = importlib.util.spec_from_file_location('via_resumen_osm', ROOT / 'scripts/generar_resumen_osm.py')
overview = importlib.util.module_from_spec(spec)
spec.loader.exec_module(overview)


class OsmSnapshotDateTests(unittest.TestCase):
    def test_dated_geofabrik_urls_become_iso_dates(self):
        self.assertEqual(
            osm.snapshot_date_from_url('https://download.geofabrik.de/europe/spain/spain-261225.osm.pbf'),
            '2026-12-25',
        )
        self.assertEqual(
            osm.snapshot_date_from_url('https://download.geofabrik.de/africa/canary-islands/canary-islands-261225.osm.pbf'),
            '2026-12-25',
        )

    def test_latest_alias_without_date_is_rejected(self):
        with self.assertRaises(ValueError):
            osm.snapshot_date_from_url('https://download.geofabrik.de/europe/spain-latest.osm.pbf')


class OsmOverviewTests(unittest.TestCase):
    def test_joins_and_simplifies_keeping_endpoints(self):
        network = {'counts': {'rail': 2}, 'features': [
            [1, 'rail', '', '', '', 'rail', [[40.0, -3.0], [40.0, -2.95], [40.0, -2.9]]],
            [2, 'rail', '', '', '', 'rail', [[40.0, -2.8], [40.0, -2.9]]],
        ]}
        result = overview.build_overview(network)
        self.assertEqual(result['total'], 2)
        self.assertEqual(result['counts'], {'rail': 2})
        self.assertEqual(result['lines'], {'rail': [[400000, -28000, 0, -2000]]})

    def test_overview_matches_full_network(self):
        full = json.loads(osm.NETWORK.read_text(encoding='utf-8'))
        light = json.loads(osm.OVERVIEW.read_text(encoding='utf-8'))
        self.assertEqual((light['created_utc'], light['total'], light['counts']),
                         (full['created_utc'], len(full['features']), full['counts']),
                         'Ejecuta python3 scripts/generar_resumen_osm.py')


if __name__ == '__main__':
    unittest.main()
