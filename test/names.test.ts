import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomName, validateName } from '../src/shared/names.ts'

test('validateName accepts DNS labels and lowercases them', () => {
  assert.deepEqual(validateName('myapp'), { ok: true, value: 'myapp' })
  assert.deepEqual(validateName(' MyApp-2 '), { ok: true, value: 'myapp-2' })
  assert.deepEqual(validateName('a'), { ok: true, value: 'a' })
  assert.equal(validateName('a'.repeat(63)).ok, true)
})

test('validateName rejects invalid labels', () => {
  for (const bad of ['', '-app', 'app-', 'my_app', 'my.app', 'a'.repeat(64), 'héllo', 'my app']) {
    assert.equal(validateName(bad).ok, false, bad)
  }
})

test('validateName rejects reserved names', () => {
  const result = validateName('admin')
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.error, /reserved/)
})

test('randomName produces valid names', () => {
  for (let i = 0; i < 50; i++) {
    const name = randomName()
    assert.match(name, /^[a-z]+-[a-z]+-\d{4}$/)
    assert.equal(validateName(name).ok, true)
  }
})
