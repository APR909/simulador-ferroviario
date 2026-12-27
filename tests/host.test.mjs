import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldUseLocalApi, isGithubPagesHost, markLocalApiMissing, localApiMarkedMissing, resetLocalApiState, liveProxyOrigin, shouldUseLiveProxy, liveApiUrl } from '../src/host.js';

test('GitHub Pages y el indicador estático no usan la API local', () => {
  assert.equal(isGithubPagesHost('apr909.github.io'), true);
  assert.equal(isGithubPagesHost('localhost'), false);
  assert.equal(shouldUseLocalApi({ staticHost: true, hostname: 'localhost', protocol: 'http:' }), false);
  assert.equal(shouldUseLocalApi({ hostname: 'apr909.github.io', protocol: 'https:' }), false);
  assert.equal(shouldUseLocalApi({ hostname: '127.0.0.1', protocol: 'http:' }), true);
  assert.equal(shouldUseLocalApi({ hostname: 'localhost', protocol: 'file:' }), false);
});

test('un 404 previo evita repetir peticiones a /api en un alojamiento estático', () => {
  resetLocalApiState();
  assert.equal(localApiMarkedMissing(), false);
  markLocalApiMissing();
  assert.equal(shouldUseLocalApi({ hostname: '127.0.0.1', protocol: 'http:' }), false);
  resetLocalApiState();
});

test('Pages llama al Worker público solo cuando hay un origen HTTPS configurado', () => {
  resetLocalApiState();
  assert.equal(liveProxyOrigin({ proxy: 'https://vialab-live.example.workers.dev/api' }), 'https://vialab-live.example.workers.dev');
  assert.equal(liveProxyOrigin({ proxy: 'http://vialab-live.example.workers.dev' }), '');
  assert.equal(liveProxyOrigin({ proxy: 'https://user:secret@vialab-live.example.workers.dev' }), '');
  assert.equal(shouldUseLiveProxy({ hostname: 'apr909.github.io', protocol: 'https:', proxy: '' }), false);
  assert.equal(shouldUseLiveProxy({ hostname: 'apr909.github.io', protocol: 'https:', proxy: 'https://vialab-live.example.workers.dev' }), true);
  assert.equal(shouldUseLiveProxy({ staticHost: true, hostname: 'localhost', protocol: 'http:', proxy: 'https://vialab-live.example.workers.dev' }), true);
  assert.equal(liveApiUrl('api/cancelaciones-av', { hostname: '127.0.0.1', protocol: 'http:' }), './api/cancelaciones-av');
  assert.equal(liveApiUrl('api/cancelaciones-av', { hostname: 'apr909.github.io', protocol: 'https:', proxy: '' }), '');
  assert.equal(liveApiUrl('api/limitaciones', { hostname: 'apr909.github.io', protocol: 'https:', proxy: 'https://vialab-live.example.workers.dev' }), 'https://vialab-live.example.workers.dev/api/limitaciones');
  assert.equal(liveApiUrl('https://evil.example/feed', { hostname: 'apr909.github.io', protocol: 'https:', proxy: 'https://vialab-live.example.workers.dev' }), '');
});
