import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldUseLocalApi, isGithubPagesHost, markLocalApiMissing, localApiMarkedMissing, resetLocalApiState } from '../src/host.js';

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
