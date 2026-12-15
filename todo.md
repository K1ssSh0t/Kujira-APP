- [x] Mejoras en el diseño
- [x] Agregar mas proveedores de videos, para poder extraelos y passalor a mpv
- [ ] Ver si se va agregar un reproductor dentro de la app, que tegna ams que nada salto de timepo determinado
- [x]  Cechar eeeorres que no carga la lista de servidorres de lso espisodidso en animeflv, y en monos chinso no carga la lista de episidos en detalles del anime

## Provider nyaa (Erai-raws)

API ya disponible en `https://kujira.unusualoticramo.workers.dev/nyaa/*`. Contrato completo en `Kujira/docs/nyaa.md`. El cliente recibe magnets, no URLs de video: `servers[].url` es el magnet, `servers[].source` es el `.torrent` y `servers[].type` es `"torrent"`.

### Fase 1 — Navegación + abrir magnet en cliente externo

- [x] `components/ProviderSelector.tsx`: agregar `"nyaa"` a `Provider` y a `PROVIDERS` (`{ id: "nyaa", name: "Nyaa · Erai-raws" }`).
- [x] `app/(tabs)/index.tsx`:
  - [x] Agregar `nyaa` a `API_URLS` apuntando a `/nyaa/latest`.
  - [x] Agregar `animeUrl?: string` a la interfaz `Anime`.
  - [x] Mapear la respuesta de nyaa: `{ title, url: item.episodeUrl, img: item.img, episode: item.episode, animeUrl: item.url }`.
  - [x] Ajustar `handleInfoPress` para usar `anime.animeUrl` cuando exista (la lógica actual de `.replace(/\/episode\//, "/anime/")` rompe con `/nyaa/episode/<id>`).
- [x] `app/(tabs)/search.tsx`: mapear resultados de nyaa `{ title: item.name, image: item.image, url: item.url }`. El press ya navega a `/anime-details`, que funciona con `/nyaa/anime/:name`.
- [x] `app/anime-details.tsx`: sin cambios de fetch; verificar que `title`, `img`, `synopsis` y `episodes[].url` se rendericen. Se agregó validación de respuesta y `animeUrl` al navegar al episodio.
- [x] `app/episode.tsx`:
  - [x] Extender `Server` con `type?`, `infoHash?`, `quality?`, `codec?`, `size?`, `seeders?`.
  - [x] En la lista de servidores, mostrar `name`, `size` y `seeders` cuando `server.type === "torrent"`.
  - [x] En `handlePlay`/`handleExternalPlay`, si `server.type === "torrent"` o `server.url.startsWith("magnet:")`, llamar a `openMagnet(server.url)`.
  - [x] `openMagnet`: en Android `IntentLauncher.startActivityAsync("android.intent.action.VIEW", { data: magnet, type: "application/x-bittorrent" })`, con fallback `Linking.openURL(magnet)`. En iOS `Linking.openURL(magnet)`.
  - [x] Ocultar el reproductor interno para torrents (no hay URL de video directa).
- [x] `app/(tabs)/history.tsx`: conservar `animeUrl` al reabrir un episodio de nyaa.
- [x] Manejo de respuestas `{ error: "not_found" }` en detalle de anime y de episodio.
- [ ] Probar en Android: latest, búsqueda, detalle de serie, episodio y apertura del magnet en Flud/LibreTorrent.
- [x] `tsc` sin errores nuevos.

### Fase 2 — Puente nativo + mpv externo (Android)

Objetivo: correr el torrent dentro de la app, exponer `http://127.0.0.1:PORT/stream` y pasársela a mpv con `IntentLauncher`.

- [x] Crear `modules/torrent-stream/` (`expo-module.config.json`, `index.ts`, `android/build.gradle`, `AndroidManifest.xml`, Kotlin).
- [x] Dependencia `libtorrent4j 2.1.0-38` + `libtorrent4j-android-arm64`/`-android-arm` + NanoHTTPD.
- [x] API JS: `startTorrent({ magnet, torrentUrl, title }) → { url, ... }`, `stopTorrent()`, `getTorrentStatus()`, `addTorrentStatusListener()`.
- [x] `TorrentStreamServer` en `127.0.0.1` con `Range`/206. Las lecturas se bloquean hasta que la pieza está en disco (con deadline por pieza y timeout de estancamiento).
- [x] `TorrentStreamService` (foreground `dataSync`) con notificación; mantiene el proceso vivo mientras mpv/VLC reproduce.
- [x] Permisos `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_DATA_SYNC` y `POST_NOTIFICATIONS`.
- [x] `episode.tsx`: botón de streaming local + overlay de preparación con cancelar; cadena mpv → VLC → selector → player interno.
- [x] Cleanup al desmontar el episodio y al detener: `stopTorrent()` + borrado de `cacheDir/torrents/<infoHash>`; barrido de restos al iniciar.
- [x] Fallback si mpv no está instalado (VLC, selector del sistema o `react-native-video` con la URL local).
- [x] `plugins/withTorrentStream.js`: network security config que habilita cleartext solo para `127.0.0.1`/`localhost` (necesario para ExoPlayer en Android 9+).
- [x] `start`/`stop` corren en un worker propio para que la cola serial de Expo no bloquee la UI (cancelar no espera los 45 s de metadatos).
- [ ] Probar en el teléfono: metadatos, apertura en mpv, seek, volver a la app, detener y verificar que se borra la caché.
- [x] Documentar limitación: solo Android, APK ~30 MB más pesado por `libtorrent4j` (arm + arm64) y riesgo de compatibilidad con Expo 54 / RN 0.81.

> Nota de repo: `.gitignore` tenía `android/` sin anclar y también ignoraba
> `modules/*/android`; se cambió a `/android/` para que las fuentes nativas de
> los módulos se puedan commitear (sin esto, el build de CI no las tendría).

## Pendiente: selector de archivos para packs/batches de Nyaa

> Estado: implementado en app (`app/episode.tsx`) y módulo nativo (`fileName` +
> fallback con `selectionWarning`). `tsc` y `compileDebugKotlin` pasan; falta
> probar en el teléfono y marcar los criterios de abajo.

### Problema

Cuando el release es un **pack de temporada** (`01–12`, batch, etc.), el
torrent contiene varios videos. Hoy la app no muestra cuáles son: el módulo
nativo elige **el archivo de video más grande** y reproduce ese.

- `modules/torrent-stream/android/.../TorrentStreamManager.kt` →
  `pickVideoFile()` recorre los archivos, se queda con el video de mayor
  tamaño y marca el resto con `Priority.IGNORE`.
- Resultado: al dar play a un pack puede abrirse cualquier episodio (el que
  más pesa), no necesariamente el E01 ni el que el usuario quiere.
- El CLI ya resuelve esto: `Kujira-CLI/torrent.go` → `pickVideoFile()` ordena
  por tamaño y, si hay más de un video, muestra un selector
  (`El torrent contiene varios videos. ¿Cuál reproducir?`).
- En iOS o builds sin el módulo nativo, `openMagnet()` abre Flud/LibreTorrent/
  qBittorrent y el cliente externo ya muestra la lista de archivos. Ese camino
  no hay que tocarlo.

### Datos que ya expone la API

`GET /nyaa/episode/:id` devuelve, además de `servers[]`:

```json
{
  "release": { "isBatch": true, "...": "..." },
  "files": [
    { "name": "[Grupo] Serie - 01.mkv", "size": "1.2 GiB", "sizeBytes": 1288490188 }
  ]
}
```

- `release.isBatch` indica que el release pedido es un pack.
- `files[]` es la lista de archivos **del release pedido** (`:id`).
- Ojo: `servers[]` puede incluir packs de otros grupos para el mismo batch;
  `files[]` no necesariamente corresponde a la variante seleccionada. Si se
  quiere ser exacto por variante, primero agregar `id` a `NyaaServer` en el
  Worker y consultar `GET /nyaa/release/:id` para esa variante.

### Opción recomendada: selector en la app + archivo elegido en el módulo nativo

**Objetivo**: si el torrent tiene más de un video, mostrar una lista y
reproducir solo el archivo elegido, sin descargar el pack completo.

#### 1. Tipos de la app (`app/episode.tsx`)

- Extender `Server` con `id?: string` e `isBatch?: boolean` (si el Worker
  agrega `id`; mientras tanto usar `details.release.isBatch`).
- Extender `EpisodeDetails` con:
  ```ts
  files?: { name: string; size: string; sizeBytes: number }[];
  release?: { isBatch?: boolean; infoHash?: string };
  ```

#### 2. UI (`app/episode.tsx`)

- En `handleServerPress(server)`, si `server.isBatch` o
  `details.release?.isBatch`, abrir un modal de selección de archivo en vez
  del modal de opciones normal.
- Listar solo extensiones de video (`.mkv`, `.mp4`, `.avi`, `.webm`, `.m4v`,
  `.ts`, `.m2ts`, `.mov`, `.flv`), ordenadas naturalmente por nombre
  (`localeCompare` con `{ numeric: true }`) y mostrando nombre + tamaño.
- Al elegir:
  - llamar a `startTorrent({ magnet, torrentUrl, title, fileName })`;
  - guardar `fileName` en el estado para mostrarlo en la tarjeta “Torrent
    activo”;
  - recién ahí registrar el historial y abrir el reproductor.
- Si el usuario cancela: cerrar el modal, no iniciar torrent y no agregar
  historial.
- Si el pack tiene un solo video, no mostrar selector: reproducir directo.
- Si no hay módulo nativo, mantener `openMagnet(server.url)`.

#### 3. Módulo nativo (`modules/torrent-stream`)

Mínimo necesario:

- Agregar `fileName?: string` a `StartTorrentOptions` (`index.ts`) y a las
  opciones nativas (`TorrentStreamModule.kt` / `TorrentStreamManager.kt`).
- Cambiar `pickVideoFile(torrentInfo)` para que reciba un nombre preferido:
  - normalizar separadores (`/` vs `\`);
  - buscar coincidencia exacta por ruta y, si no, por `basename`;
  - si no coincide, caer al comportamiento actual (video más grande) y
    avisar en el status/error para que la app no finja que eligió bien.
- Mantener `Priority.IGNORE` para todos los archivos salvo el elegido; así se
  sigue descargando solo ese video, no el pack completo.

Mejora opcional (más robusta, sin depender de `files[]`):

- Agregar un método nativo `listVideos({ magnet, torrentUrl })` que devuelva
  `{ index, name, size }[]` después de obtener metadata.
- O devolver en `startTorrent` un estado `phase: "selecting"` con `files[]`,
  dejar la sesión abierta y agregar `selectTorrentFile(index)` para continuar.
- Esto evita el problema de que `files[]` del endpoint sea de otra variante y
  permite que el selector coincida exactamente con el torrent elegido.

### Alternativa rápida (solo app, sin tocar el módulo nativo)

- Usar `details.files` directamente para mostrar el selector y pasar el
  `fileName` al módulo nativo.
- Requiere que el release pedido (`:id`) sea el mismo `server` elegido. Si el
  usuario elige otro pack del mismo episodio, puede fallar la coincidencia.
- Sirve como primer paso, pero la opción recomendada es que el módulo nativo
  sea la fuente de verdad de los archivos.

### Criterios de aceptación

- [ ] Pack con 12 episodios: al dar play se ve la lista de los 12 y se puede
      elegir, por ejemplo, el E05.
- [ ] Se reproduce el archivo elegido, no el más grande.
- [ ] Solo se descargan las piezas de ese archivo (el pack completo no).
- [ ] La tarjeta “Torrent activo” muestra el nombre del archivo elegido.
- [ ] “Guardar video” guarda ese archivo, no todo el pack.
- [ ] Cancelar el selector no inicia torrent ni deja caché.
- [ ] Pack de un solo video: reproduce directo, sin selector.
- [ ] Pack con extras (`NCOP`, `NCED`, samples): se listan solo videos y se
      puede distinguir el episodio.
- [ ] Sin módulo nativo / iOS: sigue abriendo el magnet en el cliente externo.
- [ ] Volver del reproductor detiene el torrent y limpia
      `cacheDir/torrents/<infoHash>`.
- [x] `tsc` y build Android sin errores.

### Archivos a tocar

- `app/episode.tsx`: tipos, modal de archivos, flujo de play.
- `modules/torrent-stream/index.ts`: `StartTorrentOptions.fileName`.
- `modules/torrent-stream/android/src/main/java/expo/modules/torrentstream/TorrentStreamManager.kt`:
  selección por nombre y prioridades.
- `modules/torrent-stream/android/src/main/java/expo/modules/torrentstream/TorrentStreamModule.kt`:
  pasar la nueva opción.
- `todo.md`: marcar esta sección cuando esté probada en el teléfono.

### Referencia

- CLI resuelto: `Kujira-CLI/torrent.go` → `pickVideoFile()`.
- API: `Kujira/docs/nyaa.md` → `GET /nyaa/episode/:id` (`release.isBatch`,
  `files[]`).
- Worker: `Kujira/src/scrapers/anime/nyaa/nyaa.ts` → `GetEpisodeDetails()`
  devuelve `files` del release pedido.





## Proveedor seleccionado compartido y persistente

- [x] Contexto global `lib/provider.tsx` (`ProviderProvider` / `useProvider`) montado en `app/_layout.tsx`.
- [x] Persistencia en `AsyncStorage` (`kujira-selected-provider`, y `localStorage` en web), con validación del valor guardado.
- [x] Latest (`app/(tabs)/index.tsx`) y Search (`app/(tabs)/search.tsx`) usan el mismo estado: cambiar el proveedor en una pestaña se refleja en la otra.
- [x] Al cambiar el proveedor desde otra pestaña, Search limpia resultados/búsqueda para no mostrar datos del proveedor anterior.
- [ ] Probar en el teléfono: cambiar proveedor en Latest, ir a Search y ver el mismo; cerrar y reabrir la app y verificar que se conserva.
