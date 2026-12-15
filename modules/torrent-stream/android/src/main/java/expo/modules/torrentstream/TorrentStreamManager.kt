package expo.modules.torrentstream

import android.Manifest
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.media.MediaScannerConnection
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import org.libtorrent4j.Priority
import org.libtorrent4j.SessionManager
import org.libtorrent4j.TorrentHandle
import org.libtorrent4j.TorrentInfo
import org.libtorrent4j.swig.torrent_flags_t
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.CancellationException
import kotlin.math.max
import kotlin.math.min

/**
 * Orquesta una sesion de streaming:
 *
 * 1. crea un SessionManager de libtorrent4j,
 * 2. resuelve los metadatos (preferentemente desde el .torrent, si no via DHT),
 * 3. elige el archivo de video mas grande y prioriza solo ese,
 * 4. activa descarga secuencial y publica un HTTP local con Range.
 *
 * El servicio en primer plano solo mantiene vivo el proceso; el trabajo real
 * vive aqui, en el singleton del modulo Expo.
 */
class TorrentStreamManager(private val context: Context) {

    data class StreamState(
        val token: String,
        val url: String,
        val infoHash: String,
        val name: String,
        val fileName: String,
        val filePath: File,
        val fileSize: Long,
        val fileIndex: Int,
        /** Offset del archivo dentro del torrent (para mapear piezas). */
        val fileOffset: Long,
        val firstPiece: Int,
        val lastPiece: Int,
        val saveDir: File,
        val torrentHandle: TorrentHandle,
        val torrentInfo: TorrentInfo,
    )

    @Volatile
    private var session: SessionManager? = null

    @Volatile
    private var handle: TorrentHandle? = null

    @Volatile
    private var server: TorrentStreamServer? = null

    @Volatile
    private var state: StreamState? = null

    @Volatile
    private var poller: Thread? = null

    @Volatile
    private var stopping = false

    /**
     * Lo pone [requestStop] desde el hilo del modulo. [start] lo revisa en cada
     * etapa: asi cancelar no tiene que esperar a que termine la descarga de
     * metadatos (que puede tardar decenas de segundos).
     */
    @Volatile
    private var stopRequested = false

    @Volatile
    private var lastStatus: MutableMap<String, Any?> = idleStatus()

    @Volatile
    private var lastDeadlinePiece = -1

    /** Copia automatica del video al terminar la descarga. */
    @Volatile
    private var saveOnComplete = false

    @Volatile
    private var saveLocation = LOCATION_GALLERY

    /** Ruta/URI de la ultima copia guardada en esta sesion. */
    @Volatile
    private var savedPath: String? = null

    @Volatile
    private var saveError: String? = null

    /** Aviso cuando el archivo pedido no existe y se cae al video mas grande. */
    @Volatile
    private var selectionWarning: String? = null

    @Volatile
    private var saving = false

    /** Serializa la copia automatica y la manual para no duplicar el archivo. */
    private val saveLock = Any()

    @Volatile
    private var title: String = ""

    /** Expo registra aqui el puente hacia JS. */
    @Volatile
    var onEvent: ((MutableMap<String, Any?>) -> Unit)? = null

    @Synchronized
    fun start(
        magnet: String?,
        torrentUrl: String?,
        title: String?,
        saveOnComplete: Boolean = false,
        saveLocation: String? = null,
        fileName: String? = null,
    ): MutableMap<String, Any?> {
        stopInternal(deleteFiles = true)
        stopping = false
        stopRequested = false
        this.title = title?.trim().orEmpty()
        this.saveOnComplete = saveOnComplete
        this.saveLocation = normalizeLocation(saveLocation)
        savedPath = null
        saveError = null
        selectionWarning = null
        saving = false

        val magnetUri = magnet?.trim().orEmpty()
        if (magnetUri.isEmpty() && torrentUrl.isNullOrBlank()) {
            throw IllegalArgumentException("Falta el magnet o el .torrent")
        }

        TorrentStreamService.start(context, this.title.ifEmpty { "Torrent" })

        // Restos de sesiones que murieron sin cleanup (proceso matado, etc.).
        runCatching {
            File(context.cacheDir, "torrents").deleteRecursively()
        }

        try {
            // 1. Sesion libtorrent.
            val sm = SessionManager()
            session = sm
            try {
                sm.start()
            } catch (t: Throwable) {
                runCatching { sm.stop() }
                session = null
                throw IllegalStateException(
                    "No se pudo iniciar libtorrent: ${t.message}",
                    t,
                )
            }

            emit(
                status(
                    active = true,
                    phase = "metadata",
                    message = "Obteniendo metadatos del torrent...",
                ),
            )

            // 2. Metadatos.
            val torrentInfo = loadTorrentInfo(magnetUri, torrentUrl)
            ensureNotStopped()

            val pick = pickVideoFile(torrentInfo, fileName)
            val fileIndex = pick.index
            if (fileIndex < 0) {
                throw IllegalStateException(
                    "El torrent no contiene ningún archivo de video",
                )
            }

            // 3. Seleccion de archivos. Solo el video elegido; las piezas que
            // comparte con archivos vecinos se fuerzan luego con prioridad de
            // pieza para que puedan completarse.
            val files = torrentInfo.files()
            if (!fileName.isNullOrBlank() && !pick.matchedPreferred) {
                selectionWarning =
                    "El archivo elegido no está en el torrent; se usará " +
                        files.fileName(fileIndex)
            }
            val firstPiece = files.pieceIndexAtFile(fileIndex)
            val lastPiece = files.lastPieceIndexAtFile(fileIndex)
            val priorities = Array(torrentInfo.numFiles()) { index ->
                if (index == fileIndex) Priority.DEFAULT else Priority.IGNORE
            }

            val infoHash = torrentInfo.infoHash().toHex()
            val saveDir = File(context.cacheDir, "torrents/$infoHash").apply {
                if (exists()) deleteRecursively()
                mkdirs()
            }

            sm.download(
                torrentInfo,
                saveDir,
                null,
                priorities,
                null,
                torrent_flags_t(),
            )

            var th: TorrentHandle? = null
            val deadline = System.currentTimeMillis() + 10_000
            while (th == null && !stopping && System.currentTimeMillis() < deadline) {
                th = sm.find(torrentInfo.infoHash())
                if (th == null) Thread.sleep(80)
            }
            if (th == null || !th.isValid()) {
                throw IllegalStateException("No se pudo agregar el torrent")
            }
            handle = th
            ensureNotStopped()

            // 4. Descarga secuencial y prioridad de las primeras piezas.
            // La prioridad por pieza manda sobre la de archivo: asi las piezas
            // de borde (compartidas con archivos ignorados) se bajan completas.
            val piecePriorities = Array(torrentInfo.numPieces()) { index ->
                if (index in firstPiece..lastPiece) Priority.DEFAULT
                else Priority.IGNORE
            }
            th.prioritizePieces(piecePriorities)
            th.setSequentialRange(firstPiece, lastPiece)
            lastDeadlinePiece = -1
            requestPieces(th, firstPiece, lastPiece)

            val fileName = files.fileName(fileIndex)
            val fileSize = files.fileSize(fileIndex)
            val fileOffset = files.fileOffset(fileIndex)
            val filePath = File(
                saveDir,
                files.filePath(fileIndex).replace('/', File.separatorChar),
            )

            // 5. Servidor HTTP local con Range.
            ensureNotStopped()
            val srv = TorrentStreamServer(this)
            server = srv
            srv.start()
            val port = srv.listeningPort
            if (port <= 0) {
                throw IllegalStateException("No se pudo abrir el servidor local")
            }

            val streamToken = UUID.randomUUID().toString()
            val st = StreamState(
                token = streamToken,
                url = "http://127.0.0.1:$port/stream" +
                    "?token=$streamToken&ext=${extensionOf(fileName)}",
                infoHash = infoHash,
                name = (torrentInfo.name() ?: "").ifBlank {
                    this.title.ifEmpty { "Torrent" }
                },
                fileName = fileName,
                filePath = filePath,
                fileSize = fileSize,
                fileIndex = fileIndex,
                fileOffset = fileOffset,
                firstPiece = firstPiece,
                lastPiece = lastPiece,
                saveDir = saveDir,
                torrentHandle = th,
                torrentInfo = torrentInfo,
            )
            state = st

            val result = status(
                active = true,
                phase = "buffering",
                state = st,
                url = st.url,
                message = "Buscando conexiones...",
            )
            emit(result)
            startPoller(st)
            return result
        } catch (t: Throwable) {
            val cancelled = stopRequested
            val message = t.message ?: "No se pudo iniciar la descarga"
            stopInternal(deleteFiles = true)
            if (cancelled) {
                // Cancelacion (boton Detener o salida de la pantalla): no es
                // un error, la promesa se resuelve con el estado idle.
                emit(idleStatus())
                return idleStatus()
            }
            emit(
                status(
                    active = false,
                    phase = "error",
                    message = message,
                    error = message,
                ),
            )
            throw IllegalStateException(message, t)
        }
    }

    /**
     * Pide cancelar sin tomar el lock de [start]: el flag volatile corta la
     * espera de metadatos en el proximo checkpoint. La limpieza real
     * (libtorrent, servidor, cache y servicio) la hace [stop] en el worker.
     */
    fun requestStop() {
        stopRequested = true
        stopping = true
        // El estado idle es inmediato para que la UI no muestre "activo" si
        // consulta mientras el worker todavia esta limpiando.
        lastStatus = idleStatus()
        TorrentStreamService.stop(context)
    }

    private fun ensureNotStopped() {
        if (stopRequested) {
            throw CancellationException("Descarga cancelada")
        }
    }

    @Synchronized
    fun stop() {
        stopInternal(deleteFiles = true)
        emit(idleStatus())
    }

    fun getStatus(): MutableMap<String, Any?> = lastStatus

    /**
     * Copia el video (ya descargado) a la ubicacion elegida por el usuario:
     * "gallery" (Movies/Kujira), "downloads" (Download/Kujira) o "app"
     * (almacenamiento propio de la app, sin permisos).
     */
    fun saveVideo(location: String? = null): MutableMap<String, Any?> {
        val st = state ?: throw IllegalStateException("No hay una descarga activa")
        val th = st.torrentHandle
        if (!th.isValid() || !th.status().isFinished) {
            throw IllegalStateException(
                "El video todavía no termina de descargarse",
            )
        }

        val target = normalizeLocation(location ?: saveLocation)
        synchronized(saveLock) {
            val existing = savedPath
            if (existing != null) {
                return mutableMapOf(
                    "path" to existing,
                    "name" to st.fileName,
                    "location" to target,
                )
            }
            if (saving) {
                throw IllegalStateException(
                    "La copia del video ya está en curso",
                )
            }
            saving = true
            try {
                val path = exportVideo(st, target)
                savedPath = path
                saveError = null
            } finally {
                saving = false
            }
        }

        val path = savedPath
            ?: throw IllegalStateException("No se pudo guardar el video")
        if (isTokenActive(st.token)) {
            val updated = lastStatus.toMutableMap()
            updated["active"] = true
            updated["saving"] = false
            updated["savedPath"] = path
            updated.remove("saveError")
            emit(updated)
        }
        return mutableMapOf(
            "path" to path,
            "name" to st.fileName,
            "location" to target,
        )
    }

    fun currentState(): StreamState? = state

    fun isTokenActive(token: String): Boolean {
        val st = state ?: return false
        return !stopping && st.token == token
    }

    /**
     * Bloquea hasta que la pieza que contiene [fileOffset] este en disco.
     * Se usa desde el InputStream del servidor: NanoHTTPD mantiene la
     * conexion abierta y el reproductor espera en vez de recibir un 500.
     */
    fun awaitReadable(st: StreamState, fileOffset: Long) {
        if (fileOffset < 0 || fileOffset >= st.fileSize) {
            throw IOException("Offset fuera del archivo")
        }
        val torrentOffset = st.fileOffset + fileOffset
        val pieceLength = st.torrentInfo.pieceLength().toLong()
        if (pieceLength <= 0) throw IOException("Torrent inválido")
        val piece = (torrentOffset / pieceLength).toInt()
        awaitPiece(st, piece)
    }

    /** Bytes que se pueden leer de corrido desde [fileOffset] sin salir de la pieza. */
    fun readableInPiece(st: StreamState, fileOffset: Long): Long {
        val torrentOffset = st.fileOffset + fileOffset
        val pieceLength = st.torrentInfo.pieceLength().toLong()
        val pieceStart = (torrentOffset / pieceLength) * pieceLength
        val untilPieceEnd = pieceStart + pieceLength - torrentOffset
        val untilFileEnd = st.fileSize - fileOffset
        return max(1L, min(untilPieceEnd, untilFileEnd))
    }

    fun formatStatusLine(st: StreamState): String {
        val th = st.torrentHandle
        if (!th.isValid()) return "Descarga detenida"
        val s = th.status()
        val pct = (s.progress() * 100).toInt()
        return "$pct% - ${formatRate(s.downloadRate())} - ${s.numPeers()} conexiones"
    }

    // ---------------------------------------------------------------------

    private fun awaitPiece(st: StreamState, piece: Int) {
        val th = st.torrentHandle
        var lastDone = -1L
        var lastProgressAt = System.currentTimeMillis()

        while (isTokenActive(st.token)) {
            if (!th.isValid()) throw IOException("Torrent detenido")
            val current = th.status()
            if (th.havePiece(piece) || current.isFinished) return

            requestPieces(th, piece, st.lastPiece)
            Thread.sleep(150)

            val done = th.status().totalWantedDone()
            if (done != lastDone) {
                lastDone = done
                lastProgressAt = System.currentTimeMillis()
            }
            if (System.currentTimeMillis() - lastProgressAt > STALL_TIMEOUT_MS) {
                throw IOException(
                    "El torrent no está recibiendo datos (¿sin conexiones?)",
                )
            }
        }
        throw IOException("Descarga detenida")
    }

    /**
     * Marca una ventana corta de piezas con deadline para que libtorrent las
     * pida primero. Solo se hace cuando la ventana avanza, para no saturar.
     */
    private fun requestPieces(th: TorrentHandle, from: Int, lastPiece: Int) {
        if (from == lastDeadlinePiece) return
        lastDeadlinePiece = from
        runCatching {
            th.clearPieceDeadlines()
            for (i in 0 until DEADLINE_WINDOW) {
                val piece = from + i
                if (piece > lastPiece) break
                th.setPieceDeadline(piece, 800 + i * 200)
            }
        }
    }

    private fun startPoller(st: StreamState) {
        val thread = Thread({
            try {
                while (isTokenActive(st.token)) {
                    val th = st.torrentHandle
                    if (!th.isValid()) {
                        emit(
                            status(
                                active = false,
                                phase = "error",
                                state = st,
                                error = "El torrent se detuvo",
                            ),
                        )
                        break
                    }
                    val s = th.status()
                    // Pudo pedirse stop mientras leiamos el status: no
                    // resucitamos la UI con un evento "activo".
                    if (!isTokenActive(st.token)) break
                    val firstReady = th.havePiece(st.firstPiece)
                    val phase = when {
                        firstReady -> "streaming"
                        s.isFinished -> "streaming"
                        else -> "buffering"
                    }
                    emit(
                        status(
                            active = true,
                            phase = phase,
                            state = st,
                            url = st.url,
                            progress = s.progress().toDouble(),
                            downloadRate = s.downloadRate(),
                            uploadRate = s.uploadRate(),
                            peers = s.numPeers(),
                            seeds = s.numSeeds(),
                            torrentState = s.state().name.lowercase(),
                            buffering = !firstReady && !s.isFinished,
                            done = s.isFinished,
                            message = if (firstReady) {
                                "Reproduciendo"
                            } else {
                                "Cargando..."
                            },
                        ),
                    )
                    // Copia automatica: solo cuando el video ya se descargo
                    // entero y el usuario activo "Guardar video".
                    if (saveOnComplete && s.isFinished && !saving && savedPath == null) {
                        saving = true
                        Thread({
                            synchronized(saveLock) {
                                try {
                                    if (!isTokenActive(st.token) ||
                                        savedPath != null
                                    ) {
                                        return@synchronized
                                    }
                                    val path = exportVideo(st, saveLocation)
                                    if (isTokenActive(st.token)) {
                                        savedPath = path
                                        saveError = null
                                    }
                                } catch (t: Throwable) {
                                    if (isTokenActive(st.token)) {
                                        saveError = t.message
                                            ?: "No se pudo guardar el video"
                                    }
                                } finally {
                                    saving = false
                                }
                            }
                        }, "kujira-torrent-save").start()
                    }
                    if (firstReady) {
                        TorrentStreamService.update(
                            context,
                            title.ifEmpty { st.name },
                            formatStatusLine(st),
                        )
                    }
                    Thread.sleep(1000)
                }
            } catch (_: InterruptedException) {
                // stop() interrumpio el poller.
            } catch (_: Throwable) {
                // Un fallo del poller no debe tumbar el stream.
            }
        }, "kujira-torrent-status")
        thread.isDaemon = true
        poller = thread
        thread.start()
    }

    private fun stopInternal(deleteFiles: Boolean) {
        stopping = true

        poller?.interrupt()
        poller = null

        runCatching { server?.stop() }
        server = null

        val currentState = state
        val currentHandle = handle
        val currentSession = session
        handle = null
        session = null
        state = null
        lastDeadlinePiece = -1
        savedPath = null
        saveError = null
        selectionWarning = null
        saving = false

        if (currentHandle != null && currentSession != null) {
            runCatching { currentSession.remove(currentHandle) }
        }
        if (currentSession != null) {
            runCatching { currentSession.stop() }
        }

        TorrentStreamService.stop(context)

        if (deleteFiles) {
            currentState?.saveDir?.let { dir ->
                runCatching { dir.deleteRecursively() }
            }
        }
    }

    private fun loadTorrentInfo(
        magnetUri: String,
        torrentUrl: String?,
    ): TorrentInfo {
        if (!torrentUrl.isNullOrBlank()) {
            val bytes = runCatching { downloadBytes(torrentUrl!!) }.getOrNull()
            if (bytes != null && bytes.isNotEmpty()) {
                val info = runCatching { TorrentInfo(bytes) }.getOrNull()
                if (info != null && info.isValid() && info.numFiles() > 0) {
                    return info
                }
            }
        }

        if (magnetUri.isEmpty()) {
            throw IllegalStateException(
                "No se pudieron leer los metadatos del torrent",
            )
        }

        emit(
            status(
                active = true,
                phase = "metadata",
                message = "Descargando metadatos del magnet...",
            ),
        )

        val sm = session
            ?: throw IllegalStateException("Sesión cerrada")
        val bytes = sm.fetchMagnet(magnetUri, 45, context.cacheDir)
            ?: throw IllegalStateException(
                "No se pudieron descargar los metadatos del magnet",
            )
        val info = TorrentInfo(bytes)
        if (!info.isValid() || info.numFiles() <= 0) {
            throw IllegalStateException("Torrent inválido")
        }
        return info
    }

    private fun downloadBytes(url: String): ByteArray? {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = true
            connectTimeout = 20_000
            readTimeout = 30_000
            setRequestProperty("User-Agent", USER_AGENT)
            setRequestProperty("Accept", "application/x-bittorrent,*/*")
        }
        try {
            if (conn.responseCode !in 200..299) return null
            if (conn.contentLengthLong > MAX_TORRENT_BYTES) return null
            val out = java.io.ByteArrayOutputStream()
            conn.inputStream.use { input ->
                val buffer = ByteArray(16 * 1024)
                var total = 0L
                while (true) {
                    val read = input.read(buffer)
                    if (read <= 0) break
                    total += read
                    if (total > MAX_TORRENT_BYTES) return null
                    out.write(buffer, 0, read)
                }
            }
            return out.toByteArray()
        } finally {
            conn.disconnect()
        }
    }

    private data class VideoPick(val index: Int, val matchedPreferred: Boolean)

    private fun normalizeTorrentPath(value: String): String =
        value.replace('\\', '/').trimStart('/')

    private fun baseNameOf(value: String): String {
        val normalized = normalizeTorrentPath(value)
        val slash = normalized.lastIndexOf('/')
        return if (slash >= 0) normalized.substring(slash + 1) else normalized
    }

    private fun pickVideoFile(
        torrentInfo: TorrentInfo,
        preferredName: String?,
    ): VideoPick {
        val files = torrentInfo.files()
        val preferred = preferredName
            ?.trim()
            ?.replace('\\', '/')
            ?.trimStart('/')
            ?.takeIf { it.isNotEmpty() }

        if (preferred != null) {
            val preferredLower = preferred.lowercase()
            val preferredBase = baseNameOf(preferred).lowercase()

            // 1. Coincidencia exacta por ruta relativa completa.
            for (index in 0 until torrentInfo.numFiles()) {
                if (files.padFileAt(index)) continue
                val size = files.fileSize(index)
                if (size <= 0) continue
                val path = normalizeTorrentPath(files.filePath(index))
                val name = normalizeTorrentPath(files.fileName(index))
                if ((path.lowercase() == preferredLower ||
                        name.lowercase() == preferredLower) &&
                    isVideoFile(path.ifEmpty { name })
                ) {
                    return VideoPick(index, true)
                }
            }

            // 2. Coincidencia por nombre base (por si el torrent usa otra carpeta).
            for (index in 0 until torrentInfo.numFiles()) {
                if (files.padFileAt(index)) continue
                val size = files.fileSize(index)
                if (size <= 0) continue
                val path = normalizeTorrentPath(files.filePath(index))
                val name = normalizeTorrentPath(files.fileName(index))
                val pathBase = baseNameOf(path).lowercase()
                val nameBase = baseNameOf(name).lowercase()
                if ((pathBase == preferredBase || nameBase == preferredBase) &&
                    isVideoFile(path.ifEmpty { name })
                ) {
                    return VideoPick(index, true)
                }
            }
        }

        var best = -1
        var bestSize = -1L

        for (index in 0 until torrentInfo.numFiles()) {
            if (files.padFileAt(index)) continue
            val size = files.fileSize(index)
            if (size <= 0) continue
            if (isVideoFile(files.fileName(index)) && size > bestSize) {
                best = index
                bestSize = size
            }
        }
        if (best >= 0) return VideoPick(best, preferred == null)

        // Fallback: el archivo mas grande que no sea pad.
        for (index in 0 until torrentInfo.numFiles()) {
            if (files.padFileAt(index)) continue
            val size = files.fileSize(index)
            if (size > bestSize) {
                best = index
                bestSize = size
            }
        }
        return VideoPick(best, preferred == null)
    }

    private fun normalizeLocation(value: String?): String = when (value) {
        LOCATION_DOWNLOADS -> LOCATION_DOWNLOADS
        LOCATION_APP -> LOCATION_APP
        else -> LOCATION_GALLERY
    }

    /**
     * Copia [StreamState.filePath] a almacenamiento publico. En Android 10+
     * usa MediaStore (sin permisos); en Android 7-9 escribe en la carpeta
     * publica y requiere WRITE_EXTERNAL_STORAGE (lo pide la capa JS).
     */
    private fun exportVideo(st: StreamState, location: String): String {
        val source = st.filePath
        if (!source.exists() || source.length() <= 0L) {
            throw IllegalStateException("El video no está en el disco")
        }
        val name = st.fileName.ifBlank { "video.${extensionOf(st.fileName)}" }
        val mime = mimeTypeOf(name)

        if (location == LOCATION_APP) {
            val base = context.getExternalFilesDir(Environment.DIRECTORY_MOVIES)
                ?: File(context.filesDir, "Movies")
            val dir = File(base, SAVE_FOLDER).apply { mkdirs() }
            val dest = uniqueFile(dir, name)
            copyFile(source, dest)
            return dest.absolutePath
        }

        val downloads = location == LOCATION_DOWNLOADS
        val publicDir = if (downloads) {
            Environment.DIRECTORY_DOWNLOADS
        } else {
            Environment.DIRECTORY_MOVIES
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            return saveWithMediaStore(st, name, mime, "$publicDir/$SAVE_FOLDER", downloads)
        }

        if (context.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            throw SecurityException(
                "Falta el permiso de almacenamiento para guardar el video",
            )
        }
        val dir = File(
            Environment.getExternalStoragePublicDirectory(publicDir),
            SAVE_FOLDER,
        )
        if (!dir.exists() && !dir.mkdirs()) {
            throw IllegalStateException("No se pudo crear la carpeta $SAVE_FOLDER")
        }
        val dest = uniqueFile(dir, name)
        copyFile(source, dest)
        MediaScannerConnection.scanFile(
            context,
            arrayOf(dest.absolutePath),
            arrayOf(mime),
            null,
        )
        return dest.absolutePath
    }

    private fun saveWithMediaStore(
        st: StreamState,
        name: String,
        mime: String,
        relativePath: String,
        downloads: Boolean,
    ): String {
        val resolver = context.contentResolver
        val collection = if (downloads) {
            MediaStore.Downloads.EXTERNAL_CONTENT_URI
        } else {
            MediaStore.Video.Media.EXTERNAL_CONTENT_URI
        }
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(collection, values)
            ?: throw IllegalStateException("No se pudo crear el archivo de destino")

        try {
            val output = resolver.openOutputStream(uri)
                ?: throw IllegalStateException("No se pudo abrir el destino del video")
            output.use { out ->
                FileInputStream(st.filePath).use { input ->
                    copyStream(input, out)
                }
            }
            val publish = ContentValues().apply {
                put(MediaStore.MediaColumns.IS_PENDING, 0)
            }
            resolver.update(uri, publish, null, null)
            return uri.toString()
        } catch (t: Throwable) {
            runCatching { resolver.delete(uri, null, null) }
            throw t
        }
    }

    private fun uniqueFile(dir: File, name: String): File {
        val first = File(dir, name)
        if (!first.exists()) return first

        val dot = name.lastIndexOf('.')
        val base = if (dot > 0) name.substring(0, dot) else name
        val ext = if (dot > 0) name.substring(dot) else ""
        var index = 1
        while (true) {
            val candidate = File(dir, "$base ($index)$ext")
            if (!candidate.exists()) return candidate
            index += 1
        }
    }

    private fun copyFile(source: File, dest: File) {
        try {
            FileInputStream(source).use { input ->
                java.io.FileOutputStream(dest).use { output ->
                    copyStream(input, output)
                }
            }
        } catch (t: Throwable) {
            runCatching { dest.delete() }
            throw t
        }
    }

    private fun copyStream(input: InputStream, output: OutputStream) {
        val buffer = ByteArray(1 shl 20)
        while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            output.write(buffer, 0, read)
        }
        output.flush()
    }

    private fun mimeTypeOf(name: String): String = when (extensionOf(name)) {
        "mp4" -> "video/mp4"
        "m4v" -> "video/x-m4v"
        "mkv" -> "video/x-matroska"
        "webm" -> "video/webm"
        "avi" -> "video/x-msvideo"
        "mov" -> "video/quicktime"
        "ts", "m2ts" -> "video/mp2t"
        "flv" -> "video/x-flv"
        "wmv" -> "video/x-ms-wmv"
        "mpg", "mpeg" -> "video/mpeg"
        "3gp" -> "video/3gpp"
        else -> "video/mp4"
    }

    private fun status(
        active: Boolean,
        phase: String,
        message: String? = null,
        error: String? = null,
        state: StreamState? = null,
        url: String? = null,
        progress: Double? = null,
        downloadRate: Int? = null,
        uploadRate: Int? = null,
        peers: Int? = null,
        seeds: Int? = null,
        torrentState: String? = null,
        buffering: Boolean? = null,
        done: Boolean? = null,
    ): MutableMap<String, Any?> {
        val map = mutableMapOf<String, Any?>(
            "active" to active,
            "phase" to phase,
            "buffering" to (buffering ?: false),
        )
        message?.let { map["message"] = it }
        error?.let { map["error"] = it }
        url?.let { map["url"] = it }
        progress?.let { map["progress"] = it }
        downloadRate?.let { map["downloadRate"] = it }
        uploadRate?.let { map["uploadRate"] = it }
        peers?.let { map["peers"] = it }
        seeds?.let { map["seeds"] = it }
        torrentState?.let { map["state"] = it }
        done?.let { map["done"] = it }
        if (state != null) {
            map["url"] = state.url
            map["infoHash"] = state.infoHash
            map["name"] = state.name
            map["fileName"] = state.fileName
            map["size"] = state.fileSize
        }
        if (active) {
            map["saving"] = saving
            savedPath?.let { map["savedPath"] = it }
            saveError?.let { map["saveError"] = it }
            selectionWarning?.let { map["selectionWarning"] = it }
        }
        return map
    }

    private fun emit(map: MutableMap<String, Any?>) {
        lastStatus = map
        onEvent?.invoke(map)
    }

    private fun isVideoFile(name: String): Boolean {
        val lower = name.lowercase()
        return VIDEO_EXTENSIONS.any { lower.endsWith(it) }
    }

    private fun extensionOf(name: String): String {
        val dot = name.lastIndexOf('.')
        return if (dot >= 0) name.substring(dot + 1).lowercase() else "mp4"
    }

    private fun formatRate(bytesPerSecond: Int): String {
        val value = bytesPerSecond.toLong()
        return when {
            value >= 1024L * 1024L ->
                String.format("%.1f MB/s", value / (1024.0 * 1024.0))
            value >= 1024L -> String.format("%.0f KB/s", value / 1024.0)
            else -> "$value B/s"
        }
    }

    companion object {
        private const val USER_AGENT =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
        private const val MAX_TORRENT_BYTES = 8L * 1024 * 1024
        private const val STALL_TIMEOUT_MS = 90_000L
        private const val DEADLINE_WINDOW = 8

        /** Carpeta visible en Galeria/Descargas/Archivos. */
        private const val SAVE_FOLDER = "Kujira"
        private const val LOCATION_GALLERY = "gallery"
        private const val LOCATION_DOWNLOADS = "downloads"
        private const val LOCATION_APP = "app"

        private val VIDEO_EXTENSIONS = listOf(
            ".mp4",
            ".m4v",
            ".mkv",
            ".webm",
            ".avi",
            ".mov",
            ".ts",
            ".m2ts",
            ".flv",
        )

        fun idleStatus(): MutableMap<String, Any?> = mutableMapOf(
            "active" to false,
            "phase" to "idle",
            "buffering" to false,
        )
    }
}
