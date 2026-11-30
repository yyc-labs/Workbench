// 打包 yworkbench CLI（src/core/cli/index.ts → packages/yworkbench/dist/yworkbench.cjs）。
// 产物自包含（zod 打入 bundle）+ skills 资源随包，供 npm install -g 直接使用。
// 另外组装 out/yworkbench/：去掉 scripts 的同内容副本，供应用内置离线安装（npm 不会在
// 用户机器上尝试重建一个不存在的仓库）。
// 用法：node script/yworkbench-build.mjs（npm run build:cli）

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packageRoot = path.join(repoRoot, 'packages', 'yworkbench')
const appResourceRoot = path.join(repoRoot, 'out', 'yworkbench')
const pkg = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'))

await build({
  entryPoints: [path.join(repoRoot, 'src/core/cli/index.ts')],
  outfile: path.join(packageRoot, 'dist', 'yworkbench.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  banner: { js: '#!/usr/bin/env node' },
  define: {
    __CLI_VERSION__: JSON.stringify(pkg.version),
  },
  logLevel: 'info',
})

// skills 是 CLI 的运行时资源：每次构建整目录重拷，避免发布出陈旧副本。
rmSync(path.join(packageRoot, 'skills'), { recursive: true, force: true })
cpSync(path.join(repoRoot, 'skills'), path.join(packageRoot, 'skills'), { recursive: true })

// 应用内置离线安装源：设置页复制的 `npm install -g "<resources>/yworkbench"` 指向这份副本。
// 必须剥掉 scripts，否则 npm 会在安装时执行 prepack 去找仓库里的构建脚本。
const shippedPkg = { ...pkg }
delete shippedPkg.scripts
delete shippedPkg.publishConfig
rmSync(appResourceRoot, { recursive: true, force: true })
mkdirSync(appResourceRoot, { recursive: true })
writeFileSync(path.join(appResourceRoot, 'package.json'), `${JSON.stringify(shippedPkg, null, 2)}\n`)
cpSync(path.join(packageRoot, 'dist'), path.join(appResourceRoot, 'dist'), { recursive: true })
cpSync(path.join(packageRoot, 'skills'), path.join(appResourceRoot, 'skills'), { recursive: true })
cpSync(path.join(packageRoot, 'README.md'), path.join(appResourceRoot, 'README.md'))

console.log(`yworkbench distributable -> ${path.relative(repoRoot, appResourceRoot)}`)
