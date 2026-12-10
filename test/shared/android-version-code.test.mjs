import test from 'node:test'
import assert from 'node:assert/strict'

import { computeAndroidVersionCode } from '../../script/release/dist-android.mjs'

test('maps manual version and build number to versionCode', () => {
  assert.equal(computeAndroidVersionCode({ major: 1, minor: 0 }, 98), 10_000_098)
  assert.equal(computeAndroidVersionCode({ major: 2, minor: 3 }, 0), 20_300_000)
})

test('keeps versionCode increasing across build, minor and major bumps', () => {
  const buildBump = computeAndroidVersionCode({ major: 1, minor: 0 }, 99)
  const minorBump = computeAndroidVersionCode({ major: 1, minor: 1 }, 0)
  const majorBump = computeAndroidVersionCode({ major: 2, minor: 0 }, 0)

  assert.ok(buildBump < minorBump)
  assert.ok(minorBump < majorBump)
  assert.ok(computeAndroidVersionCode({ major: 1, minor: 99 }, 99_999) < majorBump)
})

test('rejects out-of-range segments', () => {
  assert.throws(() => computeAndroidVersionCode({ major: 1, minor: 100 }, 0))
  assert.throws(() => computeAndroidVersionCode({ major: 1, minor: 0 }, 100_000))
  assert.throws(() => computeAndroidVersionCode({ major: 211, minor: 0 }, 0))
})
