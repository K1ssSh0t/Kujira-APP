import AsyncStorage from "@react-native-async-storage/async-storage";
import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useState,
} from "react";
import { Platform } from "react-native";

export type Provider =
    | "tioanime"
    | "animeflv"
    | "animeav1"
    | "monoschinos"
    | "nyaa";

export const PROVIDERS: { id: Provider; name: string }[] = [
    { id: "tioanime", name: "TioAnime" },
    { id: "animeflv", name: "AnimeFLV" },
    { id: "animeav1", name: "AnimeAV1" },
    { id: "monoschinos", name: "Monoschinos" },
    { id: "nyaa", name: "Nyaa · Erai-raws" },
];

const PROVIDER_STORAGE_KEY = "kujira-selected-provider";
const DEFAULT_PROVIDER: Provider = "tioanime";

function isProvider(value: unknown): value is Provider {
    return PROVIDERS.some((p) => p.id === value);
}

export async function getStoredProvider(): Promise<Provider | null> {
    try {
        const value =
            Platform.OS === "web" && typeof window !== "undefined"
                ? window.localStorage.getItem(PROVIDER_STORAGE_KEY)
                : await AsyncStorage.getItem(PROVIDER_STORAGE_KEY);
        return isProvider(value) ? value : null;
    } catch {
        return null;
    }
}

type ProviderContextType = {
    provider: Provider;
    setProvider: (provider: Provider) => void;
    hydrated: boolean;
};

const ProviderContext = createContext<ProviderContextType>({
    provider: DEFAULT_PROVIDER,
    setProvider: () => {},
    hydrated: false,
});

export function ProviderProvider({ children }: { children: React.ReactNode }) {
    const [provider, setProviderState] = useState<Provider>(DEFAULT_PROVIDER);
    const [hydrated, setHydrated] = useState(false);

    useEffect(() => {
        let mounted = true;
        getStoredProvider()
            .then((stored) => {
                if (mounted && stored) {
                    setProviderState(stored);
                }
            })
            .finally(() => {
                if (mounted) setHydrated(true);
            });
        return () => {
            mounted = false;
        };
    }, []);

    const setProvider = useCallback((value: Provider) => {
        if (!isProvider(value)) return;
        setProviderState(value);
        if (Platform.OS === "web" && typeof window !== "undefined") {
            window.localStorage.setItem(PROVIDER_STORAGE_KEY, value);
        } else {
            AsyncStorage.setItem(PROVIDER_STORAGE_KEY, value).catch(() => {});
        }
    }, []);

    const value = useMemo(
        () => ({ provider, setProvider, hydrated }),
        [provider, setProvider, hydrated],
    );

    return (
        <ProviderContext.Provider value={value}>
            {children}
        </ProviderContext.Provider>
    );
}

export function useProvider() {
    return useContext(ProviderContext);
}
