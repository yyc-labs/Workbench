import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { BROWSER_SEARCH_ENGINES, DEFAULT_BROWSER_SEARCH_ENGINE, buildBrowserSearchUrl, isBrowserSearchQuery, normalizeBrowserSearchEngine, resolveBrowserAddressInput } = loadTsModule('src/core/renderer/lib/browserPanelSearch.ts')

test('isBrowserSearchQuery 识别搜索词与网址', () => {
  assert.equal(isBrowserSearchQuery('react hooks'), true)
  assert.equal(isBrowserSearchQuery('前端开发'), true)
  assert.equal(isBrowserSearchQuery('deepseek'), true)
  assert.equal(isBrowserSearchQuery('github/docs'), true)
  assert.equal(isBrowserSearchQuery('2.5'), true)
  assert.equal(isBrowserSearchQuery(''), false)

  assert.equal(isBrowserSearchQuery('https://www.zhipin.com/web/geek/jobs?ka=header-jobs'), false)
  assert.equal(isBrowserSearchQuery('www.zhipin.com'), false)
  assert.equal(isBrowserSearchQuery('zhipin.com/web/geek/jobs'), false)
  assert.equal(isBrowserSearchQuery('localhost:5173'), false)
  assert.equal(isBrowserSearchQuery('127.0.0.1:3000/app'), false)
  assert.equal(isBrowserSearchQuery('myapp:3000'), false)
  assert.equal(isBrowserSearchQuery('file:///C:/a.html'), false)
  assert.equal(isBrowserSearchQuery('C:\\Users\\me\\index.html'), false)
})

test('resolveBrowserAddressInput 对搜索词走所选引擎，其余保持 URL 归一化', () => {
  assert.equal(DEFAULT_BROWSER_SEARCH_ENGINE, 'baidu')
  assert.deepEqual(BROWSER_SEARCH_ENGINES, ['baidu', 'google'])
  assert.equal(normalizeBrowserSearchEngine('google'), 'google')
  assert.equal(normalizeBrowserSearchEngine('unknown'), 'baidu')

  assert.deepEqual(resolveBrowserAddressInput('  BOSS 直聘  ', 'baidu'), {
    url: `https://www.baidu.com/s?wd=${encodeURIComponent('BOSS 直聘')}`,
    isSearch: true,
    query: 'BOSS 直聘',
  })
  assert.deepEqual(resolveBrowserAddressInput('react hooks', 'google'), {
    url: 'https://www.google.com/search?q=react%20hooks',
    isSearch: true,
    query: 'react hooks',
  })
  assert.deepEqual(resolveBrowserAddressInput('www.zhipin.com/web/geek/jobs?ka=header-jobs', 'google'), {
    url: 'https://www.zhipin.com/web/geek/jobs?ka=header-jobs',
    isSearch: false,
    query: 'www.zhipin.com/web/geek/jobs?ka=header-jobs',
  })
  // 没有域名后缀时不补 .com，直接走搜索（用户可切换引擎）。
  assert.deepEqual(resolveBrowserAddressInput('deepseek', 'baidu'), {
    url: 'https://www.baidu.com/s?wd=deepseek',
    isSearch: true,
    query: 'deepseek',
  })
  assert.equal(resolveBrowserAddressInput('example.cn', 'baidu').url, 'https://example.cn')
  assert.equal(resolveBrowserAddressInput('example.com:8080', 'baidu').url, 'http://example.com:8080')
  assert.equal(resolveBrowserAddressInput('localhost:5173', 'baidu').url, 'http://localhost:5173')
  assert.equal(resolveBrowserAddressInput('C:\\Users\\me\\index.html', 'baidu', { allowFile: true }).url, 'file:///C:/Users/me/index.html')
  assert.equal(resolveBrowserAddressInput('javascript:alert(1)', 'baidu'), null)
  assert.equal(buildBrowserSearchUrl('a&b', 'baidu'), 'https://www.baidu.com/s?wd=a%26b')
})
