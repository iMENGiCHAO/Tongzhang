import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveListState } from './list-load-state'

test('A21 列表状态:接口报错时是 error,不能当成业务空态', () => {
  assert.equal(resolveListState({ loading: false, error: '500 Internal Server Error', count: 0 }), 'error')
})

test('A21 列表状态:加载中 / 真空 / 有数据', () => {
  assert.equal(resolveListState({ loading: true, error: null, count: 0 }), 'loading')
  assert.equal(resolveListState({ loading: false, error: null, count: 0 }), 'empty')
  assert.equal(resolveListState({ loading: false, error: null, count: 3 }), 'data')
  // 报错优先于条数(即使残留了旧数据也要提示错误)
  assert.equal(resolveListState({ loading: false, error: 'boom', count: 5 }), 'error')
})
