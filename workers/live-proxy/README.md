# Proxy en vivo de Vía Lab

Worker gratuito de Cloudflare que sirve los mismos JSON que `servidor.py` en:

- `GET /api/cancelaciones-av`
- `GET /api/limitaciones`

GitHub Pages no puede leer el GTFS-RT de Renfe porque ese feed no envía CORS. Las posiciones siguen viniendo de RadarDeTrenes. Este Worker no acepta URL del cliente ni guarda secretos.

No desplegar desde CI. El titular de la cuenta Cloudflare lo publica a mano cuando tenga cuenta y `wrangler login`.

```bash
npx wrangler deploy --config workers/live-proxy/wrangler.toml
```

Después hay que copiar la URL pública `https://vialab-live.<subdominio>.workers.dev` en la variable de repositorio `VIALAB_LIVE_PROXY` y volver a publicar Pages.
