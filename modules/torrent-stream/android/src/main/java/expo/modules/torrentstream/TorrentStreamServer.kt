package expo.modules.torrentstream

import fi.iki.elonen.NanoHTTPD
import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream
import java.io.RandomAccessFile
import kotlin.math.max
import kotlin.math.min

/**
 * HTTP local (solo 127.0.0.1) que sirve el archivo elegido del torrent.
 *
 * Soporta `Range` porque los reproductores lo usan para seek y para empezar
 * antes de tener el archivo completo. Las lecturas se bloquean hasta que la
 * pieza correspondiente esta en disco; el reproductor simplemente espera.
 */
class TorrentStreamServer(
    private val manager: TorrentStreamManager,
) : NanoHTTPD("127.0.0.1", 0) {

    override fun serve(session: IHTTPSession): Response {
        val token = session.parameters["token"]?.firstOrNull()
        val state = manager.currentState()
        if (state == null || token != state.token || !manager.isTokenActive(token)) {
            return text(Response.Status.FORBIDDEN, "descarga no activa")
        }

        val total = state.fileSize
        if (total <= 0) {
            return text(Response.Status.INTERNAL_ERROR, "archivo vacío")
        }

        var start = 0L
        var end = total - 1
        var partial = false

        parseRange(session.headers["range"], total)?.let { range ->
            start = range.first
            end = range.second
            partial = true
        }

        if (start < 0 || start >= total || start > end) {
            val response = text(
                Response.Status.RANGE_NOT_SATISFIABLE,
                "Rango inválido",
            )
            response.addHeader("Content-Range", "bytes */$total")
            return response
        }

        val length = end - start + 1
        val mime = mimeFor(state.fileName)
        val status =
            if (partial) Response.Status.PARTIAL_CONTENT else Response.Status.OK

        val response = if (session.method == Method.HEAD) {
            newFixedLengthResponse(
                status,
                mime,
                ByteArrayInputStream(ByteArray(0)),
                length,
            )
        } else {
            newFixedLengthResponse(
                status,
                mime,
                TorrentFileInputStream(manager, state, start, length),
                length,
            )
        }

        response.addHeader("Accept-Ranges", "bytes")
        response.addHeader("Cache-Control", "no-store")
        if (partial) {
            response.addHeader("Content-Range", "bytes $start-$end/$total")
        }
        return response
    }

    private fun parseRange(header: String?, total: Long): Pair<Long, Long>? {
        if (header.isNullOrBlank()) return null
        val match = RANGE_REGEX.find(header) ?: return null
        val first = match.groupValues[1]
        val second = match.groupValues[2]

        return when {
            first.isNotEmpty() -> {
                val start = first.toLongOrNull() ?: return null
                val end = if (second.isNotEmpty()) {
                    min(second.toLongOrNull() ?: (total - 1), total - 1)
                } else {
                    total - 1
                }
                if (start < 0 || start >= total || start > end) return null
                start to end
            }
            second.isNotEmpty() -> {
                // Sufijo: bytes=-N (ultimos N bytes).
                val suffix = second.toLongOrNull() ?: return null
                if (suffix <= 0) return null
                max(0, total - suffix) to (total - 1)
            }
            else -> null
        }
    }

    private fun mimeFor(fileName: String): String {
        val lower = fileName.lowercase()
        return when {
            lower.endsWith(".mkv") -> "video/x-matroska"
            lower.endsWith(".webm") -> "video/webm"
            lower.endsWith(".avi") -> "video/x-msvideo"
            lower.endsWith(".ts") || lower.endsWith(".m2ts") -> "video/mp2t"
            lower.endsWith(".flv") -> "video/x-flv"
            lower.endsWith(".mov") -> "video/quicktime"
            else -> "video/mp4"
        }
    }

    private fun text(status: Response.IStatus, message: String): Response =
        newFixedLengthResponse(status, "text/plain", message)

    companion object {
        private val RANGE_REGEX = Regex("bytes=(\\d*)-(\\d*)")
    }
}

/**
 * InputStream que crece con el torrent. Antes de cada bloque espera (sin
 * cortar la conexion) a que la pieza que lo contiene este disponible.
 */
private class TorrentFileInputStream(
    private val manager: TorrentStreamManager,
    private val state: TorrentStreamManager.StreamState,
    private val startOffset: Long,
    private val length: Long,
) : InputStream() {

    private val file = RandomAccessFile(state.filePath, "rw")
    private var position = 0L
    private val single = ByteArray(1)

    override fun read(): Int {
        val read = read(single, 0, 1)
        return if (read <= 0) -1 else single[0].toInt() and 0xff
    }

    override fun read(b: ByteArray, off: Int, len: Int): Int {
        if (position >= length) return -1
        if (len <= 0) return 0

        val absolute = startOffset + position
        manager.awaitReadable(state, absolute)

        val available = manager.readableInPiece(state, absolute)
        val toRead = min(
            min(len.toLong(), available),
            length - position,
        ).toInt()
        if (toRead <= 0) return -1

        file.seek(absolute)
        val read = file.read(b, off, toRead)
        if (read <= 0) {
            throw IOException("No se pudieron leer datos del archivo")
        }
        position += read
        return read
    }

    override fun available(): Int = 0

    override fun close() {
        runCatching { file.close() }
    }
}
