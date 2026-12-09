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

- [ ] Crear `modules/torrent-stream/` (`expo-module.config.json`, `index.ts`, `android/build.gradle`, `AndroidManifest.xml`, Kotlin).
- [ ] Dependencia `libtorrent4j` + `libtorrent4j-android` (o `TorrentStream-Android`).
- [ ] API JS: `startTorrent(magnet) → { url, port, infoHash }`, `stopTorrent()`, `getStatus()`.
- [ ] `StreamServer` en `127.0.0.1` con soporte de `Range` para que mpv pueda hacer seek.
- [ ] `TorrentStreamService` (foreground service) con notificación persistente; mantiene sesión + servidor vivos mientras mpv está en primer plano.
- [ ] Permisos `FOREGROUND_SERVICE` y `POST_NOTIFICATIONS` (Android 13+).
- [ ] `episode.tsx`: para torrents, `startTorrent(magnet)` → `IntentLauncher` con `data: url, type: "video/*"`.
- [ ] Cleanup al volver a la app (`AppState` active) o desmontar: `stopTorrent()` y borrar `cacheDir/torrents/<infoHash>`.
- [ ] Fallback si mpv no está instalado: mensaje o `react-native-video` con la URL local.
- [ ] Probar: cambio a mpv, seek, cleanup del directorio temporal.
- [ ] Documentar limitación: solo Android, APK más pesado (~20–40 MB) y riesgo de compatibilidad con Expo 54 / RN 0.81.