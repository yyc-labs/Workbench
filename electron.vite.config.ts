import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import { execFileSync } from 'node:child_process'
import { resolve } from 'path'
import type { ESBuildOptions } from 'vite'

const DEV_SERVER_PORT = 24681
const PREVIEW_SERVER_PORT = 24682

/**
 * 构建时把构建信息注入主进程：工具结果里能直接看出「跑的是哪一版」。
 * - `__BUILD_COMMIT__`：git short sha，工作区脏时带 `-dirty`（不提交就重打包也能认出来）
 * - `__BUILD_AT__`：构建时间（本地时区，分钟级）；sha 重复时它是唯一能区分两次构建的信号
 * 拿不到 git（没有仓库 / 没有 git 命令）时只注入时间，调用方退化成 `版本 @时间`。
 */
const BUILD_COMMIT = (() => {
  const git = (args: string[]): string => execFileSync('git', args, { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  try {
    const sha = git(['rev-parse', '--short', 'HEAD'])
    if (!sha) return ''
    return git(['status', '--porcelain']) ? `${sha}-dirty` : sha
  } catch {
    return ''
  }
})()

const BUILD_AT = (() => {
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`
})()

// 打包时摘掉调试日志与 debugger；dev 下保留（electron-vite dev 走 serve 命令，三个进程都不套用）。
// 只去 log/info/debug，warn/error 保留，避免生产问题失去唯一的排查线索。
const PRODUCTION_ESBUILD: ESBuildOptions = {
  pure: ['console.log', 'console.info', 'console.debug'],
  drop: ['debugger'],
}

export default defineConfig(({ command }) => ({
  main: {
    define: { __BUILD_COMMIT__: JSON.stringify(BUILD_COMMIT), __BUILD_AT__: JSON.stringify(BUILD_AT) },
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
