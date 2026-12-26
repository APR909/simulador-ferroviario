"""La renovación OSM solo acepta extractos Geofabrik fechados."""
import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('via_actualizar_osm', ROOT / 'scripts/actualizar_osm.py')
osm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(osm)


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


if __name__ == '__main__':
    unittest.main()
