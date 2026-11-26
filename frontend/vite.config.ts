import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const backend = `http://${process.env.HOST ?? '127.0.0.1'}:${process.env.PORT ?? 3000}`

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': backend,
      '/socket.io': { target: backend, ws: true },
    },
  },
})
