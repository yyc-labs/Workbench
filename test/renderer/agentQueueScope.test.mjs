import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { countQueuedSessionsByThread, countQueuedTurnsByThread, queuedSessionSignature, mergeAgentQueueRows } = loadTsModule('src/core/renderer/pages/agent/agentQueue.ts')

function item(runId, threadId, position = 0) {
  return {
    runId,
    threadId,
    ref: { agentId: 'native', connectionId: 'c1', projectId: 'p1', sessionId: threadId },
    position,
    title: `run-${runId}`,
    prompt: `run-${runId}`,
    attachments: [],
    files: [],
    contextNotes: [],
    modelId: 'm1',
    modelName: 'Model',
    model: 'm1',
    startedAt: position,
  }
}

function meta(projectId, sessionId, turn, protocol = 'native') {
  return { ref: { agentId: 'native', connectionId: 'c1', projectId, sessionId }, title: `t-${sessionId}`, capabilities: { protocol }, turn }
}

test('合并队列：本会话的直接列出，别的会话标记 otherThread 留给折叠行；threadId 为空时不折叠任何项', () => {
  const entries = [item('r1', 't1'), item('r2', 't2', 1), item('r3', 't1', 2)]
  const merge = (threadId) => mergeAgentQueueRows({ turns: [], turnRef: null, runs: entries, threadId, runningTurn: false })
  const rows = merge('t1')
  assert.deepEqual(
    rows.filter((row) => !row.otherThread).map((row) => row.id),
    ['r1', 'r3'],
  )
  assert.deepEqual(
    rows.filter((row) => row.otherThread).map((row) => row.id),
    ['r2'],
  )
  const empty = merge(null)
  assert.equal(empty.filter((row) => row.otherThread).length, 0)
  assert.deepEqual(
    empty.filter((row) => !row.otherThread).map((row) => row.id),
    ['r1', 'r2', 'r3'],
  )
})

test('排队条数按会话算：只统计 native 的 queued 轮次', () => {
  const sessions = [meta('p1', 't1', { status: 'queued', queuePosition: 1, operationId: 'r1' }), meta('p1', 't2', { status: 'running', startedAt: 1, operationId: 'r2', delivery: 'sent' }), meta('p2', 't9', { status: 'queued', queuePosition: 1, operationId: 'r9' })]
  const counts = countQueuedSessionsByThread(sessions)
  assert.equal(counts.get('p1:t1'), 1)
  assert.equal(counts.get('p1:t2'), undefined)
  assert.equal(counts.get('p2:t9'), 1)
})

test('统一队列条数按会话算：快照里只数非 sending 轮次，跨会话按 projectId:threadId 聚合', () => {
  const snapshot = (projectId, sessionId, states) => ({
    session: { ref: { agentId: 'native', connectionId: 'c1', projectId, sessionId } },
    queue: states.map((state, index) => ({ operationId: `op-${sessionId}-${index}`, state })),
  })
  const snapshots = {
    'k1': snapshot('p1', 't1', ['queued', 'sending', 'delivery-unknown']),
    'k2': snapshot('p1', 't2', ['sending']),
    'k3': snapshot('p2', 't9', ['queued', 'queued']),
  }
  const counts = countQueuedTurnsByThread(snapshots)
  // sending 是当前正在跑的那轮，不算排队。
  assert.equal(counts.get('p1:t1'), 2)
  assert.equal(counts.get('p1:t2'), undefined)
  assert.equal(counts.get('p2:t9'), 2)
})

test('排队失效信号：只含本项目 native 的 queued 轮次，随 run/位置变化', () => {
  const queuedA = meta('p1', 't1', { status: 'queued', queuePosition: 1, operationId: 'r1' })
  const queuedB = meta('p1', 't2', { status: 'queued', queuePosition: 2, operationId: 'r2' })
  const running = meta('p1', 't3', { status: 'running', startedAt: 1, operationId: 'r3', delivery: 'sent' })
  const otherProject = meta('p2', 't9', { status: 'queued', queuePosition: 1, operationId: 'r9' })
  const signature = queuedSessionSignature([queuedA, queuedB, running, otherProject], 'p1')
  assert.equal(signature, 't1:r1:1|t2:r2:2')
  // 同一会话换成新的排队 run，信号必须变化（否则项目级队列不会重拉）。
  const next = queuedSessionSignature([meta('p1', 't1', { status: 'queued', queuePosition: 2, operationId: 'r4' }), queuedB], 'p1')
  assert.notEqual(next, signature)
})
