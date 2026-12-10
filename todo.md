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