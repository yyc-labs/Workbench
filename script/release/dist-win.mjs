import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { runNpm } from './command.mjs'
import { computeNextVersion, ensureNonNegativeInteger } from './versioning.mjs'

export {
  computeNextVersion as computeNextWinVersion,
  normalizeVersionConfig as normalizeWinVersionConfig,
} from './versioning.mjs'

const require = createRequire(import.meta.url)

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const PROJECT_DIR = resolve(SCRIPT_DIR, '../..')
const PACKAGE_JSON_PATH = resolve(PROJECT_DIR, 'package.json')
const VERSION_CONFIG_PATH = resolve(PROJECT_DIR, 'build/win-version.json')

async function readJsonFile(filePath) {
  const content = await readFile(filePath, 'utf8')
  return JSON.parse(content)
}

async function writeJsonFile(filePath, value) {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

async function readFallbackVersionState() {
  const packageJson = await readJsonFile(PACKAGE_JSON_PATH)
  const version = typeof packageJson.version === 'string' ? packageJson.version.trim() : ''
  const [major = '1', minor = '0', buildNumber = '0'] = version.split('.')

  return {
    major: ensureNonNegativeInteger(major, 'package.json version major'),
    minor: ensureNonNegativeInteger(minor, 'package.json version minor'),
    build: ensureNonNegativeInteger(buildNumber, 'package.json version build'),
  }
}

async function loadWinVersionConfig() {
  const fallbackState = await readFallbackVersionState()

  if (!existsSync(VERSION_CONFIG_PATH)) {
    return {
      fallbackState,
      rawConfig: {
        manualVersion: {
          major: fallbackState.major,
          minor: fallbackState.minor,
        },
        state: {
          lastManualVersion: {
            major: fallbackState.major,
            minor: fallbackState.minor,
          },
          build: fallbackState.build,
        },
      },
    }
  }

  return {
    fallbackState,
    rawConfig: await readJsonFile(VERSION_CONFIG_PATH),
  }
}

function loadElectronBuilder() {
  return require('electron-builder')
}

async function runDistWin() {
  const { build, Platform, Arch } = loadElectronBuilder()
  const { rawConfig, fallbackState } = await loadWinVersionConfig()
  const { version, resetReason, nextConfig } = computeNextVersion(rawConfig, fallbackState)

  console.log(`[dist:win] resolved version ${version}`)
  if (resetReason === 'major') {
    console.log('[dist:win] major changed, minor and build reset to 0')
  } else if (resetReason === 'minor') {
    console.log('[dist:win] minor changed, build reset to 0')
  } else {
    console.log('[dist:win] build number auto-incremented')
  }

  await runNpm(['run', 'build'], { cwd: PROJECT_DIR })

  await build({
    projectDir: PROJECT_DIR,
    targets: new Map([[Platform.WINDOWS, new Map([[Arch.x64, ['nsis']]])]]),
    config: {
      extends: 'electron-builder.yml',
      buildVersion: version,
      extraMetadata: {
        version,
      },
    },
  })

  await writeJsonFile(VERSION_CONFIG_PATH, nextConfig)
  console.log(`[dist:win] version state saved to build/win-version.json (${version})`)
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectRun) {
  runDistWin().catch((error) => {
    console.error(`[dist:win] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
