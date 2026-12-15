import * as React from "react";
import {
    View,
    ActivityIndicator,
    Linking,
    ScrollView,
    Platform,
    Modal,
    TouchableOpacity,
    ImageBackground,
    Pressable,
    AppState,
    PermissionsAndroid,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import { Text } from "~/components/ui/text";
import { Button } from "~/components/ui/button";
import { Card } from "~/components/ui/card";
import { X, SkipForward, Maximize, Minimize } from "lucide-react-native";
import * as ScreenOrientation from "expo-screen-orientation";
import {
    Server,
    ChevronRight,
    Monitor,
    ExternalLink,
    Info,
} from "~/lib/icons/lucide";
import Video, { VideoRef } from "react-native-video";
import * as IntentLauncher from "expo-intent-launcher";
import {
    findExtractor,
    isExternalSupported,
    ExtractorResult,
} from "~/lib/extractors";
import { getProxiedUrl } from "~/modules/video-proxy";
import {
    addTorrentStatusListener,
    getTorrentStatus,
    isTorrentStreamAvailable,
    saveTorrentVideo,
    startTorrent,
    stopTorrent,
    type TorrentStreamStatus,
} from "~/modules/torrent-stream";
import { getTorrentSettings, type TorrentSaveLocation } from "~/lib/torrent-settings";
import { toast } from "sonner-native";
import axios from "axios";
import { addToHistory } from "~/lib/history";
import { syncEpisodeToMAL } from "~/lib/sync/service";

interface Server {
    id?: string;
    name: string;
    url: string;
    source: string;
    language?: string;
    type?: "torrent" | string;
    isBatch?: boolean;
    infoHash?: string;
    quality?: string;
    codec?: string;
    size?: string;
    sizeBytes?: number;
    seeders?: number;
    leechers?: number;
}

interface TorrentFile {
    name: string;
    size: string;
    sizeBytes: number;
}

interface EpisodeDetails {
    title: string;
    numberEpisode: string;
    servers: Server[];
    files?: TorrentFile[];
    release?: { isBatch?: boolean; infoHash?: string };
}

const BASE_API_URL = "https://kujira.unusualoticramo.workers.dev";

/** Nyaa entrega magnets, no URLs de video: hay que abrirlos en un cliente torrent. */
const isTorrentServer = (server: Server) =>
    server.type === "torrent" || server.url.startsWith("magnet:");

const VIDEO_EXTENSIONS = [
    ".mkv",
    ".mp4",
    ".avi",
    ".webm",
    ".m4v",
    ".ts",
    ".m2ts",
    ".mov",
    ".flv",
];

const isVideoFileName = (name: string) => {
    const lower = name.toLowerCase();
    return VIDEO_EXTENSIONS.some((ext) => lower.endsWith(ext));
};

const baseName = (name: string) => {
    const normalized = name.replace(/\\/g, "/");
    const slash = normalized.lastIndexOf("/");
    return slash >= 0 ? normalized.slice(slash + 1) : normalized;
};

function getImageSource(uri?: string, provider?: string) {
    if (!uri) return undefined;
    if (provider === "monoschinos" && uri) {
        return {
            uri,
            headers: {
                Referer: "https://monoschinos.lol/",
                "User-Agent":
                    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
            },
        };
    }
    return uri ? { uri } : undefined;
}

// Mismo User-Agent que usan los extractores; algunos hosts (Mp4Upload) ademas del
// Referer validan el UA para servir el video.
const VIDEO_UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/58.0.3029.110 Safari/537.3";

function formatRate(bytesPerSecond?: number) {
    if (!bytesPerSecond || bytesPerSecond <= 0) return "";
    if (bytesPerSecond >= 1024 * 1024) {
        return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`;
    }
    if (bytesPerSecond >= 1024) {
        return `${Math.round(bytesPerSecond / 1024)} KB/s`;
    }
    return `${bytesPerSecond} B/s`;
}

export default function EpisodeScreen() {
    const router = useRouter();
    const { url, provider, animeTitle, animeImage, animeUrl } =
        useLocalSearchParams<{
            url: string;
            provider: string;
            animeTitle?: string;
            animeImage?: string;
            animeUrl?: string;
        }>();

    const goToAnimeDetails = () => {
        if (!url) return;
        const animeSlug = animeUrl?.startsWith("/")
            ? animeUrl
            : provider === "nyaa" && animeTitle
              ? `/nyaa/anime/${encodeURIComponent(animeTitle)}`
              : url
                    .replace(/\/episode\//, "/anime/")
                    .replace(/-\d+$/, "");
        router.push({
            pathname: "/anime-details",
            params: { url: animeSlug, provider },
        });
    };
    const [details, setDetails] = React.useState<EpisodeDetails | null>(null);
    const [loading, setLoading] = React.useState(true);
    const [error, setError] = React.useState<string | null>(null);

    const [videoPlayerVisible, setVideoPlayerVisible] = React.useState(false);
    const [videoSource, setVideoSource] = React.useState<{
        uri: string;
        headers?: Record<string, string>;
    } | null>(null);
    const [isOptionModalVisible, setOptionModalVisible] = React.useState(false);
    const [selectedServer, setSelectedServer] = React.useState<Server | null>(
        null,
    );
    const [fileSelectorVisible, setFileSelectorVisible] =
        React.useState(false);
    const [batchServer, setBatchServer] = React.useState<Server | null>(null);
    const [chosenFileName, setChosenFileName] = React.useState<string | null>(
        null,
    );

    const videoRef = React.useRef<VideoRef>(null);
    const currentTimeRef = React.useRef(0);
    const [isBuffering, setIsBuffering] = React.useState(false);
    const [isLandscape, setIsLandscape] = React.useState(false);

    // Streaming de torrents (Nyaa): el modulo nativo descarga y sirve el video
    // en 127.0.0.1, y mpv/VLC lo reproducen desde ahi.
    const [torrentPreparing, setTorrentPreparing] = React.useState(false);
    const [torrentMessage, setTorrentMessage] = React.useState("");
    const [activeTorrent, setActiveTorrent] =
        React.useState<TorrentStreamStatus | null>(null);

    // Al cerrar el reproductor externo volvemos a la app: ahi se corta la
    // descarga. Si hay una copia en curso, se espera a que termine.
    const externalPlayerLaunchedAtRef = React.useRef(0);
    const autoSaveRequestedRef = React.useRef(false);
    const pendingTorrentStopRef = React.useRef(false);
    const internalTorrentRef = React.useRef(false);

    const finishTorrentAfterPlayback = async () => {
        let status: TorrentStreamStatus | null = null;
        try {
            status = await getTorrentStatus();
        } catch {
            status = null;
        }
        if (!status?.active) {
            setActiveTorrent(null);
            setChosenFileName(null);
            return;
        }

        // No borrar la cache mientras el modulo copia el video.
        const waitingForSave =
            status.saving ||
            (status.done &&
                autoSaveRequestedRef.current &&
                !status.savedPath &&
                !status.saveError);
        if (waitingForSave) {
            pendingTorrentStopRef.current = true;
            return;
        }

        // Si fallo el guardado, dejamos la tarjeta para poder reintentar.
        if (
            status.done &&
            autoSaveRequestedRef.current &&
            !status.savedPath &&
            status.saveError
        ) {
            pendingTorrentStopRef.current = false;
            return;
        }

        pendingTorrentStopRef.current = false;
        await stopTorrent().catch(() => {});
        setActiveTorrent(null);
        setChosenFileName(null);
    };

    const closeInternalPlayer = () => {
        setVideoPlayerVisible(false);
        setVideoSource(null);
        if (internalTorrentRef.current) {
            internalTorrentRef.current = false;
            void finishTorrentAfterPlayback();
        }
    };

    React.useEffect(() => {
        const subscription = addTorrentStatusListener((status) => {
            setActiveTorrent(status.active ? status : null);
            if (!status.active) {
                pendingTorrentStopRef.current = false;
                setChosenFileName(null);
                return;
            }
            if (status.message) {
                setTorrentMessage(status.message);
            }

            if (pendingTorrentStopRef.current && !status.saving) {
                if (!autoSaveRequestedRef.current || status.savedPath) {
                    pendingTorrentStopRef.current = false;
                    stopTorrent().catch(() => {});
                    setActiveTorrent(null);
                    setChosenFileName(null);
                }
            }
        });
        return () => subscription.remove();
    }, []);

    React.useEffect(() => {
        const refresh = () => {
            getTorrentStatus()
                .then((status) => {
                    setActiveTorrent(status.active ? status : null);
                })
                .catch(() => {});
        };

        refresh();

        // Al volver de mpv/VLC damos por cerrado el reproductor y liberamos la
        // descarga. Un regreso en menos de 2 s suele ser un intento fallido o
        // el selector cancelado, asi que solo refrescamos.
        const appStateSub = AppState.addEventListener("change", (state) => {
            if (state !== "active") return;

            const launchedAt = externalPlayerLaunchedAtRef.current;
            if (launchedAt > 0 && Date.now() - launchedAt > 2000) {
                externalPlayerLaunchedAtRef.current = 0;
                void finishTorrentAfterPlayback();
                return;
            }
            refresh();
        });

        return () => {
            appStateSub.remove();
            externalPlayerLaunchedAtRef.current = 0;
            pendingTorrentStopRef.current = false;
            autoSaveRequestedRef.current = false;
            internalTorrentRef.current = false;
            // Al salir del episodio liberamos libtorrent, el servidor y la cache.
            stopTorrent().catch(() => {});
        };
    }, []);

    // Mientras el reproductor esta abierto permitimos rotar; al cerrarlo
    // volvemos a bloquear en vertical (la app esta en portrait por defecto).
    React.useEffect(() => {
        if (videoPlayerVisible) {
            ScreenOrientation.unlockAsync().catch(() => {});
        } else {
            ScreenOrientation.lockAsync(
                ScreenOrientation.OrientationLock.PORTRAIT_UP,
            ).catch(() => {});
            setIsLandscape(false);
        }
        return () => {
            ScreenOrientation.lockAsync(
                ScreenOrientation.OrientationLock.PORTRAIT_UP,
            ).catch(() => {});
        };
    }, [videoPlayerVisible]);

    const toggleOrientation = async () => {
        try {
            if (isLandscape) {
                await ScreenOrientation.lockAsync(
                    ScreenOrientation.OrientationLock.PORTRAIT_UP,
                );
                setIsLandscape(false);
            } else {
                await ScreenOrientation.lockAsync(
                    ScreenOrientation.OrientationLock.LANDSCAPE,
                );
                setIsLandscape(true);
            }
        } catch {}
    };

    React.useEffect(() => {
        if (!url) return;

        const fetchData = async () => {
            setLoading(true);
            setError(null);
            try {
                if (provider === "jkanime") {
                    const p = new URL(url).pathname;
                    const parts = p.split("/").filter(Boolean);
                    const { data: html } = await axios.get<string>(`${url}`);
                    const { data } = await axios.post<EpisodeDetails>(
                        `${BASE_API_URL}/jkanimev2/episode/${parts[0]}-${parts[1]}`,
                        {
                            html,
                        },
                    );

                    setDetails(data);
                } else {
                    const episodeUrl = `${BASE_API_URL}${url}`;
                    const response = await fetch(episodeUrl);
                    if (!response.ok) {
                        throw new Error(`HTTP ${response.status}`);
                    }
                    const json = await response.json();
                    if (json?.error || !Array.isArray(json?.servers)) {
                        throw new Error(
                            json?.error ?? "Respuesta inválida del proveedor",
                        );
                    }
                    setDetails({ ...json, servers: json.servers ?? [] });
                }
            } catch (e) {
                console.error("[Episode] fetch error", e);
                setError("No se pudieron cargar los detalles del episodio");
            } finally {
                setLoading(false);
            }
        };

        fetchData();
    }, [url]);

    const batchVideoFiles = React.useMemo(() => {
        const files = details?.files ?? [];
        return files
            .filter((file) => isVideoFileName(file.name))
            .slice()
            .sort((a, b) =>
                a.name.localeCompare(b.name, undefined, {
                    numeric: true,
                    sensitivity: "base",
                }),
            );
    }, [details]);

    const closeFileSelector = () => {
        setFileSelectorVisible(false);
        setBatchServer(null);
    };

    const handleBatchFileSelect = async (fileName: string) => {
        const server = batchServer;
        setFileSelectorVisible(false);
        setBatchServer(null);
        if (!server) return;
        await startTorrentPlay(server, fileName);
    };

    const handleServerPress = (server: Server) => {
        if (
            isTorrentServer(server) &&
            isTorrentStreamAvailable &&
            (server.isBatch || details?.release?.isBatch)
        ) {
            if (batchVideoFiles.length > 1) {
                setBatchServer(server);
                setFileSelectorVisible(true);
                return;
            }
            if (batchVideoFiles.length === 1) {
                void startTorrentPlay(server, batchVideoFiles[0].name);
                return;
            }
        }
        setSelectedServer(server);
        setOptionModalVisible(true);
    };

    const addCurrentEpisodeToHistory = async () => {
        if (!animeTitle || !provider || !url || !details) return;

        try {
            const episodeNumberMatch = url.match(/-(\d+)$/);
            const episodeNumber =
                provider === "nyaa"
                    ? parseInt(details.numberEpisode, 10) || 0
                    : episodeNumberMatch
                      ? parseInt(episodeNumberMatch[1], 10)
                      : 0;

            const animeIdMatch = url.match(/\/([^\/]+)-\d+$/);
            const animeId = animeUrl?.startsWith("/")
                ? animeUrl
                : provider === "nyaa" && animeTitle
                  ? `/nyaa/anime/${encodeURIComponent(animeTitle)}`
                  : animeIdMatch
                    ? animeIdMatch[1]
                    : "";

            await addToHistory({
                episodeId: url,
                animeId: animeId,
                title: animeTitle,
                image: animeImage ?? "",
                episodeNumber: episodeNumber,
                provider: provider,
            });

            // Auto-sync to MyAnimeList
            if (episodeNumber > 0) {
                try {
                    const syncResult = await syncEpisodeToMAL(animeTitle, episodeNumber);
                    if (__DEV__) {
                        console.log(`[MAL Sync] Episode sync result:`, syncResult);
                    }
                } catch (syncError) {
                    // Fail silently - don't block video playback if sync fails
                    console.error("[MAL Sync] Failed to sync episode:", syncError);
                }
            }
        } catch (e) {
            console.error("Could not add to history", e);
        }
    };

    // Resuelve la URL directa del video usando el extractor del servidor (si existe).
    // El Referer siempre es la URL embed del servidor.
    const resolveSource = async (server: Server) => {
        let url = server.source;
        const extractor = findExtractor(server.name);
        if (extractor) {
            const result = await extractor.fn(server.url, server.url);
            if (result) {
                url =
                    typeof result === "string"
                        ? result
                        : (result as ExtractorResult).url;
            }
        }
        return { url, referer: server.url };
    };

    const openMagnet = async (magnet: string) => {
        if (Platform.OS !== "android") {
            await Linking.openURL(magnet).catch(() => {
                toast.error("No se pudo abrir el magnet", {
                    description: "Instala un cliente de torrents.",
                });
            });
            return;
        }

        const startActivity = (options: { data: string; type?: string }) =>
            IntentLauncher.startActivityAsync(
                "android.intent.action.VIEW",
                options,
            );

        try {
            // Primer intento: MIME que declaran Flud/LibreTorrent/qBittorrent.
            await startActivity({
                data: magnet,
                type: "application/x-bittorrent",
            });
        } catch {
            try {
                // Algunos clientes solo registran el esquema magnet, sin MIME.
                await startActivity({ data: magnet });
            } catch {
                await Linking.openURL(magnet).catch(() => {
                    toast.error("No hay cliente de torrents instalado", {
                        description:
                            "Instala Flud, LibreTorrent o qBittorrent para reproducir este episodio.",
                    });
                });
            }
        }
    };

    const handleInternalPlay = async () => {
        if (!selectedServer) return;
        await addCurrentEpisodeToHistory();

        const server = selectedServer;
        setOptionModalVisible(false);
        setSelectedServer(null);

        if (isTorrentServer(server)) {
            await openMagnet(server.url);
            return;
        }

        try {
            const { url, referer } = await resolveSource(server);
            if (!url) {
                toast.error("No se pudo obtener el video", {
                    description: `Servidor: ${server.name}`,
                });
                return;
            }
            internalTorrentRef.current = false;
            setVideoSource({ uri: url, headers: { Referer: referer } });
            setVideoPlayerVisible(true);
        } catch (e) {
            console.error("[InternalPlay] error", e);
            toast.error("Error al cargar el video", {
                description: server.name,
            });
        }
    };

    const handleExternalPlay = async () => {
        if (!selectedServer) return;
        await addCurrentEpisodeToHistory();

        const server = selectedServer;
        setOptionModalVisible(false);
        setSelectedServer(null);

        if (isTorrentServer(server)) {
            await openMagnet(server.url);
            return;
        }

        let url: string;
        let referer: string;
        let playUrl: string;
        try {
            ({ url, referer } = await resolveSource(server));
            if (!url) {
                toast.error("No se pudo obtener el video", {
                    description: `Servidor: ${server.name}`,
                });
                return;
            }
            // Reproductores externos (MPV/VLC) no pueden mandar el header Referer que
            // exigen algunos CDN (Mp4Upload, Uqload, YourUpload), por lo que el video
            // abre y se cierra al instante. Lo enrutamos por un proxy HTTP local que
            // inyecta el Referer; el player apunta a 127.0.0.1 y nunca ve el CDN directo.
            // Si el proxy no esta disponible, getProxiedUrl devuelve la URL original.
            playUrl = await getProxiedUrl(url, referer);
        } catch (e) {
            console.error("[ExternalPlay] error", e);
            toast.error("Error al abrir el video", { description: server.name });
            return;
        }

        const openVideoUrl = () =>
            Linking.openURL(playUrl).catch(() =>
                Linking.openURL(server.url).catch(() => {}),
            );

        if (Platform.OS === "android") {
            const title = `${animeTitle ?? ""} - Ep ${
                details?.numberEpisode ?? ""
            }`.trim();
            // Ademas del proxy, mandamos los headers en todos los formatos de extra
            // conocidos por si el player los aprovecha (p.ej. MX Player).
            IntentLauncher.startActivityAsync("android.intent.action.VIEW", {
                data: playUrl,
                type: "video/*",
                extra: {
                    // Formato "Key: Value"
                    "android.intent.extra.HTTP_HEADERS": [
                        `Referer: ${referer}`,
                        `User-Agent: ${VIDEO_UA}`,
                    ],
                    // MX Player: array alternado [clave, valor, clave, valor]
                    headers: [
                        "Referer",
                        referer,
                        "User-Agent",
                        VIDEO_UA,
                    ],
                    title,
                },
            }).catch(openVideoUrl);
        } else {
            openVideoUrl();
        }
    };

    /**
     * Abre la URL local en un reproductor externo. Probamos mpv, luego VLC,
     * luego el selector del sistema y, si no hay ninguno, el player interno.
     * No se hace await: startActivityAsync resuelve recien cuando el usuario
     * vuelve a la app, y queremos ocultar el overlay inmediatamente.
     */
    const openTorrentInPlayer = (playUrl: string) => {
        if (Platform.OS !== "android") {
            Linking.openURL(playUrl).catch(() => {
                setVideoSource({ uri: playUrl });
                setVideoPlayerVisible(true);
            });
            return;
        }

        const title = `${animeTitle ?? ""} - Ep ${
            details?.numberEpisode ?? ""
        }`.trim();

        const launch = (packageName?: string) => {
            externalPlayerLaunchedAtRef.current = Date.now();
            return IntentLauncher.startActivityAsync(
                "android.intent.action.VIEW",
                {
                    data: playUrl,
                    type: "video/*",
                    ...(packageName ? { packageName } : {}),
                    extra: { title },
                },
            );
        };

        const fallbackToInternal = () => {
            externalPlayerLaunchedAtRef.current = 0;
            internalTorrentRef.current = true;
            setVideoSource({ uri: playUrl });
            setVideoPlayerVisible(true);
        };

        launch("is.xyz.mpv")
            .catch(() => launch("org.videolan.vlc"))
            .catch(() => launch())
            .catch(fallbackToInternal);
    };

    /**
     * Android 7-9 escribe en Movies/Download publicos y necesita el permiso
     * en tiempo de ejecucion. Android 10+ y la carpeta de la app no.
     */
    const ensureSavePermission = async (
        location: TorrentSaveLocation,
    ): Promise<boolean> => {
        if (
            Platform.OS !== "android" ||
            Number(Platform.Version) >= 29 ||
            location === "app"
        ) {
            return true;
        }
        const granted = await PermissionsAndroid.request(
            PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE,
        );
        if (granted === PermissionsAndroid.RESULTS.GRANTED) return true;
        toast.error("Permiso denegado", {
            description:
                "Sin permiso de almacenamiento, elige 'Carpeta de la app' en Configuración.",
        });
        return false;
    };

    const startTorrentPlay = async (server: Server, fileName?: string) => {
        // Sin modulo nativo (iOS o build viejo) seguimos con el cliente externo.
        if (Platform.OS !== "android" || !isTorrentStreamAvailable) {
            await addCurrentEpisodeToHistory();
            await openMagnet(server.url);
            return;
        }

        await addCurrentEpisodeToHistory();
        setChosenFileName(fileName ?? null);
        setTorrentMessage("Obteniendo metadatos del torrent…");
        setTorrentPreparing(true);
        try {
            const title = `${animeTitle ?? ""} - Ep ${
                details?.numberEpisode ?? ""
            }`.trim();
            const torrentSettings = await getTorrentSettings();
            const canAutoSave = torrentSettings.saveEnabled
                ? await ensureSavePermission(torrentSettings.saveLocation)
                : false;
            autoSaveRequestedRef.current = canAutoSave;
            pendingTorrentStopRef.current = false;
            internalTorrentRef.current = false;
            const status = await startTorrent({
                magnet: server.url,
                torrentUrl: server.source,
                title,
                fileName,
                saveOnComplete: canAutoSave,
                saveLocation: torrentSettings.saveLocation,
            });
            if (!status.active) {
                // Se cancelo mientras se preparaba (stop o salida).
                setChosenFileName(null);
                return;
            }
            setActiveTorrent(status);
            if (status.selectionWarning) {
                toast.error("Archivo no encontrado en el torrent", {
                    description: status.selectionWarning,
                });
            }
            if (!status.url) {
                throw new Error("El servidor local no devolvió una URL");
            }
            openTorrentInPlayer(status.url);
        } catch (e) {
            console.error("[TorrentPlay] error", e);
            const message = e instanceof Error ? e.message : String(e);
            toast.error("No se pudo iniciar la descarga", {
                description: message,
            });
        } finally {
            setTorrentPreparing(false);
        }
    };

    const handleTorrentPlay = async () => {
        if (!selectedServer) return;
        const server = selectedServer;
        setOptionModalVisible(false);
        setSelectedServer(null);
        await startTorrentPlay(server);
    };

    const handleSaveTorrentVideo = async () => {
        try {
            const settings = await getTorrentSettings();
            if (!(await ensureSavePermission(settings.saveLocation))) return;

            const saved = await saveTorrentVideo(settings.saveLocation);
            const where =
                settings.saveLocation === "gallery"
                    ? "Galería (Movies/Kujira)"
                    : settings.saveLocation === "downloads"
                      ? "Descargas (Download/Kujira)"
                      : "carpeta de la app";
            toast.success("Video guardado", {
                description: `${saved.name} · ${where}`,
            });
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            toast.error("No se pudo guardar el video", {
                description: message,
            });
        }
    };

    const seekBy = (seconds: number) => {
        videoRef.current?.seek(currentTimeRef.current + seconds);
    };

    const closeOptionModal = () => {
        setOptionModalVisible(false);
        setSelectedServer(null);
    };

    const selectedIsTorrent =
        !!selectedServer && isTorrentServer(selectedServer);

    if (loading) {
        return (
            <View className="flex-1 justify-center items-center bg-background">
                <ActivityIndicator size="large" color="#8B5CF6" />
            </View>
        );
    }

    if (error || !details) {
        return (
            <View className="flex-1 justify-center items-center bg-background px-8">
                <Text className="text-destructive text-center text-[15px]">
                    {error || "No se pudieron cargar los detalles"}
                </Text>
            </View>
        );
    }

    return (
        <ScrollView className="flex-1 bg-background" contentContainerClassName="pb-10" showsVerticalScrollIndicator={false}>
            {/* Episode hero */}
            <View className="w-full h-[240px]">
                <ImageBackground
                    source={getImageSource(animeImage, provider)}
                    className="w-full h-full justify-end bg-secondary dark:bg-white/5"
                >
                    <LinearGradient
                        colors={["transparent", "rgba(0,0,0,0.6)", "rgba(0,0,0,0.92)"]}
                        locations={[0, 0.55, 1]}
                        style={{
                            paddingHorizontal: 20,
                            paddingTop: 60,
                            paddingBottom: 18,
                        }}
                    >
                        {animeTitle && (
                            <Text
                                className="text-white/70 text-[12px] font-semibold uppercase tracking-[1px]"
                                numberOfLines={1}
                            >
                                {animeTitle}
                            </Text>
                        )}
                        <Text
                            className="text-white text-[22px] font-extrabold leading-[26px] tracking-tight mt-1"
                            numberOfLines={2}
                        >
                            {details.title} - {details.numberEpisode}
                        </Text>
                    </LinearGradient>
                </ImageBackground>
            </View>

            <View className="px-5 pt-4">
                {/* Go to anime details */}
                <Button
                    variant="outline"
                    className="w-full mb-5 h-12 rounded-2xl flex-row gap-2"
                    onPress={goToAnimeDetails}
                >
                    <Info size={18} className="text-foreground" />
                    <Text>Ver anime</Text>
                </Button>

                {activeTorrent?.active && (
                    <Card className="mb-5 p-4 rounded-[18px] border-sky-500/30 bg-sky-500/5">
                        <View className="flex-row items-center justify-between">
                            <View className="flex-row items-center gap-2 flex-1">
                                <ActivityIndicator size="small" color="#0284C7" />
                                <Text className="text-foreground text-[13px] font-bold">
                                    Torrent activo
                                </Text>
                            </View>
                            <Button
                                variant="ghost"
                                className="h-8 px-3"
                                onPress={() => {
                                    stopTorrent().catch(() => {});
                                    setActiveTorrent(null);
                                    setChosenFileName(null);
                                }}
                            >
                                <Text className="text-destructive text-[12px]">
                                    Detener
                                </Text>
                            </Button>
                        </View>
                        <Text
                            className="text-muted-foreground text-[11px] mt-1"
                            numberOfLines={1}
                        >
                            {baseName(
                                activeTorrent.fileName ??
                                    chosenFileName ??
                                    activeTorrent.name ??
                                    "Video",
                            )}{" "}
                            ·{" "}
                            {Math.round((activeTorrent.progress ?? 0) * 100)}%
                            {formatRate(activeTorrent.downloadRate)
                                ? ` · ${formatRate(activeTorrent.downloadRate)}`
                                : ""}
                            {activeTorrent.peers != null
                                ? ` · ${activeTorrent.peers} conexiones`
                                : ""}
                        </Text>
                        <Text className="text-muted-foreground text-[11px] mt-0.5">
                            {activeTorrent.phase === "buffering"
                                ? "Cargando..."
                                : activeTorrent.phase === "streaming"
                                  ? "Reproduciendo"
                                  : activeTorrent.message ?? ""}
                        </Text>
                        {activeTorrent.done &&
                            activeTorrent.saving &&
                            !activeTorrent.savedPath && (
                                <View className="flex-row items-center gap-2 mt-3">
                                    <ActivityIndicator
                                        size="small"
                                        color="#10B981"
                                    />
                                    <Text className="text-muted-foreground text-[11px]">
                                        Guardando copia del video…
                                    </Text>
                                </View>
                            )}
                        {activeTorrent.done &&
                            !activeTorrent.saving &&
                            !activeTorrent.savedPath && (
                                <Button
                                    variant="outline"
                                    className="h-9 rounded-xl mt-3"
                                    onPress={handleSaveTorrentVideo}
                                >
                                    <Text className="text-[12px]">
                                        Guardar video
                                    </Text>
                                </Button>
                            )}
                        {activeTorrent.savedPath && (
                            <Text
                                className="text-emerald-600 dark:text-emerald-400 text-[11px] mt-2"
                                numberOfLines={1}
                            >
                                Guardado: {activeTorrent.savedPath}
                            </Text>
                        )}
                        {activeTorrent.saveError &&
                            !activeTorrent.savedPath && (
                                <Text className="text-amber-600 dark:text-amber-400 text-[11px] mt-2">
                                    No se pudo guardar:{" "}
                                    {activeTorrent.saveError}
                                </Text>
                            )}
                    </Card>
                )}

                <Text className="text-[15px] font-bold text-foreground mb-3">
                    Servidores disponibles
                </Text>
                <View className="gap-y-4">
                    {(() => {
                        const groupBy = <T,>(arr: T[], fn: (x: T) => string) =>
                            arr.reduce(
                                (acc, cur) => {
                                    const k = fn(cur);
                                    (acc[k] ??= []).push(cur);
                                    return acc;
                                },
                                {} as Record<string, T[]>,
                            );
                        const byLang = groupBy(details.servers, (s) => s.language || "SUB");
                        const orderedLangs = Object.keys(byLang).sort((a, b) => {
                            if (a === b) return 0;
                            if (a === "SUB") return -1;
                            if (b === "SUB") return 1;
                            if (a === "DUB") return -1;
                            if (b === "DUB") return 1;
                            return a.localeCompare(b);
                        });
                        return orderedLangs.map((lang) => (
                            <View key={lang} className="gap-y-2.5">
                                <View
                                    className={`self-start px-3 py-1 rounded-full ${lang === "DUB" ? "bg-[#8B5CF6]/15 dark:bg-[#8B5CF6]/25" : "bg-sky-500/15"}`}
                                >
                                    <Text
                                        className={`text-[11px] font-extrabold tracking-[1px] ${lang === "DUB" ? "text-[#5B21B6] dark:text-[#C4B5FD]" : "text-sky-600 dark:text-sky-300"}`}
                                    >
                                        {lang}
                                    </Text>
                                </View>
                                <View className="gap-y-2">
                                    {byLang[lang].map((server) => {
                                        const isTorrent = isTorrentServer(server);
                                        const isPressable =
                                            isTorrent ||
                                            !!findExtractor(server.name);
                                        const external = isExternalSupported(server.name);
                                        const torrentMeta = [
                                            server.size,
                                            server.seeders != null
                                                ? `${server.seeders} seeds`
                                                : null,
                                        ]
                                            .filter(Boolean)
                                            .join(" · ");

                                        return (
                                            <Pressable
                                                key={`${lang}-${server.name}-${server.url}`}
                                                onPress={() => handleServerPress(server)}
                                                disabled={!isPressable}
                                                className={
                                                    isPressable
                                                        ? "active:opacity-70 active:scale-[0.99]"
                                                        : "opacity-40"
                                                }
                                            >
                                                <Card className="flex-row items-center p-4 rounded-[18px] border-border/60">
                                                    <View className="w-9 h-9 rounded-full bg-secondary dark:bg-white/10 items-center justify-center">
                                                        <Server
                                                            size={17}
                                                            className="text-muted-foreground"
                                                        />
                                                    </View>
                                                    <View className="flex-1 ml-3">
                                                        <Text className="text-foreground text-[14px] font-semibold" numberOfLines={1}>
                                                            {server.name}
                                                        </Text>
                                                        {isTorrent && !!torrentMeta && (
                                                            <Text className="text-muted-foreground text-[11px] mt-0.5" numberOfLines={1}>
                                                                {torrentMeta}
                                                            </Text>
                                                        )}
                                                    </View>
                                                    {isPressable && (
                                                        <View
                                                            className={`mr-2 px-2.5 py-1 rounded-full ${
                                                                isTorrent
                                                                    ? "bg-sky-500/15"
                                                                    : external
                                                                      ? "bg-green-500/15"
                                                                      : "bg-amber-500/15"
                                                            }`}
                                                        >
                                                            <Text
                                                                className={`text-[11px] font-bold ${
                                                                    isTorrent
                                                                        ? "text-sky-600 dark:text-sky-300"
                                                                        : external
                                                                          ? "text-green-600 dark:text-green-400"
                                                                          : "text-amber-600 dark:text-amber-400"
                                                                }`}
                                                            >
                                                                {isTorrent
                                                                    ? "Torrent"
                                                                    : external
                                                                      ? "Interno y externo"
                                                                      : "Solo interno"}
                                                            </Text>
                                                        </View>
                                                    )}
                                                    {isPressable && (
                                                        <ChevronRight
                                                            size={18}
                                                            className="text-muted-foreground"
                                                        />
                                                    )}
                                                </Card>
                                            </Pressable>
                                        );
                                    })}
                                </View>
                            </View>
                        ));
                    })()}
                </View>
            </View>

            <Modal
                visible={isOptionModalVisible}
                onRequestClose={closeOptionModal}
                transparent
                animationType="fade"
            >
                <View className="flex-1 justify-center items-center bg-black/70 p-5">
                    <View className="bg-card p-6 rounded-[24px] w-full max-w-sm border border-border/60 shadow-xl shadow-black/40">
                        <Text className="text-[17px] font-extrabold tracking-tight text-foreground text-center">
                            Seleccionar reproductor
                        </Text>
                        <Text className="text-[13px] text-muted-foreground text-center mt-1 mb-5">
                            {selectedIsTorrent
                                ? "Se reproducirá desde un servidor local; la primera vez puede tardar en conectar."
                                : "¿Cómo quieres ver este episodio?"}
                        </Text>
                        <View className="gap-y-2.5">
                            {selectedIsTorrent ? (
                                <>
                                    {isTorrentStreamAvailable && (
                                        <Button
                                            onPress={handleTorrentPlay}
                                            disabled={torrentPreparing}
                                            className="flex-row gap-2 h-12 rounded-2xl"
                                        >
                                            <Monitor
                                                size={18}
                                                className="text-primary-foreground"
                                            />
                                            <Text>Reproducir con mpv/VLC</Text>
                                        </Button>
                                    )}
                                    <Button
                                        onPress={handleExternalPlay}
                                        variant={
                                            isTorrentStreamAvailable
                                                ? "secondary"
                                                : "default"
                                        }
                                        className="flex-row gap-2 h-12 rounded-2xl"
                                    >
                                        <ExternalLink
                                            size={18}
                                            className={
                                                isTorrentStreamAvailable
                                                    ? "text-secondary-foreground"
                                                    : "text-primary-foreground"
                                            }
                                        />
                                        <Text>
                                            Abrir en cliente de torrents
                                        </Text>
                                    </Button>
                                    {!isTorrentStreamAvailable && (
                                        <Text className="text-xs text-amber-600 dark:text-amber-400 text-center mt-3 leading-4">
                                            Esta versión no incluye la descarga
                                            interna; se abrirá el magnet en tu
                                            cliente.
                                        </Text>
                                    )}
                                </>
                            ) : (
                                <>
                                    <Button
                                        onPress={handleInternalPlay}
                                        className="flex-row gap-2 h-12 rounded-2xl"
                                    >
                                        <Monitor
                                            size={18}
                                            className="text-primary-foreground"
                                        />
                                        <Text>Interno</Text>
                                    </Button>
                                    <Button
                                        onPress={handleExternalPlay}
                                        variant="secondary"
                                        className="flex-row gap-2 h-12 rounded-2xl"
                                    >
                                        <ExternalLink
                                            size={18}
                                            className="text-secondary-foreground"
                                        />
                                        <Text>Externo</Text>
                                    </Button>
                                </>
                            )}
                        </View>
                        {selectedServer &&
                            !selectedIsTorrent &&
                            !isExternalSupported(selectedServer.name) && (
                                <Text className="text-xs text-amber-600 dark:text-amber-400 text-center mt-3 leading-4">
                                    {selectedServer.name} solo funciona en el
                                    reproductor interno.
                                </Text>
                            )}
                        <Button
                            onPress={closeOptionModal}
                            variant="ghost"
                            className="mt-3 h-11 rounded-2xl"
                        >
                            <Text>Cancelar</Text>
                        </Button>
                    </View>
                </View>
            </Modal>

            <Modal
                visible={fileSelectorVisible}
                onRequestClose={closeFileSelector}
                transparent
                animationType="fade"
            >
                <View className="flex-1 justify-center items-center bg-black/70 p-5">
                    <View className="bg-card p-5 rounded-[24px] w-full max-w-sm border border-border/60 shadow-xl shadow-black/40">
                        <Text className="text-[17px] font-extrabold tracking-tight text-foreground text-center">
                            Seleccionar archivo
                        </Text>
                        <Text
                            className="text-[13px] text-muted-foreground text-center mt-1 mb-4"
                            numberOfLines={2}
                        >
                            {batchServer?.name ??
                                "Este torrent contiene varios videos"}
                        </Text>
                        <ScrollView
                            style={{ maxHeight: 380 }}
                            showsVerticalScrollIndicator={false}
                        >
                            <View className="gap-y-2">
                                {batchVideoFiles.map((file) => (
                                    <TouchableOpacity
                                        key={file.name}
                                        onPress={() =>
                                            handleBatchFileSelect(file.name)
                                        }
                                        className="p-3 rounded-2xl border border-border/60 bg-secondary/50 active:opacity-70"
                                    >
                                        <Text
                                            className="text-foreground text-[13px] font-semibold"
                                            numberOfLines={2}
                                        >
                                            {baseName(file.name)}
                                        </Text>
                                        {!!file.size && (
                                            <Text className="text-muted-foreground text-[11px] mt-1">
                                                {file.size}
                                            </Text>
                                        )}
                                    </TouchableOpacity>
                                ))}
                            </View>
                        </ScrollView>
                        <Button
                            onPress={closeFileSelector}
                            variant="ghost"
                            className="mt-3 h-11 rounded-2xl"
                        >
                            <Text>Cancelar</Text>
                        </Button>
                    </View>
                </View>
            </Modal>

            <Modal
                visible={torrentPreparing}
                transparent
                animationType="fade"
                onRequestClose={() => {}}
            >
                <View className="flex-1 bg-black/80 items-center justify-center px-6">
                    <View className="bg-card p-6 rounded-[24px] w-full max-w-sm border border-border/60 items-center">
                        <ActivityIndicator size="large" color="#8B5CF6" />
                        <Text className="text-foreground text-[16px] font-extrabold mt-4">
                            Preparando descarga
                        </Text>
                        <Text className="text-muted-foreground text-center text-[13px] mt-1 leading-5">
                            {torrentMessage ||
                                "Obteniendo metadatos y buscando conexiones…"}
                        </Text>
                        <Text className="text-muted-foreground/70 text-center text-[11px] mt-3 leading-4">
                            La descarga continúa en segundo plano mientras el
                            reproductor está abierto.
                        </Text>
                        <Button
                            variant="secondary"
                            className="mt-5 h-10 px-6 rounded-xl"
                            onPress={() => {
                                // requestStop corta la espera de metadatos sin
                                // bloquear; el overlay se cierra enseguida.
                                stopTorrent().catch(() => {});
                                setTorrentPreparing(false);
                            }}
                        >
                            <Text>Cancelar</Text>
                        </Button>
                    </View>
                </View>
            </Modal>

            <Modal
                visible={videoPlayerVisible}
                onRequestClose={closeInternalPlayer}
                supportedOrientations={["portrait", "landscape"]}
            >
                <View className="flex-1 bg-black justify-center">
                    {videoSource && (
                        <Video
                            ref={videoRef}
                            source={{
                                uri: videoSource.uri,
                                headers: videoSource.headers,
                            }}
                            style={{ flex: 1 }}
                            controls
                            resizeMode="contain"
                            onProgress={(d) => {
                                currentTimeRef.current = d.currentTime;
                            }}
                            onEnd={closeInternalPlayer}
                            onLoadStart={() => setIsBuffering(true)}
                            onLoad={() => setIsBuffering(false)}
                            onBuffer={({ isBuffering: b }) =>
                                setIsBuffering(b)
                            }
                            onReadyForDisplay={() => setIsBuffering(false)}
                            onError={(e) => {
                                console.error("[Video] error", e);
                                setIsBuffering(false);
                                toast.error("No se pudo reproducir el video", {
                                    description:
                                        "Prueba otro servidor o el modo externo",
                                });
                                closeInternalPlayer();
                            }}
                        />
                    )}

                    {/* Spinner de carga / buffering */}
                    {videoSource && isBuffering && (
                        <View
                            pointerEvents="none"
                            className="absolute inset-0 items-center justify-center"
                        >
                            <ActivityIndicator size="large" color="white" />
                        </View>
                    )}

                    {/* Barra superior de controles */}
                    {videoSource && (
                        <View className="absolute top-0 left-0 right-0">
                            <LinearGradient
                                colors={["rgba(0,0,0,0.65)", "transparent"]}
                                style={{
                                    flexDirection: "row",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    paddingHorizontal: 16,
                                    paddingTop: 44,
                                    paddingBottom: 28,
                                }}
                            >
                                <TouchableOpacity
                                    className="bg-black/60 border border-white/15 rounded-full p-2.5"
                                    onPress={toggleOrientation}
                                >
                                    {isLandscape ? (
                                        <Minimize size={20} color="white" />
                                    ) : (
                                        <Maximize size={20} color="white" />
                                    )}
                                </TouchableOpacity>

                                <TouchableOpacity
                                    className="flex-row items-center gap-1.5 bg-[#7C3AED] rounded-full px-4 py-2.5"
                                    onPress={() => seekBy(85)}
                                >
                                    <SkipForward size={16} color="white" />
                                    <Text className="text-white text-xs font-bold">
                                        Saltar intro
                                    </Text>
                                </TouchableOpacity>

                                <TouchableOpacity
                                    className="bg-black/60 border border-white/15 rounded-full p-2.5"
                                    onPress={closeInternalPlayer}
                                >
                                    <X size={20} color="white" />
                                </TouchableOpacity>
                            </LinearGradient>
                        </View>
                    )}
                </View>
            </Modal>
        </ScrollView>
    );
}
