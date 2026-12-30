# Proxy en vivo de Vía Lab

Worker gratuito de Cloudflare que sirve:

- `GET /api/renfe-rt`: posiciones y retrasos GTFS-RT oficiales de Renfe (Cercanías y AV/LD/MD).
- `GET /api/renfe/posiciones` y `GET /api/renfe/retrasos`: cada parte por separado.
- `GET /api/cancelaciones-av` y `GET /api/limitaciones`: los mismos JSON que `servidor.py`.
- `GET /api/alertas-cercanias`: avisos de servicio GTFS-RT de Renfe Cercanías, compactos. Mismo JSON que `servidor.py`.

Los feeds de Renfe no envían CORS. Este Worker no acepta URL del cliente ni guarda secretos. Admite `vialab.pages.dev` y sus vistas previas, `apr909.github.io`, `*.github.io` y localhost (8000 y 8001).

Los datos GTFS-RT se guardan 15 s en memoria. Si Renfe falla, se devuelve el último dato bueno con `stale: true` durante un máximo de 10 minutos. El cruce con el horario estático se hace en el navegador.

Está publicado en `https://vialab-live.vialab-live.workers.dev`. El flujo de GitHub Actions lo despliega cuando existen `CLOUDFLARE_API_TOKEN` y `CLOUDFLARE_ACCOUNT_ID`. Para publicarlo a mano:

```bash
npx wrangler deploy --config workers/live-proxy/wrangler.toml
```

El catálogo de respaldo va en `src/bundled-catalog.js`, no como módulo JSON, para que una subida por API pueda empaquetar el Worker. El flujo de Pages inyecta esa URL pública; `VIALAB_LIVE_PROXY` solo hace falta si el origen cambia.
