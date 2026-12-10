export function ensureNonNegativeInteger(value, label) {
  if (typeof value === 'number') {
    if (Number.isSafeInteger(value) && value >= 0) return value
    throw new Error(`${label} must be a non-negative integer`)
  }

  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10)
  }

  throw new Error(`${label} must be a non-negative integer`)
}

function cloneManualVersion(version) {
  return {
    major: version.major,
    minor: version.minor,
  }
}

function normalizeManualVersion(value, label) {
  if (!value || typeof value !== 'object') {
    throw new Error(`${label} must be an object`)
  }

  return {
    major: ensureNonNegativeInteger(value.major, `${label}.major`),
    minor: ensureNonNegativeInteger(value.minor, `${label}.minor`),
  }
}

function formatVersion(manualVersion, buildNumber) {
  return `${manualVersion.major}.${manualVersion.minor}.${buildNumber}`
}

export function normalizeVersionConfig(rawConfig, fallbackState = { major: 1, minor: 0, build: 0 }) {
  const config = rawConfig && typeof rawConfig === 'object' ? rawConfig : {}
  const manualVersion = config.manualVersion ? normalizeManualVersion(config.manualVersion, 'manualVersion') : { major: fallbackState.major, minor: fallbackState.minor }

  const state = config.state && typeof config.state === 'object' ? config.state : {}
  const lastManualVersion = state.lastManualVersion ? normalizeManualVersion(state.lastManualVersion, 'state.lastManualVersion') : cloneManualVersion(manualVersion)

  const buildNumber = Object.prototype.hasOwnProperty.call(state, 'build') ? ensureNonNegativeInteger(state.build, 'state.build') : ensureNonNegativeInteger(fallbackState.build, 'fallbackState.build')

  return {
    manualVersion,
    state: {
      lastManualVersion,
      build: buildNumber,
    },
  }
}

export function computeNextVersion(rawConfig, fallbackState = { major: 1, minor: 0, build: 0 }) {
  const config = normalizeVersionConfig(rawConfig, fallbackState)
  const previousManualVersion = config.state.lastManualVersion
  const requestedManualVersion = cloneManualVersion(config.manualVersion)

  let nextManualVersion = cloneManualVersion(requestedManualVersion)
  let nextBuildNumber = 0
  let resetReason = 'build'

  if (requestedManualVersion.major !== previousManualVersion.major) {
    nextManualVersion.minor = 0
    nextBuildNumber = 0
    resetReason = 'major'
  } else if (requestedManualVersion.minor !== previousManualVersion.minor) {
    nextBuildNumber = 0
    resetReason = 'minor'
  } else {
    nextBuildNumber = config.state.build + 1
  }

  return {
    version: formatVersion(nextManualVersion, nextBuildNumber),
    resetReason,
    nextConfig: {
      manualVersion: nextManualVersion,
      state: {
        lastManualVersion: cloneManualVersion(nextManualVersion),
        build: nextBuildNumber,
      },
    },
  }
}
