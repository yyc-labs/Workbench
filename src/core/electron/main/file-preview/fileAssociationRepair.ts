import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/**
 * ProgID 必须带应用命名空间。electron-builder 直接把 fileAssociations 的 name 当 ProgID
 * 写进注册表，早期版本用了「Text File」「Config File」「Markdown Document」这类通用名，
 * 任何同名 ProgID 都会互相覆盖 open command：后安装的赢，卸载任意一方又会带走另一方的关联。
 */
export const PREVIEW_PROGID_PREFIX = 'yyc.workbench.preview'

/** 与 electron-builder.yml 的 fileAssociations 保持一致：安装器合法注册的双击默认类型。 */
export const INSTALLER_DEFAULT_EXTENSIONS = ['md', 'markdown', 'mdx', 'mdc', 'yscene']

/**
 * 只登记为「打开方式」候选、绝不改写 (默认) 值的后缀。
 * 这些类型在系统里已有原生双击行为（cmd/bat/ps1 运行、html 用浏览器、图片/PDF 用查看器、
 * txt/json/css 等用编辑器或记事本），在安装器里注册默认会直接改掉用户既有习惯。
 * 早期版本正是把它们写成了默认关联，因此这份清单同时是历史修复清单（见 cleanup 脚本）。
 */
export const OPEN_WITH_ONLY_EXTENSIONS = [
  'js',
  'jsx',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'vue',
  'svelte',
  'lua',
  'proto',
  'graphql',
  'py',
  'sh',
  'bash',
  'zsh',
  'ps1',
  'bat',
  'cmd',
  'go',
  'rs',
  'java',
  'kt',
  'kts',
  'c',
  'h',
  'cpp',
  'cc',
  'cxx',
  'hpp',
  'cs',
  'rb',
  'php',
  'swift',
  'sql',
  'json',
  'jsonc',
  'xml',
  'yml',
  'yaml',
  'toml',
  'ini',
  'conf',
  'env',
  'css',
  'scss',
  'less',
  'txt',
  'log',
  'csv',
  'tsv',
  'html',
  'htm',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'ico',
  'bmp',
  'tiff',
  'tif',
  'avif',
  'pdf',
  'mp4',
  'webm',
  'mov',
  'mp3',
  'wav',
  'flac',
  'aac',
  'ogg',
  'm4a',
]

const MANIFEST_FILE = 'file-associations.v1.json'
const MAINTENANCE_SCRIPT_SEGMENTS = ['script', 'installer', 'cleanup-file-associations.ps1']

/**
 * 文件类型图标目录：由 electron-builder.yml 的 `extraResources: icon → icon` 落进
 * resources/icon/file-types。改这条 extraResources 或改目录名都会让 DefaultIcon 静默指空，
 * 届时 Windows 显示空白页图标 —— 生成侧见 script/release/build-file-type-icons.mjs。
 */
export const FILE_TYPE_ICON_SEGMENTS = ['icon', 'file-types']
const FILE_TYPE_ICON_MANIFEST = 'manifest.json'

/** icon/file-types/manifest.json：后缀 → 族图标文件名，由生成脚本维护，是两边的唯一契约。 */
export interface FileTypeIconManifest {
  defaultIcon: string
  extensions: Record<string, string>
}

export function readFileTypeIconManifest(manifestPath: string): FileTypeIconManifest | null {
  if (!existsSync(manifestPath)) return null
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf-8')) as Partial<FileTypeIconManifest>
    if (!parsed || typeof parsed !== 'object') return null
    const entries = Object.entries(parsed.extensions ?? {}).filter(([, file]) => typeof file === 'string' && file.endsWith('.ico'))
    return {
      defaultIcon: typeof parsed.defaultIcon === 'string' && parsed.defaultIcon.endsWith('.ico') ? parsed.defaultIcon : '',
      extensions: Object.fromEntries(entries),
    }
  } catch {
    return null
  }
}

/**
 * 后缀 → 图标绝对路径。文件不存在的一律不返回（宁可继续用 exe 图标，也不要写出指向空的
 * DefaultIcon，那在资源管理器里是一片空白页）。
 */
export function buildFileTypeIconPaths(options: { iconDir: string; manifest: FileTypeIconManifest | null; extensions: readonly string[] }): Record<string, string> {
  const manifest = options.manifest
  if (!manifest) return {}
  const cache = new Map<string, boolean>()
  const iconPaths: Record<string, string> = {}
  for (const extension of normalizeExtensions(options.extensions)) {
    const file = manifest.extensions[extension] ?? manifest.defaultIcon
    if (!file) continue
    const available = cache.get(file) ?? existsSync(path.join(options.iconDir, file))
    cache.set(file, available)
    if (available) iconPaths[extension] = path.join(options.iconDir, file)
  }
  return iconPaths
}

/** 已写入注册表的状态清单：避免每次启动重复写，并支持跨版本清理。 */
export interface FileAssociationManifest {
  exePath: string
  progIdPrefix: string
  extensions: string[]
  /** 已执行过历史修复的 app 版本；同一版本只跑一次。 */
  maintenanceVersion: string
  updatedAt: number
}

export interface FileAssociationStep {
  needsMaintenance: boolean
  needsRegister: boolean
  /** 上一版写过、这一版不再管理的后缀：需要把它们从 OpenWithProgids 里摘掉。 */
  staleExtensions: string[]
}

function normalizeExtensions(extensions: readonly string[]): string[] {
  return Array.from(new Set(extensions.map((extension) => extension.trim().toLowerCase()).filter(Boolean))).sort()
}

export function readFileAssociationManifest(manifestPath: string): FileAssociationManifest | null {
  if (!existsSync(manifestPath)) return null
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf-8')) as Partial<FileAssociationManifest>
    if (!parsed || typeof parsed !== 'object') return null
    if (typeof parsed.exePath !== 'string') return null
    const extensions = Array.isArray(parsed.extensions) ? parsed.extensions.filter((extension): extension is string => typeof extension === 'string') : []
    return {
      exePath: parsed.exePath,
      progIdPrefix: typeof parsed.progIdPrefix === 'string' ? parsed.progIdPrefix : '',
      extensions: normalizeExtensions(extensions),
      maintenanceVersion: typeof parsed.maintenanceVersion === 'string' ? parsed.maintenanceVersion : '',
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    }
  } catch {
    return null
  }
}

/** 纯函数：比对清单与目标状态，决定这次启动要不要修复 / 重注册。 */
export function planFileAssociationSteps(previous: FileAssociationManifest | null, next: { exePath: string; appVersion: string; extensions: readonly string[] }): FileAssociationStep {
  const target = normalizeExtensions(next.extensions)
  if (!previous) {
    return { needsMaintenance: true, needsRegister: true, staleExtensions: [] }
  }
  const staleExtensions = previous.extensions.filter((extension) => !target.includes(extension))
  const exeChanged = previous.exePath !== next.exePath
  const prefixChanged = previous.progIdPrefix !== PREVIEW_PROGID_PREFIX
  const extensionsChanged = staleExtensions.length > 0 || target.some((extension) => !previous.extensions.includes(extension))
  const versionChanged = previous.maintenanceVersion !== next.appVersion
  return {
    needsMaintenance: versionChanged,
    // 换版本必须重新注册：安装器是「先跑旧版卸载器再安装」（electron-builder 的
    // uninstallOldVersion），旧卸载器会把我们写在注册表里的 ProgID 与 OpenWithProgids
    // 全删掉。只看 exe 路径 / 后缀清单的话，升级后「打开方式」候选就永久丢了。
    needsRegister: versionChanged || exeChanged || prefixChanged || extensionsChanged,
    staleExtensions,
  }
}

function regString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * 生成「打开方式」候选的 .reg 内容：每个后缀写一个 yyc.workbench.preview.<ext> ProgID
 * （open command 指向当前 exe）并追加到 <ext>\OpenWithProgids。
 * 不写 .ext 的 (默认) 值，双击行为完全不变。
 *
 * iconPaths 决定 ProgID 的 DefaultIcon。不给（或该后缀没有图标文件）就回退 exe 自身的图标：
 * 这些后缀一旦被用户选成默认打开方式，ProgID 的图标就是文件在资源管理器里的图标，
 * 全指向 exe 会让 js / json / png 长成同一个 Y。
 */
export function buildOpenWithRegistryFile(exePath: string, extensions: readonly string[], iconPaths: Record<string, string> = {}): string {
  const lines = ['Windows Registry Editor Version 5.00', '']
  for (const extension of normalizeExtensions(extensions)) {
    const progId = `${PREVIEW_PROGID_PREFIX}.${extension}`
    // exe 与 ico 都取第 0 号图像；路径含空格，整条必须再加一层引号。
    const icon = iconPaths[extension] ?? exePath
    lines.push(`[HKEY_CURRENT_USER\\Software\\Classes\\${progId}]`, `@=${regString('Workbench 文件预览')}`, '')
    lines.push(`[HKEY_CURRENT_USER\\Software\\Classes\\${progId}\\DefaultIcon]`, `@=${regString(`"${icon}",0`)}`, '')
    lines.push(`[HKEY_CURRENT_USER\\Software\\Classes\\${progId}\\shell\\open\\command]`, `@=${regString(`"${exePath}" "%1"`)}`, '')
    lines.push(`[HKEY_CURRENT_USER\\Software\\Classes\\.${extension}\\OpenWithProgids]`, `"${progId}"=hex:`, '')
  }
  return lines.join('\r\n')
}

/** 删掉不再管理的后缀上残留的 OpenWithProgids 值（清单缩小、或改名换前缀时用）。 */
export function buildStaleOpenWithRegistryFile(extensions: readonly string[], progIdPrefixes: readonly string[]): string {
  const lines = ['Windows Registry Editor Version 5.00', '']
  // 前缀不带尾点：旧版本用过 'Workbench.'，统一去掉后再拼接，否则会得到 'Workbench..txt'。
  const prefixes = Array.from(new Set(progIdPrefixes.map((prefix) => prefix.replace(/\.+$/, '')).filter(Boolean)))
  for (const extension of normalizeExtensions(extensions)) {
    const section = `[HKEY_CURRENT_USER\\Software\\Classes\\.${extension}\\OpenWithProgids]`
    const deletions = prefixes.map((prefix) => `"${prefix}.${extension}"=-`)
    if (deletions.length === 0) continue
    lines.push(section, ...deletions, '')
  }
  return lines.join('\r\n')
}

async function importRegistryFile(content: string, fileName: string): Promise<void> {
  const file = path.join(os.tmpdir(), fileName)
  try {
    // reg.exe 只接受 UTF-16LE + BOM 的 .reg 文件。
    const buffer = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`${content}\r\n`, 'utf16le')])
    await writeFile(file, buffer)
    await execFileAsync('reg.exe', ['import', file])
  } finally {
    void unlink(file).catch(() => undefined)
  }
}

async function runMaintenanceScript(options: { resourcesPath: string; exeName: string; uninstall: boolean }): Promise<string | null> {
  const scriptPath = path.join(options.resourcesPath, ...MAINTENANCE_SCRIPT_SEGMENTS)
  if (!existsSync(scriptPath)) return null
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-ExeName', options.exeName]
  if (options.uninstall) args.push('-Uninstall')
  const { stdout } = await execFileAsync('powershell.exe', args, { timeout: 60000, windowsHide: true })
  return stdout.trim() || null
}

export interface EnsureFileAssociationsOptions {
  /** 当前运行的可执行文件路径（packaged 下即 app.getPath('exe')）。 */
  exePath: string
  appVersion: string
  /** app.getPath('userData')：清单文件的落地目录。 */
  userDataPath: string
  /** process.resourcesPath：维护脚本的查找根目录。 */
  resourcesPath: string
}

/**
 * 启动时的文件关联总入口（仅 packaged 调用，dev 不碰注册表）：
 * 1. 每个版本跑一次历史修复（把旧版本抢走的默认关联还原）；
 * 2. 只在 exe 路径 / 后缀清单变化时重写「打开方式」候选，不再每次启动都写；
 * 3. 把清单缩小后残留的 OpenWithProgids 值摘掉。
 */
export async function ensureFileAssociations(options: EnsureFileAssociationsOptions): Promise<void> {
  if (process.platform !== 'win32') return
  const manifestPath = path.join(options.userDataPath, MANIFEST_FILE)
  const previous = readFileAssociationManifest(manifestPath)
  const step = planFileAssociationSteps(previous, {
    exePath: options.exePath,
    appVersion: options.appVersion,
    extensions: OPEN_WITH_ONLY_EXTENSIONS,
  })

  let maintenanceDone = previous?.maintenanceVersion === options.appVersion

  if (step.needsMaintenance) {
    const exeName = path.basename(options.exePath)
    const summary = await runMaintenanceScript({
      resourcesPath: options.resourcesPath,
      exeName,
      uninstall: false,
    }).catch(() => null)
    if (summary) {
      console.info('[file-associations]', summary)
      maintenanceDone = true
    }
  }

  if (step.staleExtensions.length > 0) {
    // 上一版写的值用它的前缀，改名时要能摘掉旧前缀的残留。
    const legacyPrefixes = previous?.progIdPrefix ? [previous.progIdPrefix] : []
    const content = buildStaleOpenWithRegistryFile(step.staleExtensions, [...legacyPrefixes, PREVIEW_PROGID_PREFIX])
    await importRegistryFile(content, 'workbench-open-with-stale.reg').catch(() => undefined)
  }

  if (step.needsRegister) {
    const iconDir = path.join(options.resourcesPath, ...FILE_TYPE_ICON_SEGMENTS)
    const iconPaths = buildFileTypeIconPaths({
      iconDir,
      manifest: readFileTypeIconManifest(path.join(iconDir, FILE_TYPE_ICON_MANIFEST)),
      extensions: OPEN_WITH_ONLY_EXTENSIONS,
    })
    const content = buildOpenWithRegistryFile(options.exePath, OPEN_WITH_ONLY_EXTENSIONS, iconPaths)
    await importRegistryFile(content, 'workbench-open-with.reg')
  }

  if (!step.needsRegister && !step.needsMaintenance) return

  const nextManifest: FileAssociationManifest = {
    exePath: options.exePath,
    progIdPrefix: PREVIEW_PROGID_PREFIX,
    extensions: normalizeExtensions(OPEN_WITH_ONLY_EXTENSIONS),
    maintenanceVersion: maintenanceDone ? options.appVersion : (previous?.maintenanceVersion ?? ''),
    updatedAt: Date.now(),
  }
  try {
    await mkdir(path.dirname(manifestPath), { recursive: true })
    await writeFile(manifestPath, JSON.stringify(nextManifest, null, 2), 'utf-8')
  } catch {
    // 清单写失败只会导致下次启动重跑一次，不影响任何主功能。
  }
}
