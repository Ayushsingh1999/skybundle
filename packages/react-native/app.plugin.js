/**
 * Expo Config Plugin for @skybundle/react-native.
 * Injects SkyBundle metadata into iOS Info.plist and Android AndroidManifest.xml.
 */
module.exports = function withSkyBundle(config, props = {}) {
  let withInfoPlist;
  let withAndroidManifest;
  try {
    ({ withInfoPlist, withAndroidManifest } = require('@expo/config-plugins'));
  } catch {
    return config;
  }

  const {
    nativeFingerprint = '',
    publicKey = '',
    serverUrl = '',
  } = props;

  config = withInfoPlist(config, (mod) => {
    mod.modResults.SkyBundleNativeFingerprint = nativeFingerprint;
    mod.modResults.SkyBundlePublicKey = publicKey;
    mod.modResults.SkyBundleServerUrl = serverUrl;
    return mod;
  });

  config = withAndroidManifest(config, (mod) => {
    const app = mod.modResults.manifest.application?.[0];
    if (app) {
      app['meta-data'] = app['meta-data'] || [];
      const entries = {
        SkyBundleNativeFingerprint: nativeFingerprint,
        SkyBundlePublicKey: publicKey,
        SkyBundleServerUrl: serverUrl,
      };
      for (const [name, value] of Object.entries(entries)) {
        const existing = app['meta-data'].find(
          (item) => item.$?.['android:name'] === name,
        );
        if (existing) {
          existing.$['android:value'] = value;
        } else {
          app['meta-data'].push({
            $: { 'android:name': name, 'android:value': value },
          });
        }
      }
    }
    return mod;
  });

  return config;
};
