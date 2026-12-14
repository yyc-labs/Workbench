import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { EventRingBuffer } = loadTsModule('src/core/electron/main/remote-gateway/protocol/buffer.ts')

test('replay buffer returns events after the cursor, reports misses and prunes by age', () => {
  const clock = { value: 1_000 }
  const buffer = new EventRingBuffer({ maxEntries: 3, maxAgeMs: 10_000, now: () => clock.value })
  for (let seq = 1; seq <= 5; seq += 1) buffer.push({ seq, ts: clock.value, event: `e${seq}`, data: {}, scope: null })

  // 前两条已被挤出：游标落在缺口之前必须转快照重同步。
  assert.equal(buffer.replayAfter(0), null)
  assert.deepEqual(
    buffer.replayAfter(2)?.map((entry) => entry.seq),
    [3, 4, 5],
  )
  assert.deepEqual(
    buffer.replayAfter(4)?.map((entry) => entry.seq),
    [5],
  )
  assert.deepEqual(buffer.replayAfter(5), [])

  clock.value += 10_001
  // 缓冲被时间窗清空后，非零游标无法续接，必须转快照。
  assert.equal(buffer.replayAfter(5), null)
  assert.equal(buffer.newestSeq(), 0)
})
