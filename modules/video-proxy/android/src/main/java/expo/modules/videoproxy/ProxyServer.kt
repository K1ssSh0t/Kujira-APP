package expo.modules.videoproxy

import fi.iki.elonen.NanoHTTPD
import java.net.HttpURLConnection
import java.net.URL

private const val USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/58.0.3029.110 Safari/537.3"

/**
 * Servidor HTTP local que actua de proxy: recibe la peticion del reproductor
 * externo (MPV/VLC) y la reenvia al CDN agregando el header Referer (y User-Agent),
 * que el reproductor no puede mandar por si mismo via intent.
 *
 * Soporta peticiones Range (necesario para que el player pueda buscar/seek),
 * reenviando el header Range al CDN y propagando el 206 + Content-Range de vuelta.
 *
 * Solo escucha en 127.0.0.1, por lo que es alcanzable unicamente desde el dispositivo.
 */
class ProxyServer : NanoHTTPD("127.0.0.1", 0) {

    override fun serve(session: IHTTPSession): Response {
        val params = session.parameters
        val target = params["url"]?.firstOrNull()
        val referer = params["referer"]?.firstOrNull()

        if (target.isNullOrEmpty()) {
            return newFixedLengthResponse(
                Response.Status.BAD_REQUEST,
                "text/plain",
                "missing url"
            )
        }

        return try {
            val conn = (URL(target).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = true
                connectTimeout = 15000
                readTimeout = 20000
                setRequestProperty("User-Agent", USER_AGENT)
                if (!referer.isNullOrEmpty()) setRequestProperty("Referer", referer)
                // Reenviar el Range del player para soportar seek / reproduccion parcial.
                session.headers["range"]?.let { setRequestProperty("Range", it) }
            }

            val code = conn.responseCode
            val mime = conn.contentType ?: "video/mp4"
            val length = conn.contentLengthLong
            val input = if (code >= 400) conn.errorStream else conn.inputStream

            val status =
                if (code == 206) Response.Status.PARTIAL_CONTENT else Response.Status.OK

            val response = if (length >= 0) {
                newFixedLengthResponse(status, mime, input, length)
            } else {
                newChunkedResponse(status, mime, input)
            }

            conn.getHeaderField("Content-Range")?.let {
                response.addHeader("Content-Range", it)
            }
            response.addHeader("Accept-Ranges", "bytes")
            response
        } catch (e: Exception) {
            newFixedLengthResponse(
                Response.Status.INTERNAL_ERROR,
                "text/plain",
                e.message ?: "proxy error"
            )
        }
    }
}
