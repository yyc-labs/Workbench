import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { describeInteractionDelta } = loadTsModule('src/core/electron/main/browser-agent/interaction-delta.ts')
const { cleanErrorMessage } = loadTsModule('src/core/electron/main/browser-agent/error-text.ts')
const { createSnapshotStore } = loadTsModule('src/core/electron/main/browser-agent/snapshot-store.ts')
const { buildSnapshotResult, formatSnapshotText } = loadTsModule('src/core/electron/main/browser-agent/snapshot-serialize.ts')
const { normalizeBrowserStepsInput, countStepNodes } = loadTsModule('src/core/electron/main/browser-agent/browser-steps/schema.ts')
const { describeClickRetry, isRetryableControl } = loadTsModule('src/core/electron/main/browser-agent/click-effect.ts')
const { PageActivityState } = loadTsModule('src/core/electron/main/browser-agent/wait/page-activity.ts')

const SIGNATURE = { optionCount: 0, optionSample: [], expanded: [], dialogCount: 0, focus: '', domNodes: 100 }

test('interaction delta explains what a click changed', () => {
  assert.equal(describeInteractionDelta(null, SIGNATURE), '')

  const opened = describeInteractionDelta(SIGNATURE, {
    ...SIGNATURE,
    optionCount: 2,
    optionSample: ['深圳', '广州'],
    expanded: ['意向城市:true'],
  })
  assert.match(opened, /\+2 option\(s\): 深圳 \/ 广州/)
  assert.match(opened, /意向城市: ∅ → true/)

  const dialog = describeInteractionDelta(SIGNATURE, { ...SIGNATURE, dialogCount: 1 })
  assert.match(dialog, /\+1 dialog\(s\)/)

  // 没有语义变化时也要给一句，避免把「什么也没发生」和「没采到签名」混在一起。
  assert.equal(describeInteractionDelta(SIGNATURE, { ...SIGNATURE }), 'no visible change')
  assert.match(describeInteractionDelta(SIGNATURE, { ...SIGNATURE, domNodes: 130 }), /dom \+30 node\(s\)/)
})

test('interaction delta reports collapsed popups and focus moves', () => {
  const before = { ...SIGNATURE, optionCount: 6, expanded: ['城市:true'], focus: '' }
  const after = { ...SIGNATURE, optionCount: 0, expanded: ['城市:false'], focus: '搜索' }
  const text = describeInteractionDelta(before, after)
  // 收起用自然语言描述，不再写 `-6 option(s)`：负数指标读起来像统计字段，不是「关掉了什么」。
  assert.match(text, /options closed: 6/)
  assert.match(text, /城市: true → false/)
  assert.match(text, /focus: 搜索/)
})

test('clean error text drops terminal escapes', () => {
  const raw = '\u001b[2mwaiting for getByText("a").first()\u001b[22m\n\n\n  - element is not visible  \n'
  const cleaned = cleanErrorMessage(raw)
  assert.equal(cleaned.includes('\u001b'), false)
  assert.match(cleaned, /^waiting for getByText/)
  assert.match(cleaned, /element is not visible$/)
})

test('snapshot text shows unindexed controls and field ids', () => {
  const store = createSnapshotStore()
  const record = store.create({
    tabId: 't1',
    documentEpoch: 0,
    payload: {
      url: 'https://jobs.example.com/apply',
      title: 'Apply',
      totalNodes: 40,
      scannedNodes: 40,
      indexedNodes: 2,
      captureTruncated: false,
      unindexedInteractive: 3,
      nodes: [
        { role: 'textbox', name: '学院', depth: 0, ref: 'e1', fieldId: '7480588161706838290', visible: true, enabled: true },
        { role: 'option', name: '统招全日制', depth: 1, ref: 'e2', visible: true, enabled: true },
      ],
    },
  })
  const result = buildSnapshotResult(record, { nodes: record.nodes, documentStale: false })
  const text = formatSnapshotText(result)
  assert.equal(result.unindexedInteractive, 3)
  assert.match(text, /3 visible control\(s\) not indexed/)
  assert.match(text, /field="7480588161706838290"/)
})

test('interaction delta marks unreported option samples with an ellipsis', () => {
  // 只取前几个样本时必须带省略号：5 个选项列 3 个，不能让人误以为只开了三个。
  const opened = describeInteractionDelta(SIGNATURE, { ...SIGNATURE, optionCount: 5, optionSample: ['a', 'b', 'c'] })
  assert.match(opened, /\+5 option\(s\): a \/ b \/ c …/)
  const exact = describeInteractionDelta(SIGNATURE, { ...SIGNATURE, optionCount: 2, optionSample: ['a', 'b'] })
  assert.equal(exact.includes('…'), false)
})

const NETWORK = ['document', 'xhr', 'fetch']

test('network quiet ignores requests that never get a response', () => {
  let now = 0
  const state = new PageActivityState({ now: () => now, streamGraceMs: 1_500, noResponseGraceMs: 15_000 })
  const keepAlive = state.beginRequest({ url: 'https://example.com/collect', method: 'POST', resourceType: 'xhr', at: 0 })
  const normal = state.beginRequest({ url: 'https://example.com/api', method: 'GET', resourceType: 'xhr', at: 0 })
  now = 1_000
  // 刚开始都算在途：短窗口内不能把慢请求当成噪音排除。
  assert.equal(state.snapshot(NETWORK).networkPending, 2)
  assert.equal(state.snapshot(NETWORK).excludedPersistentCount, 0)

  now = 20_000
  // 等了 20s 还没拿到响应 ⇒ 埋点/长轮询，排除掉；否则 networkQuiet 永远不会满足。
  const settled = state.snapshot(NETWORK)
  assert.equal(settled.networkPending, 0)
  assert.equal(settled.excludedPersistentCount, 2)

  // 新发起的请求仍然照算：排除只针对「等了很久还没回」的旧请求。
  state.beginRequest({ url: 'https://example.com/new', method: 'GET', resourceType: 'xhr', at: now })
  assert.equal(state.snapshot(NETWORK).networkPending, 1)

  state.finishRequest(normal, { at: now })
  state.finishRequest(keepAlive, { at: now })
  assert.equal(state.snapshot(NETWORK).excludedPersistentCount, 0)
  assert.ok(keepAlive > 0)
})

test('snapshot text names the controls the index missed', () => {
  const store = createSnapshotStore()
  const record = store.create({
    tabId: 't2',
    documentEpoch: 0,
    payload: {
      url: 'https://jobs.example.com/apply',
      title: 'Apply',
      totalNodes: 20,
      scannedNodes: 20,
      indexedNodes: 1,
      captureTruncated: false,
      unindexedInteractive: 2,
      unindexedInteractiveSamples: ['button "选择文件" .atsx-btn', 'link "帮助" .nav-link'],
      nodes: [{ role: 'textbox', name: '学院*', depth: 0, ref: 'e1', fieldId: '7480588161706838290', visible: true, enabled: true }],
    },
  })
  const result = buildSnapshotResult(record, { nodes: record.nodes, documentStale: false })
  const text = formatSnapshotText(result)
  assert.match(text, /2 visible control\(s\) not indexed: button "选择文件" \.atsx-btn \/ link "帮助" \.nav-link/)
  assert.equal(result.unindexedInteractiveSamples.length, 2)
})

test('snapshot text reports which build produced it', () => {
  // 用户跑的是已安装包，版本号长期不变；header 带上 git short sha 才能直接分辨新旧包。
  const store = createSnapshotStore()
  const record = store.create({
    tabId: 't3',
    documentEpoch: 0,
    payload: {
      url: 'https://jobs.example.com/apply',
      title: 'Apply',
      totalNodes: 3,
      scannedNodes: 3,
      indexedNodes: 1,
      captureTruncated: false,
      nodes: [{ role: 'button', name: '添加', depth: 0, ref: 'e1', visible: true, enabled: true }],
    },
  })
  const withoutBuild = formatSnapshotText(buildSnapshotResult(record, { nodes: record.nodes, documentStale: false }))
  assert.equal(withoutBuild.includes('build'), false)

  const result = buildSnapshotResult(record, { nodes: record.nodes, documentStale: false, build: '1.0.1+5f17507' })
  assert.equal(result.build, '1.0.1+5f17507')
  assert.match(formatSnapshotText(result), /indexed · 3 elements · build 1\.0\.1\+5f17507/)
})
test('steps accept scroll-to-element and align', () => {
  const normalized = normalizeBrowserStepsInput({
    steps: [
      { action: 'scroll', target: { selector: '.footer' }, align: 'end' },
      { action: 'scroll', direction: 'top' },
    ],
  })
  assert.ok(normalized)
  assert.equal(normalized.steps[0].align, 'end')
  assert.equal(normalized.steps[0].target?.selector, '.footer')
  assert.equal(normalized.steps[1].align, undefined)

  const bad = normalizeBrowserStepsInput({ steps: [{ action: 'scroll', align: 'left' }] })
  assert.equal(bad.steps[0].align, undefined)
})

test('steps accept fillFields with several targets', () => {
  const normalized = normalizeBrowserStepsInput({
    steps: [
      {
        action: 'fillFields',
        fields: [
          { target: { label: '学校名称*' }, value: '示例大学' },
          { target: { ref: 'e12' }, value: 'a@b.c' },
          // 没有 target 的条目直接跳过：不能猜它指哪一个控件。
          { value: 'orphan' },
        ],
      },
    ],
  })
  assert.ok(normalized)
  assert.equal(normalized.steps[0].fields?.length, 2)
  assert.equal(normalized.steps[0].fields?.[0].target.label, '学校名称*')
  assert.equal(normalized.steps[0].fields?.[1].target.ref, 'e12')
  // 每个字段算一次动作：整步只算一个会把 maxSteps 预算算虚。
  assert.equal(countStepNodes(normalized.steps), 2)

  // 空 fields 不保留：executor 会报 INVALID_ARGS，而不是静默地什么都不填。
  const empty = normalizeBrowserStepsInput({ steps: [{ action: 'fillFields', fields: [{ value: 'x' }] }] })
  assert.equal(empty.steps[0].fields, undefined)
  assert.equal(countStepNodes(empty.steps), 1)
})

test('click retry note only appears when the fallback ran', () => {
  // 没兜底：摘要里不应多出任何一句（避免每步 click 都缀噪声）。
  assert.equal(describeClickRetry({ effect: '+2 option(s): 深圳 / 广州', rescuedBy: '', retried: false }), '')
  assert.equal(describeClickRetry({ effect: '+2 option(s): 深圳 / 广州', rescuedBy: 'retry', retried: true }), '(retried after no visible change)')
  assert.equal(describeClickRetry({ effect: '+2 option(s): 深圳 / 广州', rescuedBy: 'ancestor', retried: true }), '(retried on the ancestor container)')
  // 兜底也无效时要明说：这比沉默地报一句 clicked 有用得多。
  assert.match(describeClickRetry({ effect: 'no visible change', rescuedBy: '', retried: true }), /still no visible change after retry/)
})

test('click fallback only applies to controls that are safe to click twice', () => {
  const shape = (tag, type, role, popup = false) => ({ tag, type, role, popup })
  // 文本框 / 下拉 / 多行文本：重点一下最多重新聚焦，不会改状态。
  assert.equal(isRetryableControl(shape('input', 'text', '')), true)
  assert.equal(isRetryableControl(shape('input', 'search', 'combobox')), true)
  assert.equal(isRetryableControl(shape('textarea', '', '')), true)
  assert.equal(isRetryableControl(shape('select', '', 'combobox')), true)
  assert.equal(isRetryableControl(shape('div', '', 'combobox')), true)
  // 点一次就变状态 / 弹系统对话框：重点就是事故。
  assert.equal(isRetryableControl(shape('input', 'checkbox', '')), false)
  assert.equal(isRetryableControl(shape('input', 'radio', '')), false)
  assert.equal(isRetryableControl(shape('input', 'file', '')), false)
  assert.equal(isRetryableControl(shape('input', 'submit', '')), false)
  // 普通按钮 / 链接 / 卡片容器：重点可能重复提交，不兜底。
  assert.equal(isRetryableControl(shape('button', '', 'button')), false)
  assert.equal(isRetryableControl(shape('a', '', 'link')), false)
  assert.equal(isRetryableControl(shape('div', '', '')), false)
})
