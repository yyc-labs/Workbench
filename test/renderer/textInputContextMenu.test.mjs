import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { applyTextEdit, describeTextInputTarget, hasPasteableContent, isTextEditingTarget, readTextSelection, resolvePasteIntent } = loadTsModule('src/core/renderer/lib/textInputContextMenu.ts')

function descriptor(overrides) {
  return {
    tagName: 'TEXTAREA',
    inputType: null,
    disabled: false,
    readOnly: false,
    insideExcludedSurface: false,
    optedOut: false,
    ...overrides,
  }
}

/** 只实现 describeTextInputTarget 用到的成员，避免单测引入 DOM 环境。 */
function fakeElement({ tagName = 'INPUT', type = null, disabled = false, readOnly = false, excluded = false, optedOut = false }) {
  return {
    tagName,
    disabled,
    readOnly,
    getAttribute: (name) => (name === 'type' ? type : null),
    closest: (selector) => (selector.includes('monaco') && excluded ? { selector } : null) ?? (selector.includes('data-text-context-menu') && optedOut ? { selector } : null),
  }
}

test('textarea 与文本框类 input 接管右键', () => {
  assert.equal(isTextEditingTarget(descriptor({})), true)
  assert.equal(isTextEditingTarget(descriptor({ tagName: 'INPUT', inputType: 'text' })), true)
  assert.equal(isTextEditingTarget(descriptor({ tagName: 'INPUT', inputType: null })), true)
  assert.equal(isTextEditingTarget(descriptor({ tagName: 'INPUT', inputType: 'SEARCH' })), true)
})

test('没有 caret 的 input 类型继续走原生粘贴', () => {
  assert.equal(isTextEditingTarget(descriptor({ tagName: 'INPUT', inputType: 'number' })), false)
  assert.equal(isTextEditingTarget(descriptor({ tagName: 'INPUT', inputType: 'date' })), false)
  assert.equal(isTextEditingTarget(descriptor({ tagName: 'INPUT', inputType: 'checkbox' })), false)
})

test('禁用、只读边界与代码编辑器/终端/显式退出不接管', () => {
  assert.equal(isTextEditingTarget(descriptor({ disabled: true })), false)
  assert.equal(isTextEditingTarget(descriptor({ readOnly: true })), true)
  assert.equal(isTextEditingTarget(descriptor({ insideExcludedSurface: true })), false)
  assert.equal(isTextEditingTarget(descriptor({ optedOut: true })), false)
})

test('describeTextInputTarget 只认 input/textarea 并读出类型与排除标记', () => {
  assert.equal(describeTextInputTarget(null), null)
  assert.equal(describeTextInputTarget({ tagName: 'DIV' }), null)

  const numberInput = fakeElement({ type: 'number' })
  assert.deepEqual(describeTextInputTarget(numberInput), {
    tagName: 'INPUT',
    inputType: 'number',
    disabled: false,
    readOnly: false,
    insideExcludedSurface: false,
    optedOut: false,
  })

  const monacoTextarea = fakeElement({ tagName: 'TEXTAREA', excluded: true })
  assert.equal(describeTextInputTarget(monacoTextarea).insideExcludedSurface, true)
  assert.equal(isTextEditingTarget(describeTextInputTarget(monacoTextarea)), false)
})

test('applyTextEdit 按选区替换并把光标放到插入内容之后', () => {
  assert.deepEqual(applyTextEdit({ value: 'hello world', start: 6, end: 11, text: 'agent' }), { value: 'hello agent', caret: 11 })
  assert.deepEqual(applyTextEdit({ value: 'hello', start: 5, end: 5, text: ' world' }), { value: 'hello world', caret: 11 })
  assert.deepEqual(applyTextEdit({ value: 'hello', start: 0, end: 5, text: '' }), { value: '', caret: 0 })
})

test('applyTextEdit 越界与非法输入都夹到正文范围', () => {
  assert.deepEqual(applyTextEdit({ value: 'abc', start: 99, end: 120, text: '!' }), { value: 'abc!', caret: 4 })
  assert.deepEqual(applyTextEdit({ value: 'abc', start: -5, end: -1, text: '!' }), { value: '!abc', caret: 1 })
  assert.deepEqual(applyTextEdit({ value: 'abc', start: Number.NaN, end: Number.NaN, text: '!' }), { value: 'abc!', caret: 4 })
  // 选区方向反了也按区间处理：替换 [1,3) 的 'bc'。
  assert.deepEqual(applyTextEdit({ value: 'abc', start: 3, end: 1, text: '-' }), { value: 'a-', caret: 2 })
})

test('readTextSelection 读出不支持 caret 的元素时退回末尾插入', () => {
  const element = {
    value: 'abc',
    get selectionStart() {
      return null
    },
    get selectionEnd() {
      return null
    },
  }
  assert.deepEqual(readTextSelection(element), { start: 3, end: 3, text: '' })

  const throwing = {
    value: 'abcd',
    get selectionStart() {
      throw new Error('unsupported')
    },
    get selectionEnd() {
      throw new Error('unsupported')
    },
  }
  assert.deepEqual(readTextSelection(throwing), { start: 4, end: 4, text: '' })
})

test('hasPasteableContent 区分文本、文件与仅图片', () => {
  const empty = { text: '', filePaths: [], imageBase64: null }
  assert.equal(hasPasteableContent(empty, true), false)
  assert.equal(hasPasteableContent({ ...empty, text: 'x' }, false), true)
  assert.equal(hasPasteableContent({ ...empty, filePaths: ['D:/a.txt'] }, false), true)
  assert.equal(hasPasteableContent({ ...empty, imageBase64: 'AAAA' }, false), false)
  assert.equal(hasPasteableContent({ ...empty, imageBase64: 'AAAA' }, true), true)
})

test('resolvePasteIntent 把文件路径排在文本之前', () => {
  const empty = { text: '', filePaths: [], imageBase64: null }
  // 资源管理器复制文件时剪贴板同时带文件名文本：必须按文件处理，否则附件丢失。
  assert.deepEqual(resolvePasteIntent({ text: 'a.txt', filePaths: ['D:/a.txt'], imageBase64: null }, true), { kind: 'filePaths', filePaths: ['D:/a.txt'] })
  assert.deepEqual(resolvePasteIntent({ text: 'hello', filePaths: [], imageBase64: null }, false), { kind: 'text', text: 'hello' })
  assert.deepEqual(resolvePasteIntent({ ...empty, imageBase64: 'AAAA' }, true), { kind: 'image', imageBase64: 'AAAA' })
  assert.deepEqual(resolvePasteIntent({ ...empty, imageBase64: 'AAAA' }, false), { kind: 'none' })
  assert.deepEqual(resolvePasteIntent(empty, true), { kind: 'none' })
})
