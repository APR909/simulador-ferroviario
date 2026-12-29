import importlib.util
import re
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('preparar_publicacion', ROOT / 'scripts' / 'preparar_publicacion.py')
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)


class BuildTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / 'repo'
        self.root.mkdir()
        for name in build.FILES:
            (self.root / name).write_text(build.GITHUB_SITE + build.NEEDLE, encoding='utf-8')
        for name in build.DIRS:
            (self.root / name).mkdir()
        self.out = Path(self.tmp.name) / 'out'

    def tearDown(self):
        self.tmp.cleanup()

    def read(self, name):
        return (self.out / name).read_text(encoding='utf-8')

    def test_github_alone_keeps_its_urls(self):
        build.build(self.out, root=self.root)
        self.assertIn('VIALAB_STATIC_HOST = true', self.read('simulador.html'))
        self.assertIn(build.GITHUB_SITE, self.read('index.html'))
        self.assertNotIn('nofailover', self.read('index.html'))

    def test_github_mirror_points_to_cloudflare(self):
        build.build(self.out, root=self.root, primary_cloudflare=True)
        self.assertIn('nofailover', self.read('index.html'))
        self.assertIn(build.CLOUDFLARE_SITE, self.read('index.html'))
        self.assertNotIn('nofailover', self.read('simulador.html'))

    def test_cloudflare_is_primary(self):
        build.build(self.out, cloudflare=True, root=self.root)
        self.assertFalse((self.out / 'simulador.html').exists())
        self.assertTrue((self.out / '404.html').exists())
        self.assertEqual(self.read('vialab-ok.txt'), 'vialab-ok')
        self.assertNotIn('nofailover', self.read('index.html'))
        for name in ('index.html', 'robots.txt', 'sitemap.xml'):
            self.assertIn(build.CLOUDFLARE_SITE, self.read(name))

    def test_cloudflare_caches_only_versioned_assets(self):
        (self.root / 'index.html').write_text(build.NEEDLE + '<script src="src/app.js?v=1"></script><link href="styles.css">', encoding='utf-8')
        (self.root / 'src/app.js').write_text("import './dep.js'; import './dep.js?v=9'; fetch('./data/x.json');", encoding='utf-8')
        (self.root / 'src/dep.js').write_text('// uno', encoding='utf-8')
        build.build(self.out, cloudflare=True, root=self.root)
        versions = set(re.findall(r'\?v=(\w+)', self.read('index.html') + self.read('src/app.js')))
        self.assertEqual(len(versions), 1)
        self.assertIn("'./data/x.json'", self.read('src/app.js'))
        cached = re.findall(r'(/\S*)\n  Cache-Control: public, max-age=31536000, immutable', self.read('_headers'))
        self.assertEqual(cached, ['/src/app.js', '/src/dep.js', '/styles.css'])
        (self.root / 'src/dep.js').write_text('// dos', encoding='utf-8')
        build.build(self.out, cloudflare=True, root=self.root)
        self.assertNotIn(versions.pop(), self.read('index.html'))

    def test_every_real_asset_reference_is_versioned(self):
        build.build(self.out, cloudflare=True)
        for path in [*self.out.glob('*.html'), *self.out.glob('src/*.js')]:
            text = path.read_text(encoding='utf-8')
            loose = re.findall(r'''["'`](?:\./|\.\./vendor/|src/|vendor/)?[\w-]+\.(?:m?js|css)(?:\?v=\d{1,4})?["'`]''', text)
            self.assertEqual(loose, [], path.name)

    def test_rejects_insecure_proxy(self):
        with self.assertRaises(SystemExit):
            build.proxy_origin('http://example.com')


if __name__ == '__main__':
    unittest.main()
