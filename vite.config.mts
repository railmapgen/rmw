import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
export default defineConfig({
    base: '/rmw/',
    plugins: [react()],
    build: { chunkSizeWarningLimit: 800 },
    test: { environment: 'jsdom', setupFiles: './src/setupTests.ts', globals: true, watch: false },
});
