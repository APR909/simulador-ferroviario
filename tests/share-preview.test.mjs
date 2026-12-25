import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('la página publicada declara vista previa en español y el enlace de fallos', async () => {
  const html = await read('../index.html');
  assert.match(html, /<html lang="es"/);
  assert.match(html, /<meta name="description" content="[^"]+"/);
  assert.match(html, /property="og:title"/);
  assert.match(html, /property="og:description"/);
  assert.match(html, /property="og:image" content="https:\/\/apr909\.github\.io\/simulador-ferroviario\/og-preview\.png"/);
  assert.match(html, /property="og:locale" content="es_ES"/);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  assert.match(html, /name="twitter:image" content="https:\/\/apr909\.github\.io\/simulador-ferroviario\/og-preview\.png"/);
  assert.match(html, /href="https:\/\/github\.com\/APR909\/simulador-ferroviario\/issues\/new"/);
  await access(new URL('../og-preview.png', import.meta.url));
});
