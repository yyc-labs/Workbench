import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      'workbench-remote-protocol': resolve(__dirname, '../packages/remote-protocol/src/index.ts'),
    },
  },
  server: {
    port: 24690,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    target: 'es2019',
  },
})
