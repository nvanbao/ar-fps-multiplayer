import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: true,
    port: 5173
  },
  build: {
    target: 'es2020',
    outDir: 'dist',
    chunkSizeWarningLimit: 1800,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/@tensorflow/tfjs')) return 'vendor-tfjs';
          if (id.includes('node_modules/@tensorflow-models/coco-ssd')) return 'vendor-coco-ssd';
          if (id.includes('node_modules/firebase')) return 'vendor-firebase';
          if (id.includes('node_modules/qrcode')) return 'vendor-qrcode';
        }
      }
    }
  }
});
