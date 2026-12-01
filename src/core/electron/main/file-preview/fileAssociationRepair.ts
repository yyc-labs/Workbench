import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import os from 'node:os'
import { writeFile, unlink } from 'node:fs/promises'

const execFileAsync = promisify(execFile)

/**
 * 早期安装包把这些后缀注册成了本应用的默认 Viewer，抢掉了系统原本的双击行为
 * （cmd/bat/ps1 直接运行、html 用浏览器、图片/PDF 用系统查看器等）。安装器的
 * fileAssociations 已收窄，这里为已安装过的机器做一次性修复：只要
 * HKCU\Software\Classes\<.ext> 的默认值指向本应用的 ProgID（open command 里
 * 含 Workbench.exe），就删掉该默认值，让系统关联回落到各自的原生行为。
 * 只删 (默认) 值，不动 OpenWithProgids——应用仍保留在“打开方式”候选里。
 */
export const NON_DEFAULT_ASSOCIATION_EXTENSIONS = ['js', 'jsx', 'mjs', 'cjs', 'py', 'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd', 'csv', 'tsv', 'html', 'htm', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'tiff', 'tif', 'avif', 'pdf', 'mp4', 'webm', 'mov', 'mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a']

async function queryDefaultValue(key: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('reg.exe', ['query', key, '/ve'])
    for (const line of stdout.split(/\r?\n/)) {
      const match = line.match(/REG_SZ\s+(.+)$/)
      if (match) return match[1].trim()
    }
    return null
  } catch {
    return null
  }
}

async function repairExtensionAssociation(extension: string): Promise<void> {
  const classKey = `HKCU\\Software\\Classes\\.${extension}`
  const progId = await queryDefaultValue(classKey)
  if (!progId) return
  const openCommand = await queryDefaultValue(`HKCU\\Software\\Classes\\${progId}\\shell\\open\\command`)
  if (!openCommand || !/workbench\.exe/i.test(openCommand)) return
  await execFileAsync('reg.exe', ['delete', classKey, '/ve', '/f']).catch(() => undefined)
}

export function repairHijackedFileAssociations(): void {
  if (process.platform !== 'win32') return
  void (async () => {
    for (const extension of NON_DEFAULT_ASSOCIATION_EXTENSIONS) {
      await repairExtensionAssociation(extension).catch(() => undefined)
    }
  })()
}

function regString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * 把本应用注册为上述后缀「打开方式」的候选程序（不修改 (默认) 值，双击行为不变）。
 * NSIS 的 fileAssociations 做不到“只进候选、不抢默认”，因此走运行时 reg import：
 * 每个后缀写 Workbench.<ext> ProgID（open command 指向当前 exe）并追加到
 * HKCU\Software\Classes\<.ext>\OpenWithProgids。用户经“打开方式”选中后，
 * exe 以 "%1" 收到文件路径，argv 路由进文件预览（白名单仍含这些类型）。
 */
export function registerPreviewOpenWithCandidates(exePath: string): void {
  if (process.platform !== 'win32') return
  void (async () => {
    const lines = ['Windows Registry Editor Version 5.00', '']
    for (const extension of NON_DEFAULT_ASSOCIATION_EXTENSIONS) {
      const progId = `Workbench.${extension}`
      lines.push(`[HKEY_CURRENT_USER\\Software\\Classes\\${progId}]`, `@=${regString('Workbench 文件预览')}`, '')
      lines.push(`[HKEY_CURRENT_USER\\Software\\Classes\\${progId}\\DefaultIcon]`, `@=${regString(`"${exePath}",0`)}`, '')
      lines.push(`[HKEY_CURRENT_USER\\Software\\Classes\\${progId}\\shell\\open\\command]`, `@=${regString(`"${exePath}" "%1"`)}`, '')
      lines.push(`[HKEY_CURRENT_USER\\Software\\Classes\\.${extension}\\OpenWithProgids]`, `"${progId}"=hex:`, '')
    }
    const file = path.join(os.tmpdir(), 'workbench-open-with.reg')
    try {
      const buffer = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`${lines.join('\r\n')}\r\n`, 'utf16le')])
      await writeFile(file, buffer)
      await execFileAsync('reg.exe', ['import', file])
    } catch {
      // 候选注册失败不影响任何主功能，静默即可。
    } finally {
      void unlink(file).catch(() => undefined)
    }
  })()
}
