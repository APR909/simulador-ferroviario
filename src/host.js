// GitHub Pages and other static hosts cannot run servidor.py. Detect that
// without requesting /api/* so the published site does not log 404s.
// A public Cloudflare Worker can supply the same JSON; its URL is not a secret.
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

export function isStaticPagesHost(hostname = globalThis.location?.hostname || '') {
  return isGithubPagesHost(hostname) || hostname.endsWith('.pages.dev');
}

/** True when the browser should call same-origin /api/* endpoints. */
export function shouldUseLocalApi({
  staticHost = globalThis.VIALAB_STATIC_HOST,
  hostname = globalThis.location?.hostname || '',
  protocol = globalThis.location?.protocol || 'https:',
} = {}) {
  if (localApiMissing || staticHost === true) return false;
  if (!/^https?:$/.test(protocol)) return false;
  if (isStaticPagesHost(hostname)) return false;
  return true;
}

export function liveProxyOrigin({
  proxy = globalThis.VIALAB_LIVE_PROXY,
} = {}) {
  if (typeof proxy !== 'string' || !proxy.trim()) return '';
  try {
    const url = new URL(proxy.trim());
    if (url.protocol !== 'https:' || url.username || url.password) return '';
    return url.origin;
  } catch (_) {
    return '';
  }
}

/** Static hosts may call the public Worker when a published origin is configured. */
export function shouldUseLiveProxy({
  staticHost = globalThis.VIALAB_STATIC_HOST,
  hostname = globalThis.location?.hostname || '',
  protocol = globalThis.location?.protocol || 'https:',
  proxy = globalThis.VIALAB_LIVE_PROXY,
} = {}) {
  if (shouldUseLocalApi({ staticHost, hostname, protocol })) return false;
  if (!/^https?:$/.test(protocol)) return false;
  if (!(staticHost === true || isStaticPagesHost(hostname))) return false;
  return Boolean(liveProxyOrigin({ proxy }));
}

/** Local /api path, Worker URL, or empty when the static page must stay on snapshots. */
export function liveApiUrl(path, options = {}) {
  const clean = String(path || '').replace(/^\.\//, '');
  if (!clean.startsWith('api/')) return '';
  if (shouldUseLocalApi(options)) return `./${clean}`;
  if (shouldUseLiveProxy(options)) return `${liveProxyOrigin(options)}/${clean}`;
  return '';
}
