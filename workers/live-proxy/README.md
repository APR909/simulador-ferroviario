# Proxy en vivo de Vía Lab

Worker gratuito de Cloudflare que sirve los mismos JSON que `servidor.py` en:

- `GET /api/cancelaciones-av`
- `GET /api/limitaciones`

GitHub Pages no puede leer el GTFS-RT de Renfe porque ese feed no envía CORS. Las posiciones siguen viniendo de RadarDeTrenes. Este Worker no acepta URL del cliente ni guarda secretos.

Está publicado en `https://vialab-live.vialab-live.workers.dev`. No se despliega desde CI. Para volver a publicarlo:

```bash
npx wrangler deploy --config workers/live-proxy/wrangler.toml
```

El catálogo de respaldo va en `src/bundled-catalog.js`, no como módulo JSON, para que una subida por API pueda empaquetar el Worker. El flujo de Pages inyecta esa URL pública; `VIALAB_LIVE_PROXY` solo hace falta si el origen cambia.
