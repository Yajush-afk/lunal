import { expect, test } from 'vitest'
import { replaceScope } from '../src/lib/searchReplace.ts'

const params = { query: 'cat', regex: false, matchCase: true, wholeWord: false, include: '*.ts', exclude: 'vendor' }
const ready = { isSuccess: true, isPlaceholderData: false, fetchStatus: 'idle' as const }
const files = [{ path: 'one.ts' }, { path: 'two.ts' }]

test('Replace All takes the search options and only the files shown for confirmation', () => {
  expect(replaceScope(params, params, ready, files)).toEqual({ ...params, paths: ['one.ts', 'two.ts'] })
  expect(replaceScope(params, params, ready, files.slice(1))).toEqual({ ...params, paths: ['two.ts'] })
  expect(replaceScope(params, params, ready, [])).toBeNull()
})

test('typing or changing a filter makes the old results unavailable for replacement', () => {
  expect(replaceScope(params, null, ready, files)).toBeNull()
  expect(replaceScope({ ...params, query: 'dog' }, params, ready, files)).toBeNull()
  expect(replaceScope({ ...params, include: '*.js' }, params, ready, files)).toBeNull()
})

test('placeholder, refreshing and failed search results cannot be confirmed', () => {
  expect(replaceScope(params, params, { ...ready, isPlaceholderData: true }, files)).toBeNull()
  expect(replaceScope(params, params, { ...ready, fetchStatus: 'fetching' }, files)).toBeNull()
  expect(replaceScope(params, params, { ...ready, fetchStatus: 'paused' }, files)).toBeNull()
  expect(replaceScope(params, params, { ...ready, isSuccess: false }, files)).toBeNull()
})
