import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { resolveFileIcon } = loadTsModule('src/core/renderer/lib/fileIcon.ts')

test('按扩展名解析文件类型图标与品牌色', () => {
  assert.equal(resolveFileIcon('src/app.ts').glyph, 'letter')
  assert.equal(resolveFileIcon('src/app.ts').label, 'TS')
  assert.equal(resolveFileIcon('src/app.ts').color, 'var(--file-ts)')
  assert.equal(resolveFileIcon('index.js').label, 'JS')
  assert.equal(resolveFileIcon('index.js').color, 'var(--file-js)')
  assert.equal(resolveFileIcon('theme.css').glyph, 'hash')
  assert.equal(resolveFileIcon('theme.css').color, 'var(--file-css)')
  assert.equal(resolveFileIcon('data.json').color, 'var(--file-json)')
  assert.equal(resolveFileIcon('data.csv').glyph, 'table')
  assert.equal(resolveFileIcon('photo.png').color, 'var(--file-img)')
  assert.equal(resolveFileIcon('deploy.sh').glyph, 'terminal')
  assert.equal(resolveFileIcon('icon.svg').glyph, 'bezier')
})

test('YAML / XML / JSON 图形互相区分', () => {
  assert.equal(resolveFileIcon('data.json').glyph, 'braces')
  assert.equal(resolveFileIcon('ci.yml').glyph, 'letter')
  assert.equal(resolveFileIcon('ci.yml').label, 'Y')
  assert.equal(resolveFileIcon('ci.yml').color, 'var(--file-yaml)')
  assert.equal(resolveFileIcon('feed.xml').glyph, 'chevrons')
  assert.equal(resolveFileIcon('feed.xml').color, 'var(--file-xml)')
})

test('多段扩展名取最后一段，Windows 路径可解析', () => {
  assert.equal(resolveFileIcon('vite.config.ts').label, 'TS')
  assert.equal(resolveFileIcon('app.min.css').glyph, 'hash')
  assert.equal(resolveFileIcon('D:\\project\\src\\main.py').label, 'PY')
})

test('特殊文件名优先于扩展名规则', () => {
  assert.equal(resolveFileIcon('Dockerfile').glyph, 'container')
  assert.equal(resolveFileIcon('Dockerfile').color, 'var(--file-docker)')
  assert.equal(resolveFileIcon('.gitignore').glyph, 'branch')
  assert.equal(resolveFileIcon('package.json').glyph, 'braces')
  assert.equal(resolveFileIcon('pnpm-lock.yaml').glyph, 'lock')
  assert.equal(resolveFileIcon('tsconfig.json').color, 'var(--file-ts)')
  assert.equal(resolveFileIcon('.env.production').glyph, 'key')
  assert.equal(resolveFileIcon('.env.production').color, 'var(--file-env)')
})

test('未知类型与无扩展名回退默认文档图标', () => {
  assert.equal(resolveFileIcon('mystery.xyz').glyph, 'lines')
  assert.equal(resolveFileIcon('mystery.xyz').color, 'var(--file-default)')
  assert.equal(resolveFileIcon('LICENSE').glyph, 'lines')
  assert.equal(resolveFileIcon('NOTICE').glyph, 'lines')
})
