import { defineConfig } from 'vite';

export default defineConfig(async () => ({
    clearScreen: false,
    server: { port: 5173, strictPort: true },
    build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
    // Test-only: browser tests drive real files and git through Node (tests/bridge.mjs).
    plugins: process.env.CODENOW_BRIDGE === '1' ? [(await import('./tests/bridge.mjs')).bridge()] : [],
    define: { 'import.meta.env.CODENOW_BRIDGE': JSON.stringify(process.env.CODENOW_BRIDGE === '1') },
}));
