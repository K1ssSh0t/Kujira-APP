import { EventEmitter, requireNativeModule } from "expo-modules-core";

export type TorrentPhase =
    | "idle"
    | "metadata"
    | "buffering"
    | "streaming"
    | "error";

export type TorrentSaveLocation = "gallery" | "downloads" | "app";

export interface SavedTorrentVideo {
    /** Ruta absoluta o content:// URI del archivo guardado. */
    path: string;
    name: string;
    location: TorrentSaveLocation | string;
}

export interface TorrentStreamStatus {
    /** true mientras hay una sesion de streaming activa (aunque este en buffering). */
    active: boolean;
    phase?: TorrentPhase | string;
    message?: string;
    /** URL HTTP local (127.0.0.1) que se le pasa al reproductor. */
    url?: string;
    infoHash?: string;
    /** Nombre del torrent. */
    name?: string;
    /** Archivo de video elegido dentro del torrent. */
    fileName?: string;
    /** Tamano del archivo de video en bytes. */
    size?: number;
    /** Progreso de descarga del torrent, 0..1. */
    progress?: number;
    /** Bytes por segundo. */
    downloadRate?: number;
    uploadRate?: number;
    peers?: number;
    seeds?: number;
    state?: string;
    /** true si aun no hay datos suficientes para empezar a leer. */
    buffering?: boolean;
    /** true si el torrent termino de descargarse. */
    done?: boolean;
    /** true mientras se copia el video a la ubicacion elegida. */
    saving?: boolean;
    /** Ruta/URI de la copia guardada, si el usuario la activo. */
    savedPath?: string;
    /** Mensaje de error si la copia automatica fallo. */
    saveError?: string;
    /** Aviso si el fileName pedido no existia en el torrent y se uso el mayor. */
    selectionWarning?: string;
    error?: string;
}

export interface StartTorrentOptions {
    /** Magnet URI (obligatorio si no se pasa torrentUrl). */
    magnet?: string;
    /** URL del archivo .torrent (opcional, acelera la obtencion de metadatos). */
    torrentUrl?: string;
    /** Titulo para la notificacion del servicio. */
    title?: string;
    /** Archivo de video a reproducir dentro del torrent (packs/batches). */
    fileName?: string;
    /** Copiar el video automaticamente cuando termine la descarga. */
    saveOnComplete?: boolean;
    /** Destino de la copia automatica. */
    saveLocation?: TorrentSaveLocation;
}

interface TorrentStreamNativeModule {
    start(options: StartTorrentOptions): Promise<TorrentStreamStatus>;
    stop(): Promise<void>;
    getStatus(): Promise<TorrentStreamStatus>;
    saveVideo(location?: string): Promise<SavedTorrentVideo>;
}

type TorrentEvents = {
    onTorrentStatus: (status: TorrentStreamStatus) => void;
};

let nativeModule: TorrentStreamNativeModule | null = null;
try {
    nativeModule =
        requireNativeModule<TorrentStreamNativeModule>("TorrentStream");
} catch {
    nativeModule = null;
}

/** true solo en Android con el modulo nativo compilado. */
export const isTorrentStreamAvailable = nativeModule !== null;

// Desde SDK 52 el modulo nativo ya es un EventEmitter.
const emitter = nativeModule
    ? new EventEmitter<TorrentEvents>(nativeModule as never)
    : null;

/**
 * Arranca una sesion de streaming: resuelve metadatos, elige el video mas
 * grande, activa descarga secuencial y levanta un HTTP local con soporte Range.
 *
 * La promesa se resuelve cuando ya existe `url`, pero los datos pueden tardar
 * en llegar; el reproductor se queda esperando la respuesta HTTP.
 */
export async function startTorrent(
    options: StartTorrentOptions,
): Promise<TorrentStreamStatus> {
    if (!nativeModule) {
        throw new Error("La descarga de torrents no está disponible en esta versión");
    }
    return nativeModule.start(options);
}

/** Detiene la sesion, el servidor local y borra la cache del torrent. */
export async function stopTorrent(): Promise<void> {
    if (!nativeModule) return;
    await nativeModule.stop();
}

/**
 * Copia el video ya descargado a Galeria/Descargas o a la carpeta de la app.
 * Falla si la descarga todavia no llego al 100%.
 */
export async function saveTorrentVideo(
    location?: TorrentSaveLocation,
): Promise<SavedTorrentVideo> {
    if (!nativeModule) {
        throw new Error("La descarga de torrents no está disponible en esta versión");
    }
    return nativeModule.saveVideo(location);
}

/** Estado actual (util al volver del reproductor externo). */
export async function getTorrentStatus(): Promise<TorrentStreamStatus> {
    if (!nativeModule) return { active: false, phase: "idle" };
    return nativeModule.getStatus();
}

export function addTorrentStatusListener(
    listener: (status: TorrentStreamStatus) => void,
): { remove(): void } {
    if (!emitter) return { remove() {} };
    const subscription = emitter.addListener("onTorrentStatus", listener);
    return { remove: () => subscription.remove() };
}
