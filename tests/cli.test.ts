import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseBookmarks, previewBookmarks } from '../src/import.ts'
import { initialBank } from '../src/domain.ts'

test('SDR++ import supports legacy lists, frequency manager files and exported groups', () => {
  const bookmarks = {
    local: { frequency: 93900000, mode: 1 },
    maritime: { frequency: 161975000, mode: 0 },
    ssb: { frequency: 14230000, mode: 4 }
  }
  const exported = parseBookmarks({ bookmarks })
  assert.deepEqual(
    exported.map((x) => x.mode),
    ['WFM', 'NFM', 'USB']
  )
  assert.deepEqual(parseBookmarks({ lists: { test: bookmarks } }), exported)
  assert.deepEqual(parseBookmarks({ lists: { test: { bookmarks } } }), exported)
  assert.throws(() => parseBookmarks({}), /Missing/)
})

test('a merge preserves local memories and previews skipped, duplicate and unsupported entries', () => {
  const before = structuredClone(initialBank)
  const data = {
    bookmarks: {
      kexp: { frequency: 100100000, mode: 1 },
      duplicate: { frequency: 94900000, mode: 1 },
      unsupported: { frequency: 144000000, mode: 3 },
      malformed: { frequency: -1, mode: 0 },
      cw: { frequency: 7030000, mode: 5 },
      repeat: { frequency: 7030000, mode: 5 }
    }
  }
  const preview = previewBookmarks(data, initialBank)
  assert.deepEqual(preview.add, [{ name: 'cw', hz: 7030000, mode: 'CW' }])
  assert.deepEqual(
    preview.skipped.map((x) => x.reason),
    [
      'duplicate name',
      'duplicate frequency and mode',
      'unsupported mode',
      'invalid frequency',
      'duplicate frequency and mode'
    ]
  )
  assert.deepEqual(previewBookmarks(data, [...before, ...preview.add]).add, [])
  assert.deepEqual(initialBank, before)
})
