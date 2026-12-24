// GitHub Pages and other static hosts cannot run servidor.py. Detect that
// without requesting /api/* so the published site does not log 404s.
let localApiMissing = false;

export function markLocalApiMissing() {
  localApiMissing = true;
}

export function resetLocalApiState() {
  localApiMissing = false;
}

export function localApiMarkedMissing() {
  return localApiMissing;
}

export function isGithubPagesHost(hostname = globalThis.location?.hostname || '') {
  return hostname === 'github.io' || hostname.endsWith('.github.io');
}

/** True when the browser should call same-origin /api/* endpoints. */
export function shouldUseLocalApi({
  staticHost = globalThis.VIALAB_STATIC_HOST,
  hostname = globalThis.location?.hostname || '',
  protocol = globalThis.location?.protocol || 'https:',
} = {}) {
  if (localApiMissing || staticHost === true) return false;
  if (!/^https?:$/.test(protocol)) return false;
  if (isGithubPagesHost(hostname)) return false;
  return true;
}
