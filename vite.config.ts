import { defineConfig } from 'vite';

// Relative base: the dist/ folder must open from any URL — file:// inside the
// Capacitor Android WebView, a subpath on any static host, or a preview.
export default defineConfig({
  base: './',
});
