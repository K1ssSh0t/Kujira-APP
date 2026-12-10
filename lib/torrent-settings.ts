import AsyncStorage from "@react-native-async-storage/async-storage";

/** Destino de la copia del video cuando termina la descarga. */
export type TorrentSaveLocation = "gallery" | "downloads" | "app";

export interface TorrentSettings {
  /** Copiar el video automaticamente al terminar la descarga. */
  saveEnabled: boolean;
  /** Donde se guarda la copia. */
  saveLocation: TorrentSaveLocation;
}

const SETTINGS_KEY = "torrent_settings";

export const DEFAULT_TORRENT_SETTINGS: TorrentSettings = {
  saveEnabled: false,
  saveLocation: "gallery",
};

export const TORRENT_SAVE_LOCATIONS: {
  value: TorrentSaveLocation;
  label: string;
  description: string;
}[] = [
  {
    value: "gallery",
    label: "Galeria",
    description: "Movies/Kujira - visible en la galeria",
  },
  {
    value: "downloads",
    label: "Descargas",
    description: "Download/Kujira - visible en Archivos",
  },
  {
    value: "app",
    label: "Carpeta de la app",
    description: "Sin permisos; solo se ve desde la app",
  },
];

const isSaveLocation = (value: unknown): value is TorrentSaveLocation =>
  value === "gallery" || value === "downloads" || value === "app";

export async function getTorrentSettings(): Promise<TorrentSettings> {
  try {
    const raw = await AsyncStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_TORRENT_SETTINGS;

    const parsed = JSON.parse(raw) as Partial<TorrentSettings>;
    return {
      saveEnabled: parsed.saveEnabled === true,
      saveLocation: isSaveLocation(parsed.saveLocation)
        ? parsed.saveLocation
        : DEFAULT_TORRENT_SETTINGS.saveLocation,
    };
  } catch {
    return DEFAULT_TORRENT_SETTINGS;
  }
}

export async function setTorrentSettings(
  patch: Partial<TorrentSettings>,
): Promise<TorrentSettings> {
  const current = await getTorrentSettings();
  const next: TorrentSettings = {
    saveEnabled:
      patch.saveEnabled !== undefined
        ? patch.saveEnabled
        : current.saveEnabled,
    saveLocation: isSaveLocation(patch.saveLocation)
      ? patch.saveLocation
      : current.saveLocation,
  };
  await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  return next;
}
