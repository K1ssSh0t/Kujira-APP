package expo.modules.videoproxy

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import fi.iki.elonen.NanoHTTPD

class VideoProxyModule : Module() {
    private var server: ProxyServer? = null

    override fun definition() = ModuleDefinition {
        Name("VideoProxy")

        AsyncFunction("start") {
            val current = server
            if (current != null && current.isAlive) {
                return@AsyncFunction current.listeningPort
            }
            val s = ProxyServer()
            // daemon=true para que no bloquee la salida del proceso.
            s.start(NanoHTTPD.SOCKET_READ_TIMEOUT, true)
            server = s
            s.listeningPort
        }

        AsyncFunction("stop") {
            server?.stop()
            server = null
        }

        OnDestroy {
            server?.stop()
            server = null
        }
    }
}
