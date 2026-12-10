import React, { useState, useEffect } from "react";
import {
  View,
  ScrollView,
  ActivityIndicator,
  Alert,
  Pressable,
  Switch,
} from "react-native";
import { Text } from "~/components/ui/text";
import { Button } from "~/components/ui/button";
import { UpdateCard } from "~/components/UpdateCard";
import { toast } from "sonner-native";
import { useSyncStatus, useManualSync } from "~/lib/sync/hooks";
import { clearSyncConfig } from "~/lib/sync/config";
import { initiateMALAuth, checkBackendStatus } from "~/lib/sync/mal-client";
import {
  DEFAULT_TORRENT_SETTINGS,
  TORRENT_SAVE_LOCATIONS,
  getTorrentSettings,
  setTorrentSettings,
  type TorrentSettings,
} from "~/lib/torrent-settings";

export default function ConfigScreen() {
  const { config, authenticated, loading: statusLoading, reload } = useSyncStatus();
  const { syncing, result, syncHistory, syncLibrary, syncAll } = useManualSync();

  const [authenticating, setAuthenticating] = useState(false);
  const [backendReady, setBackendReady] = useState<boolean | null>(null);
  const [torrentSettings, setTorrentSettingsState] = useState<TorrentSettings>(
    DEFAULT_TORRENT_SETTINGS
  );

  useEffect(() => {
    checkBackend();
    getTorrentSettings().then(setTorrentSettingsState).catch(() => {});
  }, []);

  const updateTorrentSettings = async (
    patch: Partial<TorrentSettings>
  ): Promise<void> => {
    try {
      const next = await setTorrentSettings(patch);
      setTorrentSettingsState(next);
    } catch {
      toast.error("No se pudo guardar la configuración");
    }
  };

  const checkBackend = async () => {
    const status = await checkBackendStatus();
    setBackendReady(status.configured);
    if (!status.configured) {
      console.log("[Config] Backend status:", status.message);
    }
  };

  const handleConnectMAL = async () => {
    if (!backendReady) {
      toast.error("Backend Not Ready", {
        description: "The Kujira backend is not configured for MAL authentication",
      });
      return;
    }

    setAuthenticating(true);
    try {
      console.log("[Config] Starting MAL authentication via backend...");

      // Initiate OAuth flow - backend handles everything
      const authResult = await initiateMALAuth();

      console.log("[Config] Auth result:", authResult.type);

      // The callback is handled by auth-callback.tsx
      if (authResult.type === "dismiss" || authResult.type === "cancel") {
        toast.info("Authentication Cancelled");
      }
      
      // Reload config to show updated connection status
      reload();
    } catch (error: any) {
      console.log("[Config] MAL auth error:", error);
      toast.error("Authentication Failed", {
        description: error.message || "Please try again",
      });
    } finally {
      setAuthenticating(false);
    }
  };

  const handleDisconnect = () => {
    Alert.alert(
      "Disconnect MyAnimeList",
      "Are you sure you want to disconnect your MyAnimeList account?",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Disconnect",
          style: "destructive",
          onPress: async () => {
            try {
              await clearSyncConfig();
              toast.success("Disconnected", {
                description: "Your MyAnimeList account has been disconnected",
              });
              reload();
            } catch (error: any) {
              toast.error("Failed to Disconnect", {
                description: error.message,
              });
            }
          },
        },
      ]
    );
  };

  const handleSyncHistory = async () => {
    await syncHistory();
    if (result) {
      if (result.success) {
        toast.success("History Synced", {
          description: `Synced ${result.updated?.length || 0} items`,
        });
      } else {
        toast.error("Sync Failed", {
          description: result.message,
        });
      }
    }
  };

  const handleSyncLibrary = async () => {
    await syncLibrary();
    if (result) {
      if (result.success) {
        toast.success("Library Synced", {
          description: `Synced ${result.uploaded?.length || 0} items`,
        });
      } else {
        toast.error("Sync Failed", {
          description: result.message,
        });
      }
    }
  };

  const handleSyncAll = async () => {
    await syncAll();
    if (result) {
      if (result.success) {
        const totalSynced =
          (result.updated?.length || 0) + (result.uploaded?.length || 0);
        toast.success("All Data Synced", {
          description: `Synced ${totalSynced} items`,
        });
      } else {
        toast.error("Sync Failed", {
          description: result.message,
        });
      }
    }
  };

  if (statusLoading) {
    return (
      <View className="flex-1 justify-center items-center bg-background">
        <ActivityIndicator size="large" color="#8B5CF6" />
      </View>
    );
  }

  return (
    <ScrollView className="flex-1 bg-background" contentContainerClassName="p-4 pb-32" showsVerticalScrollIndicator={false}>
      <Text className="text-[28px] font-extrabold tracking-tight text-foreground">
        MyAnimeList Sync
      </Text>
      <Text className="text-[13px] text-muted-foreground mt-0.5 mb-4">
        Conecta y sincroniza tu progreso
      </Text>

      {/* Connection Status */}
      <View className="bg-card p-4 rounded-[20px] mb-3 border border-border/60">
        <Text className="text-[15px] font-bold text-foreground mb-2.5">
          Connection Status
        </Text>
        {authenticated && config?.mal?.username ? (
          <View>
            <View className="bg-green-500/15 px-3 py-2.5 rounded-xl mb-2 flex-row items-center gap-2">
              <View className="w-2 h-2 rounded-full bg-green-500" />
              <Text className="text-green-600 dark:text-green-400 font-semibold text-[14px]">
                Connected as {config.mal.username}
              </Text>
            </View>
            {config.lastSyncAt && (
              <Text className="text-xs text-muted-foreground">
                Last sync:{" "}
                {new Date(config.lastSyncAt).toLocaleString()}
              </Text>
            )}
          </View>
        ) : (
          <View className="bg-amber-500/15 px-3 py-2.5 rounded-xl flex-row items-center gap-2">
            <View className="w-2 h-2 rounded-full bg-amber-500" />
            <Text className="text-amber-600 dark:text-amber-400 font-semibold text-[14px]">
              Not connected
            </Text>
          </View>
        )}
      </View>

      {/* Backend Status */}
      {backendReady === false && (
        <View className="bg-destructive/10 p-4 rounded-[20px] mb-3 border border-destructive/20">
          <Text className="text-destructive font-bold text-[14px] mb-1">
            Backend Not Configured
          </Text>
          <Text className="text-[13px] leading-5 text-muted-foreground">
            The Kujira backend needs to be configured with MAL credentials.
            Contact the app administrator.
          </Text>
        </View>
      )}

      {/* Connection Actions */}
      {!authenticated ? (
        <View className="bg-card p-5 rounded-[20px] mb-3 border border-border/60">
          <Text className="text-[15px] font-bold text-foreground mb-1.5">
            Connect Account
          </Text>
          <Text className="text-[13px] leading-5 text-muted-foreground mb-4">
            Connect your MyAnimeList account to sync your watch history and library.
            No API credentials needed - Kujira handles everything!
          </Text>
          <Button
            onPress={handleConnectMAL}
            disabled={authenticating || backendReady === false}
            className="h-12 rounded-2xl"
          >
            {authenticating ? (
              <ActivityIndicator color="white" />
            ) : (
              <Text>Connect with MyAnimeList</Text>
            )}
          </Button>
        </View>
      ) : (
        <>
          {/* Manual Sync Section */}
          <View className="bg-card p-5 rounded-[20px] mb-3 border border-border/60">
            <Text className="text-[15px] font-bold text-foreground mb-1">
              Manual Sync
            </Text>
            <Text className="text-[13px] text-muted-foreground mb-4">
              Sync your local data to MyAnimeList
            </Text>

            <View className="gap-y-2.5">
              <Button
                onPress={handleSyncHistory}
                disabled={syncing}
                variant="outline"
                className="h-12 rounded-2xl"
              >
                {syncing ? (
                  <ActivityIndicator />
                ) : (
                  <Text>Sync History</Text>
                )}
              </Button>

              <Button
                onPress={handleSyncLibrary}
                disabled={syncing}
                variant="outline"
                className="h-12 rounded-2xl"
              >
                {syncing ? (
                  <ActivityIndicator />
                ) : (
                  <Text>Sync Library</Text>
                )}
              </Button>

              <Button onPress={handleSyncAll} disabled={syncing} className="h-12 rounded-2xl">
                {syncing ? (
                  <ActivityIndicator color="white" />
                ) : (
                  <Text>Sync All Data</Text>
                )}
              </Button>
            </View>

            {syncing && (
              <Text className="text-[13px] text-muted-foreground mt-3 text-center">
                Syncing... This may take a while
              </Text>
            )}
          </View>

          {/* Disconnect Section */}
          <View className="bg-card p-5 rounded-[20px] mb-3 border border-border/60">
            <Text className="text-[15px] font-bold text-foreground mb-3">
              Disconnect
            </Text>
            <Button
              onPress={handleDisconnect}
              variant="destructive"
              className="h-12 rounded-2xl"
            >
              <Text>Disconnect MyAnimeList</Text>
            </Button>
          </View>
        </>
      )}

      {/* Torrents: guardado del video al terminar la descarga. */}
      <View className="bg-card p-5 rounded-[20px] mb-3 border border-border/60">
        <Text className="text-[15px] font-bold text-foreground mb-1">
          Descargas de torrents
        </Text>
        <Text className="text-[13px] leading-5 text-muted-foreground mb-3">
          Guarda una copia del video cuando la descarga llegue al 100%, antes
          de que se borre la caché.
        </Text>

        <View className="flex-row items-center justify-between">
          <View className="flex-1 pr-3">
            <Text className="text-[14px] font-semibold text-foreground">
              Guardar video al terminar
            </Text>
            <Text className="text-[12px] leading-4 text-muted-foreground mt-0.5">
              Se copia el archivo completo, sin volver a descargarlo.
            </Text>
          </View>
          <Switch
            value={torrentSettings.saveEnabled}
            onValueChange={(value) =>
              updateTorrentSettings({ saveEnabled: value })
            }
            trackColor={{ false: "#3f3f46", true: "#8B5CF6" }}
            thumbColor="#ffffff"
          />
        </View>

        {torrentSettings.saveEnabled && (
          <View className="mt-4 gap-y-2">
            <Text className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">
              Ubicación
            </Text>
            {TORRENT_SAVE_LOCATIONS.map((option) => {
              const selected =
                torrentSettings.saveLocation === option.value;
              return (
                <Pressable
                  key={option.value}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  accessibilityLabel={`${option.label}. ${option.description}`}
                  onPress={() =>
                    updateTorrentSettings({ saveLocation: option.value })
                  }
                  className={`flex-row items-center gap-3 rounded-xl border px-3 py-2.5 ${
                    selected
                      ? "border-primary bg-primary/10"
                      : "border-border/60 bg-secondary/30"
                  }`}
                >
                  <View
                    className={`w-4 h-4 rounded-full border-2 items-center justify-center ${
                      selected ? "border-primary" : "border-muted-foreground/50"
                    }`}
                  >
                    {selected && (
                      <View className="w-2 h-2 rounded-full bg-primary" />
                    )}
                  </View>
                  <View className="flex-1">
                    <Text className="text-[13px] font-semibold text-foreground">
                      {option.label}
                    </Text>
                    <Text className="text-[11px] text-muted-foreground">
                      {option.description}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
            <Text className="text-[11px] leading-4 text-muted-foreground mt-1">
              En Android 7 a 9 se pedirá permiso de almacenamiento la primera
              vez. En Android 10 o superior no hace falta.
            </Text>
          </View>
        )}
      </View>

      {/* Updates Section: el estado vive en UpdaterProvider (global). */}
      <UpdateCard />

      {/* Info Section */}
      <View className="bg-secondary/60 p-4 rounded-[20px] mb-4 border border-border/40">
        <Text className="text-[13px] leading-5 text-muted-foreground">
          Auto-sync is enabled by default. Your watch history and library
          changes will be automatically synced to MyAnimeList when you watch
          episodes or update your library.
        </Text>
      </View>
    </ScrollView>
  );
}
