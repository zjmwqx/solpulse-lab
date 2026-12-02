import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

const webRoot = fileURLToPath(new URL('.', import.meta.url))
const projectRoot = fileURLToPath(new URL('..', import.meta.url))

export default defineConfig(({ mode }) => ({
  root: webRoot,
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    fs: { allow: [webRoot, fileURLToPath(new URL('../shared/', import.meta.url)), fileURLToPath(new URL('../node_modules/', import.meta.url))] },
    proxy: {
      '/api': `http://localhost:${loadEnv(mode, projectRoot, 'PORT').PORT || '4101'}`,
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react-runtime'
          if (id.includes('/node_modules/recharts/')) return 'charts'
        },
      },
    },
  },
}))
