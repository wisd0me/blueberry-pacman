import type { CapacitorConfig } from '@capacitor/cli';

// Offline-first: the whole game is dist/, served from the WebView's own origin.
// The dark backgroundColor matches the page theme so startup never flashes white.
const config: CapacitorConfig = {
  appId: 'com.local.blueberrypacman',
  appName: 'Blueberry Pac-Man',
  webDir: 'dist',
  android: {
    backgroundColor: '#05030f',
  },
};

export default config;
