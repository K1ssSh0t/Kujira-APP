import * as React from "react";
import {
    View,
    ActivityIndicator,
    TouchableOpacity,
    TextInput,
    Image,
} from "react-native";
import Reanimated from "react-native-reanimated";
import { useHideOnScroll } from "~/lib/useHideOnScroll";
import { Text } from "~/components/ui/text";
import { useRouter } from "expo-router";
import { Search, SearchX } from "lucide-react-native";
import { useColorScheme } from "~/lib/useColorScheme";
import { ProviderSelector } from "~/components/ProviderSelector";
import { useProvider, Provider } from "~/lib/provider";
import { getCache, setCache } from "~/lib/cache";

const BASE_API_URL = "https://kujira.unusualoticramo.workers.dev";

interface Anime {
    name: string;
    image: string;
    url: string;
    type: string;
}

function getImageSource(uri: string, provider: Provider) {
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
    return { uri };
}

export default function Screen() {
    const router = useRouter();
    const { provider, setProvider } = useProvider();
    const [search, setSearch] = React.useState("");
    const [results, setResults] = React.useState<Anime[]>([]);
    const [loading, setLoading] = React.useState(false);
    const { isDarkColorScheme } = useColorScheme();
    const { scrollHandler, headerStyle, onHeaderLayout, reset } =
        useHideOnScroll(130);

    const handleProviderChange = (newProvider: Provider) => {
        setProvider(newProvider);
        setResults([]);
        setSearch("");
        reset();
    };

    // Si el proveedor cambia desde otra pestaña, limpiar resultados viejos.
    const previousProvider = React.useRef(provider);
    React.useEffect(() => {
        if (previousProvider.current !== provider) {
            previousProvider.current = provider;
            setResults([]);
            setSearch("");
            reset();
        }
    }, [provider, reset]);

    const handleSearch = async () => {
        const query = search.trim();
        if (!query) return;
        setLoading(true);
        setResults([]);

        const cacheKey = `search_anime_${provider}_${query}`;
        const cachedData = await getCache<Anime[]>(cacheKey);

        if (cachedData) {
            setResults(cachedData);
            setLoading(false);
            reset();
            return;
        }

        try {
            const response = await fetch(
                `${BASE_API_URL}/${provider}/search?title=${encodeURIComponent(query)}`,
            );
            let data = await response.json();

            if (provider === "animeflv") {
                data = data.map((item: Anime) => ({
                    ...item,
                    image: item.image?.startsWith("http") ? item.image : `https://animeflv.net${item.image}`,
                }));
            }
            if (provider === "monoschinos") {
                data = data.map((item: Anime) => ({
                    ...item,
                    image: item.image?.startsWith("http") ? item.image : `https://monoschinos.lol${item.image}`,
                }));
            }
            if (provider === "nyaa") {
                data = data.map((item: any) => ({
                    name: item.name,
                    image: item.image,
                    url: item.url,
                    type: item.type ?? "Anime",
                }));
            }

            setResults(data);
            await setCache(cacheKey, data);
        } catch (error) {
            console.error(error);
        } finally {
            setLoading(false);
            reset();
        }
    };

    const handleAnimePress = (anime: Anime) => {
        router.push({
            pathname: "/anime-details",
            params: {
                url: anime.url,
                provider: provider,
            },
        });
    };

    return (
        <View className="flex-1 px-4 pt-2 bg-background">
            <Reanimated.View style={[{ overflow: "hidden" }, headerStyle]}>
                <View onLayout={onHeaderLayout}>
                    <View className="flex-row items-center justify-between mb-2 gap-2">
                        <View className="flex-row items-center gap-2 flex-1">
                            <Text className="text-[22px] font-extrabold tracking-tight text-foreground">Search</Text>
                            <View className="px-2 py-1 rounded-full bg-[#8B5CF6]/12 dark:bg-[#8B5CF6]/20">
                                <Text className="text-[11px] font-bold text-[#5B21B6] dark:text-[#C4B5FD]">
                                    {results.length > 0 && !loading ? `${results.length} results` : "Explore"}
                                </Text>
                            </View>
                        </View>
                        <ProviderSelector
                            provider={provider}
                            onProviderChange={handleProviderChange}
                            compact
                        />
                    </View>

                    <View className="relative mb-2">
                        <View className="absolute left-4 top-0 bottom-0 justify-center z-10" pointerEvents="none">
                            <Search size={18} color={isDarkColorScheme ? "#A1A1AA" : "#636366"} />
                        </View>
                        <TextInput
                            className="h-12 bg-card border border-border rounded-2xl pl-11 pr-4 text-[15px] text-foreground"
                            placeholder="Buscar anime..."
                            placeholderTextColor={isDarkColorScheme ? "#A1A1AA" : "#636366"}
                            value={search}
                            onChangeText={setSearch}
                            onSubmitEditing={handleSearch}
                            returnKeyType="search"
                        />
                    </View>
                </View>
            </Reanimated.View>

            {loading ? (
                <ActivityIndicator size="large" className="flex-1" color="#8B5CF6" />
            ) : results.length === 0 ? (
                <View className="flex-1 justify-start items-center gap-3 px-8 pt-16">
                    <View className="w-14 h-14 rounded-full bg-secondary dark:bg-white/10 items-center justify-center">
                        <SearchX size={24} color="#7C3AED" />
                    </View>
                    <Text className="text-muted-foreground text-center text-[15px] leading-6">
                        {search ? `No results for "${search}".` : "Type a title above to start searching."}
                    </Text>
                </View>
            ) : (
                <Reanimated.FlatList
                    data={results}
                    keyExtractor={(item) => item.url}
                    contentContainerClassName="pt-1 pb-32"
                    showsVerticalScrollIndicator={false}
                    onScroll={scrollHandler}
                    scrollEventThrottle={16}
                    renderItem={({ item }) => (
                        <TouchableOpacity
                            onPress={() => handleAnimePress(item)}
                            className="flex-row items-center mb-2.5 p-2.5 bg-card border border-border/60 rounded-[18px]"
                            activeOpacity={0.7}
                        >
                            <Image
                                source={getImageSource(item.image, provider)}
                                className="w-16 h-24 rounded-xl mr-3 bg-secondary"
                            />
                            <View className="flex-1 pr-1">
                                <Text className="text-[15px] font-semibold text-foreground leading-5" numberOfLines={2}>
                                    {item.name}
                                </Text>
                                <View className="self-start mt-1.5 px-2.5 py-1 rounded-full bg-[#8B5CF6]/12 dark:bg-[#8B5CF6]/20">
                                    <Text className="text-[11px] font-bold text-[#5B21B6] dark:text-[#C4B5FD]">
                                        {item.type}
                                    </Text>
                                </View>
                            </View>
                        </TouchableOpacity>
                    )}
                />
            )}
        </View>
    );
}
