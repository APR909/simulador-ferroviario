import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolveLanguage, t, setLanguage, getLanguage, LANG_STORAGE_KEY } from '../src/i18n.js';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

function withLangEnv({ search = '', stored = null, language = 'es-ES', hasDocument = false }, run) {
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    localStorage: globalThis.localStorage,
    location: globalThis.location,
    history: globalThis.history,
    CustomEvent: globalThis.CustomEvent,
  };
  const storage = {};
  if (stored) storage[LANG_STORAGE_KEY] = stored;
  globalThis.localStorage = {
    getItem: key => storage[key] ?? null,
    setItem: (key, value) => { storage[key] = String(value); },
  };
  globalThis.location = { search, href: `https://example.test/${search}` };
  void language;
  if (hasDocument) {
    globalThis.document = {
      documentElement: { lang: 'es', dataset: {} },
      title: '',
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
    };
    globalThis.window = { dispatchEvent() {}, addEventListener() {} };
    globalThis.history = { state: null, replaceState() {} };
    globalThis.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options?.detail; } };
  } else {
    delete globalThis.document;
  }
  try { return run({ storage }); }
  finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
    setLanguage('es', { persist: false, updateUrl: false });
  }
}

test('la prioridad de idioma es query, luego almacenamiento, luego navegador', () => {
  withLangEnv({ search: '?lang=en', stored: 'es', language: 'es-ES', hasDocument: true }, () => {
    assert.equal(resolveLanguage(), 'en');
  });
  withLangEnv({ search: '', stored: 'en', language: 'es-ES', hasDocument: true }, () => {
    assert.equal(resolveLanguage(), 'en');
  });
  withLangEnv({ search: '', stored: null, language: globalThis.navigator?.language || 'en-US', hasDocument: true }, () => {
    const expected = String(globalThis.navigator?.language || '').toLowerCase().startsWith('en') ? 'en' : 'es';
    assert.equal(resolveLanguage(), expected);
  });
});

test('en Node las pruebas conservan el español aunque navigator sea inglés', () => {
  withLangEnv({ search: '', stored: null, language: 'en-US', hasDocument: false }, () => {
    assert.equal(resolveLanguage(), 'es');
    assert.equal(t('focus.enter'), 'Modo foco');
  });
});

test('el inglés traduce el cromado y conserva códigos oficiales', () => {
  setLanguage('en', { persist: false, updateUrl: false });
  assert.equal(getLanguage(), 'en');
  assert.equal(t('focus.enter'), 'Focus mode');
  assert.equal(t('focus.exit'), 'Exit focus mode');
  assert.equal(t('focus.hideStops'), 'Hide stops');
  assert.equal(t('focus.showStops'), 'Show stops');
  assert.equal(t('focus.refresh'), 'Refresh now');
  assert.equal(t('infra.heading'), 'TRACK ELEMENTS');
  assert.match(t('independent.note'), /Renfe or Adif/);
  setLanguage('es', { persist: false, updateUrl: false });
  assert.equal(t('focus.enter'), 'Modo foco');
});

test('la interfaz declara el selector ES/EN y el HTML sigue en español por defecto', async () => {
  const html = await read('../index.html');
  assert.match(html, /id="langSwitch"/);
  assert.match(html, /data-lang="es"/);
  assert.match(html, /data-lang="en"/);
  assert.match(html, /<html lang="es"/);
  assert.match(html, /Vía Lab es un proyecto independiente y no oficial, sin afiliación con Renfe ni Adif/);
  const i18n = await read('../src/i18n.js');
  assert.match(i18n, /vialab-lang/);
  assert.match(i18n, /\?lang=en|lang=en|get\('lang'\)/);
});
