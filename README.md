# Vía Lab · España

<p align="center">
  <img src="favicon.svg" alt="Logotipo de Vía Lab" width="72" height="72">
</p>

Web principal: [https://vialab.pages.dev/](https://vialab.pages.dev/) (Cloudflare Pages).

Espejo de respaldo: [https://apr909.github.io/simulador-ferroviario/](https://apr909.github.io/simulador-ferroviario/) (GitHub Pages). Ver [Cloudflare Pages](#cloudflare-pages).

Vía Lab es un mapa ferroviario didáctico de toda España, con la red de vías de OpenStreetMap y los trenes de Renfe (AV, LD, MD y Cercanías) a partir de sus datos oficiales. En la vista **España** cada tren observado es un punto de color y, si la fuente publica origen y destino, el marcador indica ese trayecto; el indicativo comercial aparece al pulsar el tren. **Itinerarios** consulta los horarios programados de las últimas 24 horas.

No es un sistema de control ferroviario. Las posiciones, limitaciones y cancelaciones son datos publicados con cobertura parcial: no sirven para operar trenes ni para diagnosticar la red. Para avisos de tráfico, consulta el [estado de la red de Adif](https://www.adif.es/viajeros/estado-de-la-red).

Si encuentras un fallo, usa **Informar de un fallo** o abre una incidencia en [GitHub](https://github.com/APR909/simulador-ferroviario/issues/new).

## Capturas

![Mapa de España con trenes etiquetados por origen y destino publicados](docs/capturas/mapa-espana.png)

![Corredor ampliado con el trayecto publicado de un tren](docs/capturas/corredor.png)

![Ficha de un tren con el indicativo comercial y el trayecto publicado](docs/capturas/ficha-tren.png)

Las notas técnicas siguen a continuación.

## 1. Inicio paso a paso

### Publicación estática: trenes oficiales de Renfe sin servidor propio

En Cloudflare Pages y GitHub Pages la aplicación es estática y no puede ejecutar `servidor.py`. El navegador pide al Worker `GET /api/renfe-rt`, que reúne los feeds GTFS-RT oficiales de Renfe: `vehicle_positions.json`, `vehicle_positions_LD.json`, `trip_updates.json` y `trip_updates_LD.json`. El Worker los guarda 15 s en caché y, si Renfe falla, devuelve el último dato bueno marcado con `stale: true`. El cruce con el horario GTFS estático (`data/itinerarios-renfe.json`) se hace en el navegador para no agotar la CPU del Worker.

- La cabecera de `vehicle_positions_LD.json` llega con un desfase igual al de `Europe/Madrid`. El Worker la corrige solo si la cabecera HTTP `Last-Modified` del mismo archivo lo confirma, y lo indica en `clock_correction`.
- Las posiciones oficiales se rotulan con hora de feed. Entre dos observaciones consecutivas de un tren en marcha se interpola el movimiento como estimación visual.
- La demora sale de `trip_updates`: se usa el campo `delay` o la diferencia entre la hora estimada y la programada. También se acepta el formato anterior de Renfe, con `delay` y sin `startDate`, deduciendo el día de servicio. Si la mayoría de horas absolutas de un feed da demoras inverosímiles, esas demoras no se muestran.
- **Demora estimada en AV/LD/MD.** Cuando [`trip_updates_LD`](https://data.renfe.com/dataset/horarios-viaje-alta-velocidad-larga-media-distancia) no trae `delay` y sus horas son pasos ya ocurridos (observado el 29/12/2026, con el mismo desfase de `Europe/Madrid`), Vía Lab la calcula: hora de paso por la última parada servida menos su salida programada. La posición del tren decide si esa parada es la indicada o la anterior. Se rotula «Demora estimada». Se descartan pasos de hace más de 90 minutos, demoras fuera de −20 a +360 minutos y feeds con menos de 10 trenes o incoherentes. En dos muestras del 29/12/2026 la diferencia con RadarDeTrenes fue de 1 minuto de mediana y unos 6 en el percentil 90; en tramos largos sin paradas (sobre todo AVE) puede quedarse atrás. Es una estimación propia y solo se ha validado con datos de un día, en horario de invierno.
- No se muestran los trenes de Cercanías que esperan en origen más de 15 minutos antes de su salida.
- [RadarDeTrenes](https://radardetrenes.com/docs) queda solo como respaldo: se consulta si el Worker o uno de los feeds no tiene datos recientes. Si responde con HTTP 429, se respeta `Retry-After`.

La consulta se repite como máximo cada 30 segundos por pestaña y se pausa al cambiar de vista u ocultar la pestaña. La cobertura es parcial; el reloj del dispositivo debe estar bien ajustado.

Además, al seleccionar un itinerario el navegador construye los tablones con el horario GTFS y los retrasos oficiales, propagando la demora a las paradas siguientes. Renfe no publica horas reales en estos feeds, así que solo aparecen horas estimadas o programadas. En las dos copias publicadas, las cancelaciones y las LTV en directo se consultan en el Worker `https://vialab-live.vialab-live.workers.dev`; si la página no tiene configurada esa URL, el panel de cancelaciones se reduce a una nota discreta y las LTV muestran la instantánea incluida. Con `servidor.py` el panel completo sigue disponible en local, sin pasar por el Worker. Si el Worker responde, las LTV dejan de ser solo instantánea y se marcan según la fecha de Adif, incluido **DATO ANTIGUO** cuando corresponda. La instantánea OSM también es estática: **Actualizar instantánea OSM** recarga los JSON publicados con un parámetro que evita la caché del navegador. No sustituye una consulta Overpass ni un extracto más reciente que el publicado.

Vía Lab es un proyecto independiente y no oficial, sin afiliación con Renfe ni Adif. Las atribuciones de OpenStreetMap, Renfe («Origen de los datos: Renfe Operadora», CC BY 4.0), Adif y RadarDeTrenes (respaldo) se mantienen en la interfaz.

La interfaz está en español e inglés. El selector **ES / EN** de la cabecera cambia el idioma sin recargar. También se puede abrir un enlace directo con `?lang=en` o `?lang=es`. Si no hay parámetro ni elección guardada, se usa el idioma del navegador (`en` si empieza por `en`; en caso contrario, `es`). Los nombres de estaciones, ciudades y códigos oficiales como `AVE`, `C-1` o `MD` no se traducen.

### Itinerarios y línea de tiempo de 24 horas

1. Abre **Itinerarios · 24 horas** en la barra superior. La sección **Recorridos en curso · Ahora** muestra trenes detectados en la instantánea actual de Renfe, con búsqueda, filtro por tipo y puntos opcionales en el mapa. La leyenda distingue puntos azules de AV / LD / MD, puntos verdes de Cercanías y el icono de tren ámbar del tren seleccionado. Su contador representa únicamente los registros recientes que publica la fuente, no todos los trenes existentes. La consulta se actualiza aproximadamente cada 30 s mientras la vista está abierta; si no hay una fuente reciente se muestra `—`, no un cero ficticio. Los trenes pueden aparecer mientras se cargan los horarios o si estos fallan; las paradas solo se añaden al disponer de un cruce válido.
2. Selecciona un tren detectado para ver su trayecto. Si coincide inequívocamente por tipo, número, origen, destino y fecha de servicio con el GTFS de Renfe se dibujan sus paradas programadas. Para trenes sin esa correspondencia se muestra el punto disponible y, cuando se conocen los extremos, una línea recta entre ellos; no se inventan paradas ni horarios. Los feeds oficiales no garantizan una hora GPS individual, por lo que el punto se etiqueta como instantánea sin hora individual verificada. Al seleccionar una línea, un viaje o una vía, el trazo elegido parpadea durante 3 segundos y después queda iluminado de forma estática; con `prefers-reduced-motion` queda resaltado sin animación. El icono de tren ámbar permanece en la posición publicada: si esa posición sigue la vía OSM y no la cuerda entre estaciones, se dibuja también el trazado OSM cercano para no confundir el marcador con uno descentrado.
3. Con una línea o un viaje seleccionado, **Modo foco** abre el mapa de Itinerarios a pantalla completa. El submenú muestra las paradas, el estimado entre parada y parada y cuánto queda para la siguiente. **Actualizar ahora** queda visible en la barra superior y en el panel: vuelve a pedir la flota y, si hay un viaje o una estación de línea, los tablones. El icono ámbar sigue la vía OSM cuando hay trazado continuo; si falta un tramo, se usa la cuerda entre estaciones y se indica. En modo foco no se deja la cuerda discontinua de estaciones encima del trazado. Si hay una posición publicada, el icono se ancla a esa observación y se proyecta sobre la vía solo cuando queda cerca. Entre dos observaciones recientes de un tren en marcha, el icono avanza por esa vía como estimación visual y no pasa del último punto recibido. Si no hay GPS, el avance es una estimación según el horario o el tablón, nunca una posición observada. **Escape** o **Salir del modo foco** restauran el diseño anterior.
4. La pestaña **Línea** sigue una línea concreta. Al abrirla se propone una línea ferroviaria con trenes detectados cuando los hay; si no, una línea principal de Cercanías o AV, nunca un servicio BUS de sustitución. En Cercanías, un mismo código como C1 se separa por núcleo cuando las estaciones no coinciden. En AV / LD / MD se agrupan los dos sentidos del corredor publicado. Al elegir una estación se consulta su tablón una vez y se muestran las horas **estimadas** o **reales** de los trenes de esa línea; si el tablón solo publica la hora programada, se deja como programada. Después el tablón solo se vuelve a consultar al pulsar **Actualizar tablón**, y la hora de esa consulta queda indicada debajo del botón. Pulsar un tren abre su itinerario. El horario no demuestra que el tren haya pasado. En el mapa, la línea discontinua une estaciones; si hay extracto OSM, el trazo continuo muestra vías cercanas a esas cuerdas. Al elegir la línea, ese trazo parpadea 3 segundos y después queda iluminado.
5. La línea de tiempo sigue siendo independiente: arrastra el deslizador o usa −24 h, −12 h y −6 h para elegir un instante pasado; **Ahora** vuelve al final de la ventana.
6. La lista muestra viajes cuyo **horario programado** abarca el instante elegido. Filtra por número, línea, estación o tipo de servicio; toca un viaje para consultar su secuencia de paradas y horas de llegada y salida. Pulsa una parada para centrar el mapa.
7. Al seleccionar un viaje se consultan **automáticamente cada aproximadamente 45 s** hasta 12 tablones construidos con el horario y los retrasos oficiales de Renfe (una sola consulta compartida al Worker, con caché de 30 s). Si ese viaje coincide con un único tren detectado, el icono de tren ámbar del mapa es su posición publicada. La consulta se pausa al cambiar de vista u ocultar la pestaña y se reanuda al volver; **Actualizar ahora** vuelve a pedir los tablones y la posición del tren. Si el proveedor limita las solicitudes, se respeta su tiempo de espera.
8. Cada llegada o salida muestra siempre la hora **programada** y, si hay una coincidencia fiable, por separado la **estimada** o **real** y su demora. Se exige coincidencia de número, estación, origen, destino y hora programada. Solo se rotula `real` si el tablón la identifica como `REAL`, y `estimada` si indica `ESTIMATED`; se calcula como hora programada más demora publicada. Los tablones y registros con fecha antigua se descartan, no se infiere puntualidad si faltan datos y se muestra la hora de la última comprobación. El reloj del dispositivo debe ser correcto.

Los tablones se consultan directamente desde cada navegador y no requieren servidor adicional. No todas las estaciones o salidas/llegadas están disponibles; se indica si una parada queda fuera del límite de consulta. Las horas actuales no se guardan ni forman un histórico de las últimas 24 horas. Pueden dejar de aparecer cuando el viaje sale del tablón; ni una estimación ni un retraso genérico se convierten en hora real confirmada.

**No hay histórico GPS:** la vista no guarda posiciones y la línea discontinua une estaciones en línea recta; no representa una vía ni un trayecto efectivamente recorrido. Cuando hay extracto OSM, el trazo continuo muestra vías reales cercanas a esas cuerdas. Fuera del modo foco, el punto del tren sigue en el GPS publicado. En **Modo foco**, un GPS cercano se proyecta sobre esa vía y se etiqueta como observación; entre dos GPS individuales el avance visual sigue esa vía y no se presenta como una medición de ese instante. Sin GPS, el icono es una estimación de horario o tablón. El horario no prueba que el tren circulase. Metro, tranvía y otros operadores no están en estos GTFS de Renfe. Para planificar viajes consulta al operador.

**Avisos del modo foco.** Con una línea, un viaje o un tren seleccionado, el panel del modo foco muestra un aviso compacto si ese recorrido está afectado ahora o más adelante. **Ahora** es lo que ocurre en este momento; **Más adelante** es un aviso cuyo inicio es posterior (periodo futuro o una hora «desde las HH:MM» aún no alcanzada) o una incidencia o demora situada en una parada posterior del viaje o tren seguido. Fuentes:

- Demoras de los trenes detectados (Renfe GTFS-RT), desde **5 minutos**. En una línea se muestran hasta tres trenes y se resume el resto. Si la demora de AV/LD/MD es la estimada a partir de la hora de paso, se rotula **Demora estimada**. En un viaje, una demora mayor en una parada posterior del tablón aparece como más adelante.
- Avisos de servicio de Renfe Cercanías (`https://gtfsrt.renfe.com/alerts.json`, CC BY 4.0), solo para líneas de Cercanías. Se descartan los avisos de ascensores, accesibilidad y accesos. El `route_id` del aviso se cruza con `data/avisos-rutas-cercanias.json`, que agrupa las estaciones de cada núcleo y nombre de línea, porque nombres como C1 se repiten entre ciudades.
- Cancelaciones AV/LD/MD identificadas de Renfe, para el tren seguido o para una línea cuyos extremos coinciden.
- Limitaciones temporales de velocidad de Adif a menos de 1,5 km del recorrido, solo si la fuente es reciente. Si está marcada como **DATO ANTIGUO** no se usan y no generan aviso.

Si no hay nada que avisar, el panel no muestra nada. Si una fuente de incidencias no está disponible, una nota indica que no se puede descartar una incidencia. Cuando el aviso tiene una estación o un punto conocido, se marca en el mapa con un aro rojo (ahora) o ámbar (más adelante). El mapa nacional no tiene modo foco. En local, `servidor.py` sirve `/api/alertas-cercanias`; en la web publicada lo sirve el Worker.

**Posible incidencia en el corredor.** Renfe no publica un feed abierto de avisos de AV/LD/MD. Solo con el modo foco activo, y sin consultas nuevas, la página agrupa los trenes AV/LD/MD ya descargados por tramos compartidos: dos trenes cuentan en el mismo tramo si sus recorridos pasan por las mismas dos estaciones, aunque su origen y destino sean distintos (por ejemplo Madrid–Sevilla, Madrid–Málaga y Madrid–Granada en el tramo común hacia Córdoba). Hay aviso si al menos **3** trenes del tramo llevan **20 min** o más de retraso publicado, o **25 min** o más si la demora es estimada, y esos trenes son al menos el **60 %** de los trenes detectados en el tramo. Los trenes sin demora conocida cuentan en el total, pero no como afectados. Las cancelaciones AV cuentan como afectadas si su salida está entre 3 horas antes y 2 horas después; las demás se ignoran. Si la flota no está al día, no se calcula. El texto dice que es una estimación propia, no un aviso oficial, y no atribuye una causa. Si el aviso del corredor ya incluye los trenes con demora de la línea, no se repiten debajo. El resultado se reutiliza mientras no cambie la instantánea de flota o de cancelaciones.

Los calendarios son una **instantánea estática** de [Renfe AV/LD/MD](https://data.renfe.com/dataset/horarios-de-alta-velocidad-larga-distancia-y-media-distancia) y [Cercanías](https://data.renfe.com/dataset/horarios-cercanias), CC BY 4.0. El archivo inicial incluido en el repositorio se generó el **31-10-2026** (hora de Madrid), con días de servicio AV/LD/MD del **29-10 al 30-11-2026** y Cercanías del **30-10 al 28-11-2026**. El flujo de GitHub Actions intenta publicar cada día una instantánea renovada en Cloudflare Pages y en GitHub Pages; la fecha y cobertura visibles en la aplicación corresponden al despliegue efectivamente publicado. Los horarios pueden cambiar y algunas circulaciones se omiten por validaciones conservadoras. La aplicación avisa cuando el instante queda fuera de cobertura: no interpreta la falta de horarios como ausencia de trenes.

El flujo descarga los dos GTFS, recupera la instantánea de horarios previamente publicada y conserva días de servicio pasados solo si desaparecieron por completo del nuevo GTFS. Se etiquetan como **instantánea previa** y pueden omitir cambios; no se guarda ningún histórico GPS. También intenta renovar las instantáneas LTV y OSM. Si la descarga, la validación o las pruebas fallan, el flujo no despliega datos nuevos y permanece visible la última versión válida. Si solo falla OSM o LTV, se publica la instantánea anterior de esa fuente. Las ejecuciones programadas pueden retrasarse o detenerse; revisa su estado en **Actions** y la fecha mostrada en la aplicación. El flujo publica un artefacto generado, **sin actualizar mediante commits los archivos base del repositorio**.

Para renovar también la copia local o la que hay en el repositorio, ejecuta desde la carpeta del proyecto y vuelve a publicar los archivos modificados:

```bash
python3 scripts/generar_itinerarios_renfe.py --previous data/itinerarios-renfe.json  # conserva días previos si aún están disponibles
python3 scripts/crear_html_autocontenido.py   # también renueva el HTML de un solo archivo
npm test
```

El generador usa calendarios y excepciones GTFS, conserva tiempos superiores a 24 h y aplica la zona `Europe/Madrid` con la definición GTFS de medianoche de servicio («mediodía menos 12 horas»). Rechaza viajes con datos ambiguos en vez de corregirlos por aproximación. Consulta `python3 scripts/generar_itinerarios_renfe.py --help` para usar ZIP ya descargados o ajustar el periodo. El HTML autocontenido incluye los horarios para funcionar sin red; la consulta de tablones sí requiere conexión.

### Con consultas directas mediante el servidor Python

1. Descomprime el proyecto y abre una terminal en su carpeta.
2. Con Python 3 ejecuta:

   ```bash
   python3 servidor.py --host 127.0.0.1 --port 8000
   ```

   En Windows puede ser `py servidor.py --host 127.0.0.1 --port 8000`. Alternativamente, si tienes Node.js y Python, `npm start` inicia el mismo servidor, escuchando en `0.0.0.0`.
3. Abre <http://localhost:8000/>. En una vista previa remota el servidor debe escuchar en `0.0.0.0`, y se debe usar la URL de la vista previa, no el `localhost` del navegador.
4. La vista **España** se abre por defecto. Usa **Península**, **Canarias** o **Toda España** para cambiar el encuadre. Activa o desactiva las capas de vías en el panel; pulsa un tramo para consultar sus datos OSM. El tramo elegido parpadea 3 segundos y después queda iluminado; con `prefers-reduced-motion` queda resaltado sin animación. Al acercar aparecen estaciones y paradas con nombre. El botón **Oscuro / Claro** de la barra superior cambia la interfaz y el fondo del mapa; la elección se guarda en el navegador cuando este permite `localStorage`.
5. En **Trenes observados**, `AV` identifica un servicio de alta velocidad reconocido, `R` otro servicio del feed mixto AV/Larga/Media Distancia y `C` una posición de Cercanías. La capa de Cercanías está inicialmente oculta en España: actívala en el panel si quieres verla. El filtro **Solo alta velocidad / AVE / Avlo / Avant** depende de las etiquetas disponibles y puede quedar desactivado. Consulta el estado y la hora de cada fuente; `—` indica dato atrasado o no disponible.
6. La casilla **Animar entre observaciones** muestra una interpolación visual estimada entre posiciones GPS ya recibidas. No sigue necesariamente la vía ni representa la ubicación exacta en ese instante. Espera una segunda posición individual reciente para ver movimiento, pulsa un icono para consultar el último GPS y desactiva la casilla si prefieres saltar directamente a cada posición observada.
7. Para explorar la infraestructura, amplía hasta **zoom 12 o más** y activa en el panel **Elementos de vía**. Pulsa los símbolos para consultar señales, agujas, cruces o hitos OSM. En España, **Localizar una señal de ejemplo** está disponible desde la vista inicial: carga los elementos OSM si hace falta, centra una señal etiquetada y abre su ficha. **Actualizar instantánea OSM** vuelve a pedir los JSON publicados de vías y elementos, sin usar la caché del navegador; no consulta OpenStreetMap en directo. Pulsa una vía para ver sus etiquetas disponibles; el tramo se destaca con el mismo parpadeo de 3 segundos y «Ver etiquetas OSM» despliega las etiquetas conservadas. Las señales y sus aspectos posibles no son lecturas en tiempo real.
8. En España, **Cancelaciones AV · Renfe** muestra avisos de viajes AVE, Avlo y Avant que se pueden identificar de forma inequívoca y cuya salida está prevista en las próximas 24 horas. La **X roja** indica la estación programada de salida, no una avería ni su ubicación. Consulta el detalle, los avisos descartados por ambigüedad y la fecha del feed; la casilla permite ocultarlos.
9. **Limitaciones de velocidad · AV** añade marcadores de Adif distintos de las señales OSM. La cifra del símbolo es la velocidad publicada en km/h. Pulsa un marcador o abre **Ver referencias localizadas** y elige uno para acercarte y ver la línea, los PK, vías y fecha de origen. La casilla permite ocultarlos. La etiqueta **DATO ANTIGUO**, **INSTANTÁNEA** o **FECHA DESCONOCIDA** advierte de que no se puede confirmar la situación actual. El botón **Consultar** solicita una actualización; no modifica la fecha de la fuente. Para averías y cortes, usa el enlace a **Estado de la red** de Adif.

Si el puerto 8000 ya está ocupado, inspecciona qué proceso lo utiliza antes de detenerlo. En Linux/macOS puedes usar `lsof -i :8000` o `ss -ltnp`; en Windows, `netstat -ano | findstr :8000`. También puedes elegir otro puerto con `--port 8001`.

**El servidor incluido amplía las fuentes disponibles.** Consulta las dos fuentes de posiciones GTFS-RT de Renfe y, como alternativa para AV/LD/MD si el GTFS directo falla, caduca o solo contiene posiciones descartadas, la API independiente de RadarDeTrenes. También consulta el feed fijo de cancelaciones de Renfe, el GTFS estático para etiquetas y horarios, y los servicios públicos de LTV y tramos de Adif. Ofrece API relativas al navegador. Un simple `python3 -m http.server` no proporciona esas API; en ese caso el navegador consulta RadarDeTrenes directamente para posiciones y, al seleccionar un viaje, para tablones de itinerarios. Consultar cada cinco minutos no hace que la fuente LTV sea de actualización inmediata.

### Worker público

Los feeds GTFS-RT de Renfe no envían CORS, así que la página estática no puede leerlos. El Worker en `workers/live-proxy/` expone `GET /api/renfe-rt` (y por separado `/api/renfe/posiciones` y `/api/renfe/retrasos`), además de `GET /api/cancelaciones-av`, `GET /api/limitaciones` y `GET /api/alertas-cercanias` con las mismas reglas conservadoras que `servidor.py`. Está publicado en [https://vialab-live.vialab-live.workers.dev](https://vialab-live.vialab-live.workers.dev). No acepta URL del cliente ni usa secretos, y admite por CORS `vialab.pages.dev` y sus vistas previas (`*.vialab.pages.dev`), cualquier `*.github.io` y `localhost` o `127.0.0.1` en los puertos 8000 y 8001. El plan gratuito de Cloudflare (100.000 peticiones al día) basta para Vía Lab; no actives un plan de pago.

Para volver a publicarlo hace falta la cuenta gratuita de Cloudflare y una sesión de Wrangler. En la carpeta del proyecto:

```bash
npx wrangler login
npx wrangler deploy --config workers/live-proxy/wrangler.toml
```

El flujo de Pages inyecta `https://vialab-live.vialab-live.workers.dev` en `index.html` y `simulador.html`. Si hace falta otro origen HTTPS, defínelo en la variable de repositorio `VIALAB_LIVE_PROXY` (Settings → Secrets and variables → Actions → Variables) y vuelve a ejecutar el flujo. `python3 servidor.py` sigue sirviendo las API locales sin pasar por el Worker.

### Cloudflare Pages

El sitio principal es el proyecto `vialab` de Cloudflare Pages, en [https://vialab.pages.dev/](https://vialab.pages.dev/). GitHub Pages se mantiene como espejo de respaldo y el mismo flujo publica los dos. `scripts/preparar_publicacion.py` genera ambas copias con rutas relativas. La de Cloudflare omite `simulador.html` porque roza el límite de 25 MiB por archivo. También añade a cada referencia JS y CSS un `?v=` con el hash del código y sirve esos archivos con caché de un año; el HTML y `data/*.json` se siguen revalidando.

Cuando la publicación en Cloudflare sale bien, las URL canónicas, `og:url` y el sitemap de las dos copias apuntan a `vialab.pages.dev`. La copia de GitHub Pages comprueba `https://vialab.pages.dev/vialab-ok.txt`: si responde en menos de 2,5 s, redirige allí conservando ruta, parámetros y ancla; si no, se queda en GitHub Pages y funciona con normalidad. Añade `?nofailover=1` para quedarte en el espejo. La comprobación solo se ejecuta en `apr909.github.io`, así que no puede entrar en bucle.

Una web estática caída no puede redirigir por sí sola: si `vialab.pages.dev` no responde, hay que abrir la dirección de GitHub Pages. Las dos copias comparten el mismo Worker.

El flujo `.github/workflows/publicar-pages.yml` se ejecuta en cada push a `main`, a mano desde Actions y una vez al día (05:17 UTC) para renovar los datos. Si faltan los secretos de Cloudflare, solo publica en GitHub Pages y sin redirección. Para activar Cloudflare:

1. En Cloudflare, crea un token de API (My Profile → API Tokens → Create Token → Custom token) limitado a tu cuenta, con los permisos **Account → Cloudflare Pages → Edit** y **Account → Workers Scripts → Edit**.
2. En GitHub (Settings → Secrets and variables → Actions → Secrets) añade `CLOUDFLARE_API_TOKEN` con ese token y `CLOUDFLARE_ACCOUNT_ID` con el identificador de la cuenta.
3. Ejecuta el flujo desde Actions. Publicará primero el Worker, después Cloudflare Pages y por último GitHub Pages.

Si algún día quieres retirar también el espejo:

1. En `.github/workflows/publicar-pages.yml`, elimina los pasos `Obtener la dirección de GitHub Pages`, `Preparar los archivos públicos` y `Subir artefacto estático`, el job `deploy` y los permisos `pages` e `id-token`, y deja `BASE_URL` vacío.
2. Desactiva GitHub Pages en Settings → Pages.

### Analíticas

La web usa [Cloudflare Web Analytics](https://www.cloudflare.com/web-analytics/) mediante la baliza manual incluida al final de `index.html`. No usa cookies ni guarda datos personales; solo recoge métricas agregadas de visitas y rendimiento. Solo se carga en los sitios publicados (`vialab.pages.dev`, sus vistas previas y `apr909.github.io`), no en local ni en `file://`. El HTML autocontenido `simulador.html` no la incluye.

### Páginas legales

El [aviso legal](https://vialab.pages.dev/aviso-legal) (`aviso-legal.html`) y la [política de privacidad](https://vialab.pages.dev/privacidad) (`privacidad.html`) están enlazados al final de las barras laterales. Los datos del titular están en `legal-datos.js` y también escritos en las propias páginas, para que se vean sin JavaScript.

### HTML autocontenido

`simulador.html` incorpora código, estilos, la red nacional de vías, la infraestructura OSM y **instantáneas fechadas** de LTV Adif y de horarios GTFS de Renfe. Puedes abrirlo directamente con doble clic: la red, los datos estáticos e Itinerarios funcionan, y OpenFreeMap se carga si hay conexión y WebGL2. Desde un archivo (`file://`) o un alojamiento estático, el navegador puede consultar posiciones directamente a RadarDeTrenes si permite la conexión CORS; sin red mostrará `—`, no un cero ficticio. En `file://` las cancelaciones requieren el servidor Python y las LTV se muestran como **INSTANTÁNEA**, sin afirmar que continúen vigentes. En GitHub Pages, `simulador.html` usa el mismo Worker que `index.html` cuando la publicación inyecta su URL. Para disponer también de esas API en local, arranca `servidor.py` y visita <http://localhost:8000/simulador.html>.

En un visor aislado sin acceso a la red, las vías continúan sobre una cuadrícula. Pulsa **Reintentar** cuando vuelva a estar disponible el fondo. En una CSP restrictiva hay que permitir conexiones HTTPS a `tiles.openfreemap.org` y los workers de MapLibre; el HTML autocontenido usa workers `blob:`.

### Pruebas y generación

Necesitas Node.js 18+ y Python 3.9+ para ejecutar la suite principal; no hace falta instalar paquetes de Node ni Python para usar el proyecto ni para esa suite. Se utiliza la zona horaria `Europe/Madrid` del sistema; para equipos que no dispongan de base de zonas IANA se incluye una copia de respaldo TZDB 2026c en dominio público:

```bash
npm test                                  # Node --test y unittest de Python
python3 scripts/crear_html_autocontenido.py
```

La segunda orden regenera `simulador.html` a partir de los archivos modulares y los datos incluidos. Opcionalmente, para reproducir la comprobación de interfaz con observaciones **sintéticas**, inicia `servidor.py` en el puerto 8000 y, en otra terminal, instala Playwright y Chromium y ejecuta:

```bash
npm install --no-save --no-package-lock playwright
npx playwright install chromium
node tests/browser-motion.mjs
node tests/browser-startup.mjs
node tests/browser-current-loading.mjs
node tests/browser-current-recovery.mjs
node tests/browser-current.mjs
node tests/browser-timetable.mjs
node tests/browser-focus.mjs
```

Estas pruebas comprueban, entre otras cosas, interpolación, caducidad, navegación durante la carga, recuperación de la fuente, horarios, móvil y el HTML aislado; utilizan datos sintéticos. Para otro servidor se puede fijar `VIALAB_URL`. Para probar específicamente la ruta de GitHub Pages, inicia `python3 -m http.server 8001` en otra terminal y ejecuta `node tests/browser-pages.mjs`, `node tests/browser-renfe.mjs` y `node tests/browser-polling.mjs`. `node tests/browser-pages-live.mjs` es una comprobación opcional con datos reales (apunta `VIALAB_STATIC_URL` a una web publicada) y requiere red; las cifras varían y pueden ser cero.

## 2. Qué representan los mapas

### España: infraestructura OSM

La vista nacional utiliza los extractos de [España](https://download.geofabrik.de/europe/spain.html) y [Canarias](https://download.geofabrik.de/africa/canary-islands.html) de Geofabrik, instantánea OSM del **25 de diciembre de 2026**. España y Canarias son dos ficheros distintos. La selección también incluye Baleares y puede contener vías en áreas vecinas. Las islas sin vías de las categorías incluidas no presentan trazos; no se inventa una red. `data/espana-osm.json` contiene **45.772 fragmentos OSM**, con cero referencias de nodos ausentes al generarlo, y 2.938 nodos de estaciones/paradas con nombre. No son 45.772 líneas comerciales ni 2.938 estaciones únicas. El flujo de GitHub Actions intenta renovar esta instantánea cada día a partir de los extractos `latest` de Geofabrik; la fecha visible en la aplicación es la del despliegue publicado.

Para que la primera carga sea rápida, el mapa pide los trenes sin esperar a la red OSM y dibuja primero `data/espana-osm-resumen.json`, una versión ligera con los fragmentos unidos y simplificados. El extracto completo se descarga después en segundo plano y sustituye a esa vista; las fichas de cada tramo, las paradas y la animación sobre la vía usan siempre el extracto completo.

| Capa | Fragmentos | Criterio simplificado |
|---|---:|---|
| Alta velocidad | 6.683 | `railway=rail` y `highspeed=yes` |
| Ferrocarril convencional | 16.257 | `railway=rail` no clasificada en las anteriores u otras categorías |
| Vía estrecha | 5.352 | `railway=narrow_gauge` |
| Metro y tranvía | 5.367 | `railway=subway`, `light_rail` o `tram` |
| Vías de servicio | 12.113 | `railway=rail` con `service=yard`, `siding`, `spur` o `crossover`, excepto vías ya clasificadas como alta velocidad |

El color rojo marca las vías **etiquetadas** `highspeed=yes`, no todas las vías que potencialmente permiten alta velocidad: OSM puede carecer de esa etiqueta o contener errores. No se deduce alta velocidad a partir de `maxspeed`. Una línea que no aparezca en rojo no queda necesariamente excluida de la red de alta velocidad; tampoco se garantiza que un tramo rojo esté operativo. No se incorporan como vías los objetos etiquetados directamente `railway=construction` o `railway=disused`; otros atributos pueden requerir comprobación. Las coordenadas se redondean a cinco decimales, y los trazos incluyen vías de servicio, no un catálogo de relaciones o servicios comerciales.

Las cifras del panel se refieren al extracto completo, no solo al área visible. Las estaciones se muestran a partir del zoom 9 y se limitan a 600 por ventana; representan únicamente nodos OSM con nombre y pueden existir duplicados o estaciones modeladas como áreas que no aparecen. Los colores y las etiquetas no certifican infraestructura ni explotación. En dispositivos modestos, cargar el extracto nacional puede tardar unos segundos.

### Datos de vía y señalización

La capa común de infraestructura procede del mismo extracto nacional OSM del **25 de diciembre de 2026**. Contiene estos **nodos cartografiados**, no un inventario completo de instalaciones físicas:

| Tipo OSM | Nodos incluidos |
|---|---:|
| Señales ferroviarias `railway=signal` | 1.117 |
| Agujas `railway=switch` | 12.585 |
| Pasos a nivel `railway=level_crossing` | 5.101 |
| Cruces `railway=crossing` | 2.322 |
| Hitos `railway=milestone` | 760 |

Se muestran desde el zoom 12, con un máximo de 600 elementos por vista; el panel avisa si debes ampliar para ver más. Las señales tienen prioridad en el límite, seguidas de agujas, cruces e hitos. Cada filtro permite ocultar o mostrar su categoría. En una vía se muestran, **solo si están etiquetados**, datos como velocidad máxima, ancho en mm, electrificación, tensión, frecuencia, operador, ASFA o ETCS. Los cuadros enlazan al objeto original y permiten ver las etiquetas conservadas: pueden faltar, ser incorrectas o estar desactualizadas. No constituyen límites ni autorizaciones operativas.

Los símbolos representan **ubicaciones y atributos estáticos**. No se conoce el estado actual de señales, agujas o barreras. Los posibles aspectos de una señal, cuando figuran en `railway:signal:main:states`, son posibilidades etiquetadas, no el aspecto que muestra ahora. La dirección `forward`/`backward` y la posición izquierda/derecha son relativas al sentido del `way` OSM, no un sentido geográfico absoluto. El mapa no lee ni controla la señalización real.

### Cancelaciones de viajes AV de Renfe

El servidor consulta el [GTFS-RT de horarios de Renfe](https://data.renfe.com/dataset/horarios-viaje-alta-velocidad-larga-media-distancia) y lo cruza por `trip_id` exacto con el [GTFS estático oficial](https://data.renfe.com/dataset/horarios-de-alta-velocidad-larga-distancia-y-media-distancia). Filtra `scheduleRelationship=CANCELED` de viajes identificados como **AVE, Avlo o Avant** y con salida programada en las próximas 24 horas. No cubre otras operadoras, otros productos, cancelaciones de paradas individuales, retrasos, causas ni todos los avisos de infraestructura. El mapa coloca una **X en la estación prevista de salida**, no en la posición de una incidencia, y conserva los viajes sin coordenadas en la lista.

- Las cabeceras del feed se consultan cada 30 s y se rechazan si superan 90 s o están más de 30 s en el futuro. **Una cabecera reciente no asegura que cada aviso sea reciente**: se rechazan avisos con fecha individual explícitamente antigua o futura. Los que carecen de fecha individual pueden mostrarse solo como datos parciales, con «fecha no indicada»; su antigüedad no se puede verificar.
- Se comprueba el calendario GTFS, sus excepciones y el horario en `Europe/Madrid`. Si falta `startDate` y un mismo `trip_id` puede circular en varios días del catálogo, se excluye por ambiguo aunque solo una de sus salidas se encuentre dentro de las próximas 24 horas. Esto evita trasladar una cancelación de ayer a otro día. También se excluyen descripciones contradictorias, horarios dudosos y salidas en días de cambio de hora (la referencia GTFS «mediodía menos 12 h» puede diferir de la hora civil). Los contadores de descartes corresponden al **feed completo**, no al número de incidencias de hoy ni solo de AV.
- Ante descartes el panel indica **DATOS PARCIALES**. Un `0` significa únicamente «ninguna cancelación inequívoca identificada en el alcance anterior», no que la red esté libre de problemas. Si el feed está atrasado, la consulta falla o no hay servidor, muestra `—` y retira los marcadores. El GTFS estático se guarda en caché durante seis horas, no ofrece garantías de actualización y puede no coincidir con el RT.
- Atribución: **Origen de los datos: Renfe Operadora**, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). El programa prioriza la base horaria del sistema y usa como respaldo el archivo `data/europe-madrid-tzdb-2026c.tzif` de [IANA TZDB 2026c](https://www.iana.org/time-zones), de dominio público. Actualiza la base horaria si cambian las normas.

### Limitaciones de velocidad de Adif · no son avisos en directo

La capa **LTV Adif** usa el [servicio público de limitaciones temporales](https://www.arcgis.com/home/item.html?id=5e62ef71f0614bb3b007df238607e8bf) y el [catálogo de tramos en servicio](https://www.arcgis.com/home/item.html?id=4ec7c0fb3cab42b0b488d65e65eeb7aa), ambos de Adif. El servicio LTV publica puntos y una tabla sin geometría. Se seleccionan registros cuyo **código de línea y rango de PK** se solapan con un tramo que el catálogo clasifica `COD_TIPO_R=A` («uso principal de alta velocidad»). El catálogo es independiente, de actualización trimestral, y sus PK son aproximados: esta unión puede excluir limitaciones y no demuestra que todo el intervalo de cada LTV sea AV. No se usan distancias a OSM ni se presupone que una línea entera sea de alta velocidad.

- El **punto es la referencia geográfica suministrada por Adif**, no una señal física ni necesariamente el inicio, fin o lugar exacto de una incidencia. El registro da los PK inicial y final por separado. Una LTV no es necesariamente una avería o un corte, y no se conocen automáticamente sus causas.
- Se presentan por separado la **última edición de datos** del servicio, la **fecha efectiva del archivo** indicado por Adif y la **fecha de consulta**. Se usa la más antigua de las dos primeras para evaluar el envejecimiento. Si excede seis horas, la interfaz indica **DATO ANTIGUO**; este umbral es conservador y no describe la periodicidad garantizada de Adif. Incluso un dato reciente no garantiza información al minuto ni vigencia operativa.
- El servidor consulta las capas fijas a demanda, con caché compartida de cinco minutos, validación de esquema, IDs, sistema de coordenadas y controles frente a consultas truncadas o cambios entre capas. Si alguna consulta falla, devuelve `status=error` y `count=null`, nunca un cero. El navegador mantiene, claramente etiquetada, la última instantánea válida o la incluida sin conexión. Los registros AV sin geometría se conservan en una lista y no reciben un punto inventado. Un código AV sin PK clasificable se cuenta como desconocido y no se inventa su clasificación.
- La instantánea distribuida se consultó el **24-12-2026**; la última edición de datos de origen era **21-12-2026 08:29** y la fecha efectiva del archivo **21-12-2026 09:00**, hora peninsular. Contiene **78 puntos** que cumplen el cruce descrito. Como la fuente supera el umbral de seis horas, la interfaz la marca **DATO ANTIGUO** y no la presenta como estado actual. Las cifras y fechas pueden cambiar al consultar el servidor o al renovar la publicación diaria.
- El visor enlaza al [estado de la red de Adif](https://www.adif.es/viajeros/estado-de-la-red) para cortes y averías. No hemos integrado un feed público, completo y georreferenciado de incidencias AV al minuto; no se convierte un retraso de un tren en una presunta avería.
- Atribución exigida por los dos servicios: **© Administrador de infraestructuras ferroviarias**. Las condiciones aparecen en los enlaces a los elementos ArcGIS y permiten cualquier uso con esa atribución.

Para actualizar manualmente la instantánea redistribuible (con conexión) y volver a generar el HTML:

```bash
python3 scripts/actualizar_limitaciones.py
python3 scripts/crear_html_autocontenido.py
```

El primer comando no sustituye el archivo si la fuente falla o carece de fecha validable; tampoco garantiza que Adif haya publicado datos recientes.

## 3. Interpretar el número de trenes

En España se presentan las dos fuentes por separado y se usan dos rectángulos aproximados: longitud −9,8 a 4,6 / latitud 35,0 a 44,4; y longitud −18,5 a −13,0 / latitud 27,4 a 29,8. No son fronteras administrativas y pueden incluir posiciones en países vecinos. **Ninguna cifra es el total de trenes en circulación:**

- Fuentes GTFS-RT directas: [Cercanías Renfe](https://data.renfe.com/dataset/ubicacion-vehiculos) y [Alta Velocidad, Larga y Media Distancia Renfe](https://data.renfe.com/dataset/posicion-vehiculos-av-ld-md), ambas con licencia [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Si el feed directo AV/LD/MD falla, caduca o solo tiene posiciones no utilizables, se consulta como alternativa [RadarDeTrenes](https://radardetrenes.com/docs), servicio independiente basado en datos de Renfe y ADIF. Se identifica expresamente el mediador; no se suman las dos listas AV/LD/MD. Las condiciones de RadarDeTrenes son las de su propia web, no se presupone que sean idénticas a las del GTFS abierto.
- **Metro, tranvía, Ouigo, iryo y otros operadores no están cubiertos** por esas dos fuentes. No se ha integrado una fuente pública verificada de posiciones para ellos. Los horarios GTFS estáticos no equivalen a posiciones reales.
- Se cuentan vehículos identificables con coordenadas publicadas, no se deduce si están físicamente moviéndose. La cobertura del feed puede ser incompleta, y una suma entre fuentes podría contar dos veces un vehículo publicado por ambas.
- Cada fuente muestra `0` solo si su respuesta es válida y reciente y no contiene posiciones válidas dentro de la zona. `—` significa que está ausente, ha fallado o su marca temporal no es reciente. Si solo una de las dos fuentes es utilizable, la suma se marca **parcial**.
- El servidor consulta cada feed directo como máximo cada **30 s** y la alternativa RadarDeTrenes también como máximo cada **30 s**, con caché compartida entre navegadores. En un alojamiento estático se hace una consulta al Worker como máximo cada **30 s por pestaña**, compartida entre las vistas de España e Itinerarios. Renfe declara una frecuencia de 20 s para Cercanías y 15 s para AV/LD/MD; Vía Lab solicita menos a menudo.
- Se aplica un umbral de **90 s** a la cabecera GTFS-RT y, cuando existe, a la hora de cada posición; para RadarDeTrenes son obligatorias y se validan `updatedAt` y `timestamp`. Se toleran hasta 30 s de diferencia hacia el futuro. En el navegador se compara con el reloj del dispositivo, que debe estar correctamente ajustado. En Cercanías vía RadarDeTrenes la marca puede reflejar la agregación y no un GPS individual verificable; se advierte y no se interpola. Los datos fuera del umbral y los registros marcados por RadarDeTrenes como posiblemente antiguos no se dibujan como recientes. Si no se dispone de una fuente utilizable no se sustituyen los datos por ceros ni por posiciones simuladas.
- Algunos vehículos no llevan hora individual de medición. En ese caso se utiliza la hora de publicación de la cabecera, se indica **sin hora GPS** y no se puede asegurar que la posición sea tan reciente como la cabecera. Esta es una limitación del feed, no una extrapolación.
- Los marcadores y recuentos envejecen también en el navegador: al superar el umbral dejan de presentarse como actuales aunque la pestaña no haya conseguido refrescar. Por prudencia, el navegador suma el tiempo completo de la consulta a la edad aparente; una conexión lenta puede hacer que se descarte algún dato todavía reciente.

Si el GTFS directo AV/LD/MD entrega una marca antigua o incompatible con la hora actual, se intenta la alternativa independiente. Si tampoco hay una instantánea alternativa reciente, se señala **Dato atrasado** y se muestra `—`. `servidor.py` no corrige la hora. El Worker sí corrige el desfase conocido del feed AV/LD/MD cuando `Last-Modified` lo confirma. Las horas en la interfaz se presentan en `Europe/Madrid`.

El feed Renfe AV/LD/MD mezcla alta velocidad, larga y media distancia. `R` **no implica por sí solo que el servicio sea AVE ni que circule por una línea de alta velocidad**. Para el GTFS directo, el servidor puede cruzar `trip_id` exactamente con el [GTFS estático oficial de Renfe](https://data.renfe.com/dataset/horarios-de-alta-velocidad-larga-distancia-y-media-distancia), almacenado en caché durante seis horas. RadarDeTrenes aporta su propio nombre de producto. El filtro incluye las etiquetas reconocidas `AVE`, `AVE INT`, `AVLO`, `AVANT`, `AVANT EXP` y `Alta Velocidad`; excluye Cercanías, otros nombres y posiciones sin identificar. «Alta Velocidad» es una clasificación genérica, **no prueba que el servicio sea de la marca AVE**, su modelo ni su velocidad real. Si no existen identificaciones, el filtro queda desactivado. Servicios como Alvia o Euromed pueden usar tramos AV, pero no se añaden al filtro por inferencia de marca o velocidad.

### Cómo se anima una observación

Cuando llegan dos posiciones recientes del mismo identificador, con hora GPS individual, viaje compatible y desplazamiento plausible, se interpola **en línea recta entre puntos ya observados** durante un máximo de 30 s. Se descarta la animación si el intervalo supera 90 s o el salto es incompatible con 432 km/h más un margen de 120 m de ruido; las lecturas contradictorias para la misma hora se ocultan. Esto es una estimación visual, no un recorrido verificado ni una medición GPS del instante mostrado: puede atravesar zonas sin vía, quedar retrasada o no reflejar paradas. Nunca extrapola más allá de la última posición recibida. El aro discontinuo distingue un icono en interpolación y la ficha muestra la última coordenada y hora observadas.

Con un único GPS, sin hora individual, con un salto sospechoso o al desmarcar **Animar entre observaciones**, se muestra directamente el último punto válido. Si el dato caduca o desaparece, se retira el icono; si no llega otra medición no se inventa movimiento. El ajuste de movimiento reducido del sistema desactiva inicialmente la animación. No se publican datos ficticios como reales ni se hace coincidir el marcador con la vía automáticamente.

## 4. Organización y arquitectura

```text
index.html                         interfaz modular
aviso-legal.html                   aviso legal
privacidad.html                    política de privacidad
legal-datos.js                     datos del titular para las páginas legales
simulador.html                     versión autocontenida
styles.css                         interfaz y estilos del mapa
servidor.py                        HTTP estático + API de Renfe y LTV
limitaciones.py                    cliente ArcGIS ADIF, clasificación AV y caché
cancelaciones.py                   cancelaciones Renfe + horarios/fechas GTFS exactos
radar.py                           respaldo atribuido y validación de RadarDeTrenes
workers/live-proxy/                Worker Cloudflare: GTFS-RT oficial de Renfe, cancelaciones AV, LTV y avisos de Cercanías
avisos.py                          avisos de servicio GTFS-RT de Renfe Cercanías para servidor.py
src/focus-alerts.js                avisos del modo foco: demoras, incidencias, cancelaciones y LTV
src/corridor-alerts.js             posible incidencia de corredor AV/LD/MD inferida de la flota ya cargada
data/avisos-rutas-cercanias.json   estaciones por núcleo y línea para situar los avisos de Cercanías
scripts/generar_catalogo_avisos.py genera ese catálogo desde el GTFS de Cercanías
scripts/generar_catalogo_cancelaciones.py  catálogo GTFS compacto para el Worker
src/realtime.js                    caducidad y agregación de observaciones
src/live-source.js                 selección de fuente en vivo y respaldo RadarDeTrenes
src/live-placement.js              posición mostrada y proyección sobre la vía OSM
src/renfe-rt.js                    flota y tablones oficiales de Renfe vía Worker
scripts/preparar_publicacion.py    salida estática para Cloudflare Pages y GitHub Pages
src/live-motion.js                 interpolación visual acotada de posiciones recibidas
src/host.js                        detección de alojamiento estático y API local
src/cluster.js                     agrupación de marcadores densos en el mapa
src/national.js                    mapa nacional, capas y filtros de observaciones
src/route-track.js                 corredor OSM cercano, carga única del extracto nacional y parpadeo de 3 s
src/map-popup.js                   evita que las fichas del mapa queden tapadas por las tarjetas
src/timetable.js                   calendario GTFS, ventana y validación de tablones
src/timetable-follow.js            nombre del tren seguido y avance entre paradas
src/timetable-lines.js             líneas y tablones de la pestaña Línea
src/timetable-focus.js             modo foco: vía OSM, estimado entre paradas y cuenta atrás
src/timetable-focus-worker.js      construye el trazado OSM del modo foco fuera del hilo principal
src/live-journeys.js               asociación conservadora de flota y horarios
src/timetable-ui.js                línea de tiempo, paradas y mapa de itinerarios
src/limitations.js                 capa y ficha LTV, validación y estado de frescura
src/cancellations.js               capa Renfe de cancelaciones, consulta y fichas
src/infrastructure.js              filtros, selección y fichas de elementos OSM
src/theme.js                       selector claro/oscuro y persistencia
src/i18n.js                        idioma ES/EN, detección y textos de interfaz
src/app.js                         cambio de vista, tema y mapa de fondo
data/espana-osm.json               fragmentos y atributos OSM nacionales, paradas
data/espana-osm-resumen.json       trazado simplificado para la primera carga
data/infraestructura-osm.json      señales, agujas, cruces e hitos OSM
data/limitaciones-adif.json        instantánea LTV fechada, atribuida a Adif
data/mapa-overlay.json            capa extra del mapa; vacía si no hay datos publicados
src/map-overlay.js                 superposición independiente de las capas OSM
data/europe-madrid-tzdb-2026c.tzif respaldo IANA para la zona Europe/Madrid
data/TZDB-README.txt               procedencia y licencia del archivo TZif
scripts/importar_espana_osm.py     extracción nacional desde los dos PBF
scripts/importar_infraestructura_osm.py  etiquetas de vías y nodos ferroviarios
scripts/actualizar_osm.py          renueva los extractos OSM desde Geofabrik latest
scripts/generar_resumen_osm.py     genera el trazado simplificado
scripts/actualizar_limitaciones.py  actualiza la instantánea de Adif si es válida
scripts/generar_itinerarios_renfe.py descarga y compacta calendarios/horarios GTFS
data/itinerarios-renfe.json         instantánea estática de horarios GTFS de Renfe
data/cancelaciones-catalogo.json    catálogo compacto AV para cruzar cancelaciones
scripts/crear_html_autocontenido.py empaquetado del HTML
tests/                             pruebas Node y Python con fixtures sintéticos
vendor/                            Leaflet, MapLibre y licencias
LICENSE                            GNU AGPL v3.0
```

`GET /api/trenes` y `GET /api/trenes?ambito=espana` usan los dos rectángulos nacionales. Se informa del catálogo de servicios cuando está disponible. La respuesta contiene el instante del servidor y las dos fuentes, cada una con `status`, `count`, `header_timestamp` cuando existe y una lista de posiciones recientes. El proveedor alternativo se indica con `source_provider: "radar"` y conserva el estado previo `direct_status`; no se fusiona con el feed directo. El navegador usa una URL relativa; no llama a `localhost` ni directamente a Renfe. El servidor no acepta URL externas suministradas por el cliente. Los candados evitan consultas duplicadas concurrentes y los feeds directos se consultan en paralelo con timeout. Los fallos de una fuente no ocultan la otra.

`GET /api/cancelaciones-av` devuelve `status`, `header_timestamp`, `generated_at`, viajes `records` y `count` (`null` si el feed es antiguo o falla). Incluye `unmatched_trips`, `ambiguous_trips` y `stale_individual_updates` como contadores de descartes, y `missing_individual_timestamps` para los avisos mostrados sin fecha propia. Usa solo el feed fijo de Renfe y el GTFS estático compartido; ninguna cancelación modifica las observaciones del mapa.

`GET /api/limitaciones` devuelve `status`, `source_edited_at`, `file_effective_at`, `fetched_at`, puntos `records`, `unlocated` y `count` (`null` ante error). Su cliente usa solo URL fijas de Adif; los parámetros del navegador no permiten elegir el origen. El navegador recalcula la edad desde las fechas de origen y distingue la última consulta de una actualización de los datos. Ninguna LTV modifica las observaciones del mapa.

El servidor HTTP incluido está orientado al desarrollo y escucha en la interfaz indicada por `--host`. Antes de exponerlo a una red pública habría que incorporar, entre otras medidas, un servidor de producción, controles de acceso, TLS, límites de peticiones y observabilidad. No hay ninguna función de seguridad ferroviaria.

## 5. Regenerar extractos OSM

### Regenerar el extracto nacional

No es necesario para utilizar la aplicación. Los PBF no se incluyen en el ZIP; regenerar la instantánea exige PyOsmium, el programa `osmium` de `osmium-tool`, aproximadamente 1,6 GB de descarga y varias pasadas por ambos ficheros. El tiempo y la memoria dependen del equipo. El flujo diario de GitHub Pages ejecuta `scripts/actualizar_osm.py`, que resuelve los extractos `latest` de Geofabrik, reconstruye los JSON y conserva la instantánea anterior si la descarga o la validación fallan. Para renovar también la copia del repositorio:

```bash
python3 -m pip install osmium
# Instala además osmium-tool con el gestor de paquetes de tu sistema.
python3 scripts/actualizar_osm.py
python3 scripts/crear_html_autocontenido.py
npm test
```

Para reproducir a mano las fuentes fechadas incluidas:

```bash
curl -L https://download.geofabrik.de/europe/spain/spain-261225.osm.pbf -o spain-261225.osm.pbf
curl -L https://download.geofabrik.de/africa/canary-islands/canary-islands-261225.osm.pbf -o canary-islands-261225.osm.pbf
python3 scripts/importar_espana_osm.py spain-261225.osm.pbf canary-islands-261225.osm.pbf --date 2026-12-25 \
  --spain-source https://download.geofabrik.de/europe/spain/spain-261225.osm.pbf \
  --canary-source https://download.geofabrik.de/africa/canary-islands/canary-islands-261225.osm.pbf

# -R filtra sin arrastrar todos los nodos de cada vía; se usan solo sus etiquetas.
for region in spain-261225 canary-islands-261225; do
  osmium tags-filter -R "$region.osm.pbf" 'w/railway=rail,narrow_gauge,subway,light_rail,tram' -o "$region-ways.osm.pbf"
  osmium tags-filter -R "$region.osm.pbf" 'n/railway=signal,switch,level_crossing,crossing,milestone' -o "$region-infra.osm.pbf"
done
python3 scripts/importar_infraestructura_osm.py \
  --ways spain-261225-ways.osm.pbf canary-islands-261225-ways.osm.pbf \
  --nodes spain-261225-infra.osm.pbf canary-islands-261225-infra.osm.pbf \
  --date 2026-12-25
python3 scripts/generar_resumen_osm.py
python3 scripts/crear_html_autocontenido.py
npm test
```

Los archivos fechados pueden dejar de estar disponibles. Para otra instantánea, proporciona los PBF correspondientes y ajusta explícitamente `--date AAAA-MM-DD`, `--spain-source URL` y `--canary-source URL`; así los metadatos no afirmarán una fecha o fuente incorrecta. Las pruebas comprueban una fecha ISO coherente entre extractos y algunos tramos conocidos: revísalas si un identificador OSM desaparece. No filtres un PBF grande con índices densos en un equipo con memoria limitada sin comprobar primero sus requisitos. Comprueba la atribución y la licencia ODbL antes de distribuir datos derivados.

## 6. Fuentes y licencias

- Vías e infraestructura: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), bajo [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/); extractos originales de [Geofabrik España](https://download.geofabrik.de/europe/spain.html) y [Canarias](https://download.geofabrik.de/africa/canary-islands.html). Los IDs y datos derivados están en `data/espana-osm.json` y `data/infraestructura-osm.json`. Consulta también el [etiquetado ferroviario OSM en España](https://wiki.openstreetmap.org/wiki/OpenRailwayMap/Tagging_in_Spain).
- LTV y clasificación de tramos: © Administrador de infraestructuras ferroviarias, [servicio LTV de Adif](https://www.arcgis.com/home/item.html?id=5e62ef71f0614bb3b007df238607e8bf), [tramos en servicio](https://www.arcgis.com/home/item.html?id=4ec7c0fb3cab42b0b488d65e65eeb7aa) y [visor oficial](https://ltv-adif.hub.arcgis.com/). Los metadatos de ambos servicios autorizan cualquier uso con la atribución indicada. No confundir estos datos con los [avisos de tráfico](https://www.adif.es/viajeros/estado-de-la-red).
- Cancelaciones y demoras: [GTFS-RT de Renfe AV/LD/MD](https://data.renfe.com/dataset/horarios-viaje-alta-velocidad-larga-media-distancia), datos de Renfe Operadora, CC BY 4.0. Estaciones y calendarios proceden del GTFS estático. [IANA TZDB](https://www.iana.org/time-zones) es de dominio público.
- Servicios: [GTFS estático oficial de Renfe AV/LD/MD](https://data.renfe.com/dataset/horarios-de-alta-velocidad-larga-distancia-y-media-distancia), para identificar nombres cuando hay coincidencia exacta.
- Posiciones GTFS directas: [Renfe Data · Cercanías](https://data.renfe.com/dataset/ubicacion-vehiculos) y [Renfe Data · AV/LD/MD](https://data.renfe.com/dataset/posicion-vehiculos-av-ld-md), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Posiciones alternativas: datos de **Renfe y ADIF** a través de [RadarDeTrenes](https://radardetrenes.com/docs), servicio independiente; se aplican sus propias condiciones de uso y atribución. Sin garantías de disponibilidad, puntualidad ni cobertura.
- Fondo: [OpenFreeMap](https://openfreemap.org/), © OpenMapTiles y OpenStreetMap; ver sus [condiciones](https://openfreemap.org/tos/). Requiere conexión y WebGL2 y no tiene garantía de disponibilidad.
- [GTFS-Realtime](https://gtfs.org/documentation/realtime/reference/) y sus [recomendaciones de frescura](https://gtfs.org/documentation/realtime/realtime-best-practices/).
- Leaflet 1.9.4, MapLibre GL JS 6.16.0 y el adaptador MapLibre GL Leaflet 0.1.4 se distribuyen con sus licencias en `vendor/`. El worker clásico del HTML autocontenido se generó desde el worker de MapLibre mediante esbuild.

## Licencia

El código de Vía Lab se distribuye bajo la [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0). Los datos de terceros (Renfe, Adif, OpenStreetMap, IANA TZDB) y las librerías de `vendor/` mantienen sus propias licencias, indicadas arriba.
