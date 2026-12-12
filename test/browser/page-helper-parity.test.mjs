import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

/**
 * 页内函数的约束检查：Playwright 会把函数源码序列化进页面执行，函数体里**不能**引用模块级
 * 辅助函数（到了页面就是 ReferenceError）。于是「字段容器 / 字段 label」这套解析只能在每个
 * 页内函数里各抄一份，而抄多份就会漂移——M1（上传框摘要撞上传框文案）和 M2（下拉选项丢自身
 * 文案）都是两份 fieldHolder 口径不一致憋出来的。
 *
 * 约定（见 snapshot-script.ts 文件头）：共用写法用 `// #region page-helper:<tag>` 包起来，
 * 每份逐字相同；新增页内函数要复用同一段解析时，必须抄同一份 region 并登记到 PAGE_FUNCTIONS。
 * 这里按 region 逐块比对源码，所以「只改了其中一处」会直接失败，而不是等到线上摘要出偏差。
 * 这不是源码拼接（页内函数仍然各自完整、可序列化），只是把「必须一样」变成可检查的清单。
 */

const SCRIPT_PATH = fileURLToPath(new URL('../../src/core/electron/main/browser-agent/snapshot-script.ts', import.meta.url))
const SOURCE = readFileSync(SCRIPT_PATH, 'utf8').replace(/\r\n/g, '\n')

/** 复用这套解析的页内函数清单。新增一个页内函数解析字段 label 时就加到这里。 */
const PAGE_FUNCTIONS = ['collectBrowserSnapshotIndex', 'describeBrowserRef', 'collectFormState', 'describeActionTarget']

function extractRegions(tag) {
  const pattern = new RegExp(`// #region page-helper:${tag}\\n([\\s\\S]*?)// #endregion page-helper:${tag}`, 'g')
  return Array.from(SOURCE.matchAll(pattern), (match) => match[1].trim())
}

function functionSource(name) {
  const start = SOURCE.indexOf(`export function ${name}(`)
  assert.ok(start >= 0, `${name} 应该仍是导出的页内函数`)
  const next = SOURCE.indexOf('\nexport function ', start + 1)
  return SOURCE.slice(start, next < 0 ? undefined : next)
}

test('字段容器解析只有一套写法：各页内函数的 region 逐字相同', () => {
  const bodies = extractRegions('fieldHolder')
  assert.equal(bodies.length, PAGE_FUNCTIONS.length, `fieldHolder region 应有 ${PAGE_FUNCTIONS.length} 份（每个页内函数一份），实际 ${bodies.length} 份`)
  for (const body of bodies.slice(1)) assert.equal(body, bodies[0], 'fieldHolder 的几份抄写已经不一致：改一处必须改全部')
  assert.match(bodies[0], /data-form-field-id/)
})

test('字段 label 解析（labels[0] → 字段容器 label）同样只有一套写法', () => {
  const bodies = extractRegions('fieldLabelText')
  assert.equal(bodies.length, PAGE_FUNCTIONS.length, `fieldLabelText region 应有 ${PAGE_FUNCTIONS.length} 份，实际 ${bodies.length} 份`)
  for (const body of bodies.slice(1)) assert.equal(body, bodies[0], 'fieldLabelText 的几份抄写已经不一致：改一处必须改全部')
  assert.match(bodies[0], /labels/)
})

test('每个页内函数都复用 region，没有自己再手写一份', () => {
  for (const name of PAGE_FUNCTIONS) {
    const source = functionSource(name)
    assert.match(source, /#region page-helper:fieldHolder/, `${name} 应该复用 fieldHolder region`)
    assert.match(source, /#region page-helper:fieldLabelText/, `${name} 应该复用 fieldLabelText region`)
    // region 里各有一份，函数内再多一份就是新的漂移源头。
    assert.equal((source.match(/hop < 4 && up/g) ?? []).length, 1, `${name} 里出现了第二份字段容器上溯逻辑`)
    assert.equal((source.match(/'label, \[class\*="label"\], legend'/g) ?? []).length, 1, `${name} 里出现了第二份 label 查询`)
    assert.match(source, /fieldLabelText\(/, `${name} 应该真的用上共用的 fieldLabelText`)
  }
})

test('整个文件里没有第五份手抄的字段容器 / label 解析', () => {
  const holders = SOURCE.match(/hop < 4 && up/g) ?? []
  const labelReads = SOURCE.match(/labels\[0\]\.innerText/g) ?? []
  assert.equal(holders.length, PAGE_FUNCTIONS.length)
  assert.equal(labelReads.length, PAGE_FUNCTIONS.length)
})
