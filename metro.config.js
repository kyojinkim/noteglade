const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
// lib0's default React Native entry expects a separate WebCrypto shim.
// The reader only needs Expo's random values for the temporary Yjs client.
config.resolver.resolveRequest = (context, name, platform) => {
  if (name === 'lib0/webcrypto') {
    return { type: 'sourceFile', filePath: require.resolve('./src/platform/random.ts') };
  }
  return context.resolveRequest(context, name, platform);
};
module.exports = config;
