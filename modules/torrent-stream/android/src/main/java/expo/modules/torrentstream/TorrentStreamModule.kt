package expo.modules.torrentstream

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

class TorrentStreamModule : Module() {

    private var manager: TorrentStreamManager? = null

    /**
     * Expo ejecuta los AsyncFunction en una unica cola serial. Como `start`
     * puede tardar decenas de segundos bajando metadatos, lo corremos en este
     * worker para que `stop` y `getStatus` sigan respondiendo mientras tanto.
     */
    private val worker: ExecutorService by lazy {
        Executors.newSingleThreadExecutor { runnable ->
            Thread(runnable, "kujira-torrent-worker").apply { isDaemon = true }
        }
    }

    private fun getManager(): TorrentStreamManager {
        val existing = manager
        if (existing != null) {
            attachEmitter(existing)
            return existing
        }

        val context = appContext.reactContext?.applicationContext
            ?: appContext.currentActivity?.applicationContext
            ?: throw IllegalStateException("Sin contexto de Android")

        val created = TorrentStreamManager(context)
        attachEmitter(created)
        manager = created
        return created
    }

    private fun attachEmitter(target: TorrentStreamManager) {
        target.onEvent = { status ->
            runCatching { sendEvent("onTorrentStatus", status) }
        }
    }

    override fun definition() = ModuleDefinition {
        Name("TorrentStream")

        Events("onTorrentStatus")

        AsyncFunction("start") { options: Map<String, Any?>, promise: Promise ->
            val target = getManager()
            val magnet = options["magnet"] as? String
            val torrentUrl = options["torrentUrl"] as? String
            val title = options["title"] as? String
            val fileName = options["fileName"] as? String
            val saveOnComplete = options["saveOnComplete"] as? Boolean ?: false
            val saveLocation = options["saveLocation"] as? String

            worker.execute {
                try {
                    promise.resolve(
                        target.start(
                            magnet,
                            torrentUrl,
                            title,
                            saveOnComplete,
                            saveLocation,
                            fileName,
                        ),
                    )
                } catch (t: Throwable) {
                    promise.reject(
                        "ERR_TORRENT_START",
                        t.message ?: "No se pudo iniciar la descarga",
                        t,
                    )
                }
            }
        }

        AsyncFunction("saveVideo") { location: String?, promise: Promise ->
            val target = manager
            if (target == null) {
                promise.reject(
                    "ERR_TORRENT_SAVE",
                    "No hay una descarga activa",
                    null,
                )
                return@AsyncFunction
            }
            worker.execute {
                try {
                    promise.resolve(target.saveVideo(location))
                } catch (t: Throwable) {
                    promise.reject(
                        "ERR_TORRENT_SAVE",
                        t.message ?: "No se pudo guardar el video",
                        t,
                    )
                }
            }
        }

        AsyncFunction("stop") {
            val target = manager
            // Corta la espera en curso (metadatos) sin bloquear la cola del
            // modulo; la limpieza se encola en el worker.
            target?.requestStop()
            if (target != null) {
                worker.execute { runCatching { target.stop() } }
            }
        }

        AsyncFunction("getStatus") {
            manager?.getStatus() ?: TorrentStreamManager.idleStatus()
        }

        OnDestroy {
            val target = manager
            manager = null
            target?.requestStop()
            if (target != null) {
                worker.execute { runCatching { target.stop() } }
            }
            worker.shutdown()
        }
    }
}
