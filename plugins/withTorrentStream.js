const { withAndroidManifest, withDangerousMod } = require("@expo/config-plugins");
const fs = require("fs");
const path = require("path");

const NETWORK_SECURITY_CONFIG = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <!-- El streaming de torrents sirve el video en 127.0.0.1 por HTTP.
       El resto del trafico sigue sin cleartext (targetSdk >= 28). -->
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">127.0.0.1</domain>
    <domain includeSubdomains="false">localhost</domain>
  </domain-config>
</network-security-config>
`;

/**
 * Permite HTTP sin TLS unicamente hacia el loopback, donde corre el servidor
 * del modulo torrent-stream. Sin esto ExoPlayer (reproductor interno) bloquea
 * http://127.0.0.1 en Android 9+.
 */
function withTorrentStream(config) {
  config = withAndroidManifest(config, (config) => {
    const application = config.modResults.manifest.application?.[0];
    if (application) {
      application.$ = application.$ ?? {};
      application.$["android:networkSecurityConfig"] =
        "@xml/network_security_config";
    }
    return config;
  });

  config = withDangerousMod(config, [
    "android",
    async (config) => {
      const xmlDir = path.join(
        config.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "res",
        "xml",
      );
      fs.mkdirSync(xmlDir, { recursive: true });
      fs.writeFileSync(
        path.join(xmlDir, "network_security_config.xml"),
        NETWORK_SECURITY_CONFIG,
      );
      return config;
    },
  ]);

  return config;
}

module.exports = withTorrentStream;
