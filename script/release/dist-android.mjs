import { existsSync } from 'node:fs'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { runCommand, runNpm } from './command.mjs'
import { computeNextVersion, ensureNonNegativeInteger } from './versioning.mjs'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const PROJECT_DIR = resolve(SCRIPT_DIR, '../..')
const MOBILE_DIR = resolve(PROJECT_DIR, 'mobile')
const ANDROID_DIR = resolve(MOBILE_DIR, 'android')
const PACKAGE_JSON_PATH = resolve(PROJECT_DIR, 'package.json')
const WIN_VERSION_CONFIG_PATH = resolve(PROJECT_DIR, 'build/win-version.json')
const ANDROID_VERSION_CONFIG_PATH = resolve(PROJECT_DIR, 'build/android-version.json')
const VERSION_PROPERTIES_PATH = resolve(ANDROID_DIR, 'app/version.properties')
const DEBUG_APK_DIR = resolve(ANDROID_DIR, 'app/build/outputs/apk/debug')
const APP_ACTIVITY = 'dev.workbench.remote/.MainActivity'

const MAX_VERSION_CODE = 2_100_000_000

export function computeAndroidVersionCode(manualVersion, buildNumber) {
  const major = ensureNonNegativeInteger(manualVersion.major, 'manualVersion.major')
  const minor = ensureNonNegativeInteger(manualVersion.minor, 'manualVersion.minor')
  const build = ensureNonNegativeInteger(buildNumber, 'build')

  if (major > 210 || minor > 99 || build > 99_999) {
    throw new Error('android version segments out of range (major <= 210, minor <= 99, build <= 99999)')
  }

  const versionCode = major * 10_000_000 + minor * 100_000 + build
  if (versionCode > MAX_VERSION_CODE) {
    throw new Error(`android versionCode ${versionCode} exceeds ${MAX_VERSION_CODE}`)
  }

  return versionCode
}

async function readJsonFile(filePath) {
  const content = await readFile(filePath, 'utf8')
  return JSON.parse(content)
}

async function writeJsonFile(filePath, value) {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

async function readSeedState() {
  if (existsSync(WIN_VERSION_CONFIG_PATH)) {
    const winConfig = await readJsonFile(WIN_VERSION_CONFIG_PATH)
    const lastManualVersion = winConfig?.state?.lastManualVersion
    const manualVersion = winConfig?.manualVersion

    return {
      major: ensureNonNegativeInteger(lastManualVersion?.major ?? manualVersion?.major ?? 1, 'win-version.json major'),
      minor: ensureNonNegativeInteger(lastManualVersion?.minor ?? manualVersion?.minor ?? 0, 'win-version.json minor'),
      build: ensureNonNegativeInteger(winConfig?.state?.build ?? 0, 'win-version.json build'),
    }
  }

  const packageJson = await readJsonFile(PACKAGE_JSON_PATH)
  const [major = '1', minor = '0', build = '0'] = String(packageJson.version ?? '').split('.')

  return {
    major: ensureNonNegativeInteger(major, 'package.json version major'),
    minor: ensureNonNegativeInteger(minor, 'package.json version minor'),
    build: ensureNonNegativeInteger(build, 'package.json version build'),
  }
}

function buildSeedConfig(seed) {
  return {
    manualVersion: {
      major: seed.major,
      minor: seed.minor,
    },
    state: {
      lastManualVersion: {
        major: seed.major,
        minor: seed.minor,
      },
      build: seed.build,
    },
  }
}

function formatVersionProperties(versionName, versionCode) {
  return `versionName=${versionName}\nversionCode=${versionCode}\n`
}

function runGradle(args) {
  if (process.platform === 'win32') {
    return runCommand('cmd.exe', ['/d', '/s', '/c', `gradlew.bat ${args.join(' ')}`], {
      cwd: ANDROID_DIR,
    })
  }

  return runCommand('./gradlew', args, { cwd: ANDROID_DIR })
}

async function findBuiltApk() {
  const entries = (await readdir(DEBUG_APK_DIR)).filter((name) => name.endsWith('.apk'))
  let newestPath = null
  let newestMtime = 0

  for (const name of entries) {
    const filePath = resolve(DEBUG_APK_DIR, name)
    const info = await stat(filePath)
    if (info.mtimeMs >= newestMtime) {
      newestMtime = info.mtimeMs
      newestPath = filePath
    }
  }

  if (!newestPath) {
    throw new Error(`no APK found in ${DEBUG_APK_DIR}`)
  }

  return newestPath
}

async function installToDevice(apkPath) {
  const devicesOutput = await runCommand('adb', ['devices'], { silent: true })
  const device = devicesOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /\sdevice$/.test(line))
    .map((line) => line.split(/\s+/)[0])[0]

  if (!device) {
    throw new Error('No connected Android device')
  }

  console.log(`[dist:android] installing to ${device}`)
  await runCommand('adb', ['-s', device, 'shell', 'input', 'keyevent', 'KEYCODE_WAKEUP'])
  await runCommand('adb', ['-s', device, 'install', '-r', apkPath])
  await runCommand('adb', ['-s', device, 'shell', 'am', 'start', '-n', APP_ACTIVITY])
}

async function runDistAndroid({ install = false } = {}) {
  const seed = await readSeedState()
  const rawConfig = existsSync(ANDROID_VERSION_CONFIG_PATH) ? await readJsonFile(ANDROID_VERSION_CONFIG_PATH) : buildSeedConfig(seed)
  const { version, resetReason, nextConfig } = computeNextVersion(rawConfig, seed)
  const versionCode = computeAndroidVersionCode(nextConfig.manualVersion, nextConfig.state.build)

  console.log(`[dist:android] resolved version ${version} (versionCode ${versionCode})`)
  if (resetReason === 'major') {
    console.log('[dist:android] major changed, minor and build reset to 0')
  } else if (resetReason === 'minor') {
    console.log('[dist:android] minor changed, build reset to 0')
  } else {
    console.log('[dist:android] build number auto-incremented')
  }

  await runNpm(['run', 'build'], { cwd: MOBILE_DIR })
  await runNpm(['run', 'cap:sync', '--', 'android'], { cwd: MOBILE_DIR })

  await writeFile(VERSION_PROPERTIES_PATH, formatVersionProperties(version, versionCode), 'utf8')
  await runGradle(['assembleDebug', '--no-daemon'])

  const apkPath = await findBuiltApk()
  console.log(`[dist:android] apk written to ${relative(PROJECT_DIR, apkPath)}`)

  await writeJsonFile(ANDROID_VERSION_CONFIG_PATH, nextConfig)
  console.log(`[dist:android] version state saved to build/android-version.json (${version})`)

  if (install) {
    await installToDevice(apkPath)
  }
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectRun) {
  runDistAndroid({ install: process.argv.includes('--install') }).catch((error) => {
    console.error(`[dist:android] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
