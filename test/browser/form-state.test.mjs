import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { collectFormState } = loadTsModule('src/core/electron/main/browser-agent/snapshot-script.ts')

/**
 * 表单读模型的回归测试（`mode:"form"`）：用一套最小假 DOM 跑页内函数。
 *
 * 盯的是第七轮那条手类漏点：自定义下拉「已经选中了，但 `input.value` 永远不回写」。
 * 以前 `mode:"form"` 会把这类字段读成 `(empty)`，模型只能再写一次 evaluate 扒 DOM；
 * 现在从展示文本 / `data-value` 读出选中值，并标 `valueFrom: 'display'`。
 *
 * 必须同时守住反向：普通输入框（祖先容器里漂着占位/帮助文案）不能被误读成已填，
 * 否则「必填空字段」会被报成已填，提交时才被页面打回来。
 */

function matches(node, selector) {
  return selector
    .split(',')
    .map((part) => part.trim())
    .some((part) => {
      if (part.startsWith('.')) return (node.getAttribute('class') || '').split(/\s+/).includes(part.slice(1))
      const classContains = /^\[class\*="(.+)"\]$/.exec(part)
      if (classContains) return (node.getAttribute('class') || '').includes(classContains[1])
      const attrEquals = /^\[([\w-]+)="(.+)"\]$/.exec(part)
      if (attrEquals) return node.getAttribute(attrEquals[1]) === attrEquals[2]
      const attrOnly = /^\[([\w-]+)\]$/.exec(part)
      if (attrOnly) return node.hasAttribute(attrOnly[1])
      return node.tagName.toLowerCase() === part.toLowerCase()
    })
}

function descendants(node, out = []) {
  for (const child of node.children) {
    out.push(child)
    descendants(child, out)
  }
  return out
}

function createElement(tag, options = {}) {
  const { text = '', attrs = {}, width = 120, height = 24, value = '', children = [], readOnly = false } = options
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    innerText: text,
    textContent: text,
    value,
    readOnly,
    required: attrs.required === true,
    disabled: false,
    children: [],
    parentElement: null,
    attributes: new Map(Object.entries(attrs).map(([key, entry]) => [key, String(entry)])),
    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null
    },
    setAttribute(name, next) {
      this.attributes.set(name, String(next))
    },
    hasAttribute(name) {
      return this.attributes.has(name)
    },
    removeAttribute(name) {
      this.attributes.delete(name)
    },
    getBoundingClientRect() {
      return { width, height }
    },
    querySelector(selector) {
      return descendants(this).find((child) => matches(child, selector)) ?? null
    },
    querySelectorAll(selector) {
      return descendants(this).filter((child) => matches(child, selector))
    },
    closest() {
      return null
    },
  }
  for (const child of children) {
    child.parentElement = node
    node.children.push(child)
  }
  return node
}

function installDom(body) {
  globalThis.document = {
    body,
    documentElement: body,
    title: 'Fake Form',
    getElementsByTagName: () => descendants(body),
    querySelectorAll: (selector) => descendants(body).filter((node) => matches(node, selector)),
    getElementById: () => null,
  }
  globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1' })
}

function cleanupDom() {
  delete globalThis.document
  delete globalThis.getComputedStyle
}

test('form state reads a custom dropdown value from its display text', (t) => {
  t.after(cleanupDom)
  const selection = createElement('span', { text: '深圳', attrs: { class: 'ud__select__selection' } })
  // readonly + role=combobox：选中值只在 selector 的 data-value 与展示文本上，input.value 永远为空。
  const cityInput = createElement('input', { attrs: { type: 'search', role: 'combobox', 'aria-haspopup': 'listbox' }, readOnly: true })
  const citySearch = createElement('span', { attrs: { class: 'ud__select__search' }, children: [cityInput] })
  const citySelector = createElement('div', { attrs: { class: 'ud__select__selector', 'data-value': '深圳' }, text: '深圳', children: [selection, citySearch] })
  const cityField = createElement('section', { attrs: { 'data-form-field-id': 'city' }, children: [createElement('div', { text: '意向城市*', attrs: { class: 'field-label' } }), citySelector] })

  // 普通文本框：祖先容器里有帮助文案，但控件自身是空的 —— 不能被读成已填。
  const schoolInput = createElement('input', { attrs: { type: 'text' } })
  const schoolHelper = createElement('div', { text: '请填写全称', children: [schoolInput] })
  const schoolField = createElement('section', { attrs: { 'data-form-field-id': 'school' }, children: [createElement('div', { text: '学校名称*', attrs: { class: 'field-label' } }), schoolHelper] })

  // 已展开但还没选的下拉：展示文本是占位文案「请选择」，同样算空。
  const remarkInput = createElement('input', { attrs: { type: 'search', role: 'combobox' }, readOnly: true })
  const remarkWrapper = createElement('div', { text: '请选择', children: [remarkInput] })
  const remarkField = createElement('section', { attrs: { 'data-form-field-id': 'remark' }, children: [createElement('div', { text: '备注', attrs: { class: 'field-label' } }), remarkWrapper] })

  // 只有展示文本、没有 data-value 的形态（fixture /form 的 `学历类型`）：走文本分支，
  // 而且不能把同一字段里隐藏菜单的选项文案读成选中值。
  const eduInput = createElement('input', { attrs: { type: 'search', role: 'combobox' }, readOnly: true })
  const eduBox = createElement('div', { attrs: { class: 'select-box' }, text: '自考', children: [createElement('div', { children: [eduInput] })] })
  const eduMenu = createElement('div', { text: '统招全日制 自考' })
  const eduField = createElement('section', { attrs: { 'data-form-field-id': 'education_type' }, children: [createElement('div', { text: '学历类型*', attrs: { class: 'field-label' } }), eduBox, eduMenu] })

  installDom(createElement('body', { children: [cityField, schoolField, remarkField, eduField] }))
  const state = collectFormState()

  const city = state.fields.find((field) => field.label === '意向城市*')
  assert.ok(city)
  assert.equal(city.value, '深圳')
  assert.equal(city.valueFrom, 'display')
  assert.equal(city.empty, false)
  assert.equal(city.required, true)
  // 只读输入框在表单读模型里按 select 报（它是自定义下拉的壳）。
  assert.equal(city.kind, 'select')

  const school = state.fields.find((field) => field.label === '学校名称*')
  assert.ok(school)
  assert.equal(school.value, undefined, '普通文本框不能从祖先容器的帮助文案里读出「值」')
  assert.equal(school.valueFrom, undefined)
  assert.equal(school.empty, true)
  assert.equal(school.required, true)

  const remark = state.fields.find((field) => field.label === '备注')
  assert.ok(remark)
  assert.equal(remark.value, undefined, '「请选择」是占位文案，不是选中值')
  assert.equal(remark.empty, true)

  const education = state.fields.find((field) => field.label === '学历类型*')
  assert.ok(education)
  assert.equal(education.value, '自考', '没有 data-value 时靠「只包着这一个控件」的容器展示文本')
  assert.equal(education.valueFrom, 'display')
  assert.equal(education.empty, false)

  // 必填但为空只剩学校名称：下拉已选的值要算进去，否则模型会白填一次。
  assert.equal(state.emptyRequired, 1)
})
