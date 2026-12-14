import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    // packages/* 在 mobile 工程目录之外，它们 import 的 react 会解析到仓库根 node_modules，
    // 和 mobile 自己的一份形成两个实例，生产包里 useContext 的 dispatcher 为 null。
    dedupe: ['react', 'react-dom'],
    alias: {
      'workbench-remote-protocol': resolve(__dirname, '../packages/remote-protocol/src/index.ts'),
      'workbench-agent-ui': resolve(__dirname, '../packages/agent-ui/src/index.ts'),
      'workbench-agent-runtime': resolve(__dirname, '../src/core/shared/agentRuntime/index.ts'),
      'workbench-file-preview': resolve(__dirname, '../packages/file-preview/src/index.ts'),
    },
  },
  server: {
    port: 24690,
    strictPort: true,
    // 统一会话契约来自 src/core/shared（mobile 工程目录之外），开发态需要放行读取。
    fs: { allow: [resolve(__dirname, '..')] },
  },
  build: {
    outDir: 'dist',
    target: 'es2019',
  },
})
