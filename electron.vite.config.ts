import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import { resolve } from 'path'
import type { ESBuildOptions } from 'vite'

const DEV_SERVER_PORT = 24681
const PREVIEW_SERVER_PORT = 24682

// 打包时摘掉调试日志与 debugger；dev 下保留（electron-vite dev 走 serve 命令，三个进程都不套用）。
// 只去 log/info/debug，warn/error 保留，避免生产问题失去唯一的排查线索。
const PRODUCTION_ESBUILD: ESBuildOptions = {
  pure: ['console.log', 'console.info', 'console.debug'],
  drop: ['debugger'],
}

export default defineConfig(({ command }) => ({
  main: {
    esbuild: command === 'build' ? PRODUCTION_ESBUILD : undefined,
    build: {
      outDir: 'out/main',
      rollupOptions: {
        external: ['node-pty', 'koffi', 'ws', 'selfsigned'],
        input: {
          index: resolve(__dirname, 'src/core/electron/main/index.ts'),
          localAgentWorker: resolve(__dirname, 'src/core/electron/main/local-agent/worker/entry.ts'),
          browserRunWorker: resolve(__dirname, 'src/core/electron/main/browser-agent/browser-run/worker-entry.ts'),
        },
      },
    },
  },
  preload: {
    esbuild: command === 'build' ? PRODUCTION_ESBUILD : undefined,
    build: {
      outDir: 'out/preload',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/core/electron/preload/index.ts'),
          // 访客预加载必须单文件：sandbox 预加载不能 require 被拆出来的共享 chunk。
          guestRelay: resolve(__dirname, 'src/core/electron/preload/guest-relay.ts'),
        },
      },
    },
  },
  renderer: {
    // renderer was moved from src/renderer to src/core/renderer
    root: resolve(__dirname, 'src/core/renderer'),
    plugins: [react(), tailwindcss()],
    esbuild: command === 'build' ? PRODUCTION_ESBUILD : undefined,
    server: {
      port: DEV_SERVER_PORT,
      strictPort: true,
    },
    preview: {
      port: PREVIEW_SERVER_PORT,
      strictPort: true,
    },
    build: {
      outDir: 'out/renderer',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/core/renderer/index.html'),
          pdfViewer: resolve(__dirname, 'src/core/renderer/pdf-viewer.html'),
        },
      },
    },
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src/core/renderer'),
      },
    },
  },
}))
