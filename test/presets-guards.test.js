import assert from 'node:assert/strict'
import { writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  enum_range,
  getPresetsPath,
  getPresetsSource,
  resolveSettingValue,
  setPresetsPath,
} from '../js/noisemaker/presets.js'

test('setPresetsPath(null) and setPresetsPath(undefined) restore default presets DSL source', async () => {
  const defaultSource = getPresetsSource()
  assert.ok(defaultSource.length > 0)
  const tmpFile = path.join(tmpdir(), `nm-presets-guard-${process.pid}-${Date.now()}.dsl`)
  writeFileSync(tmpFile, 'custom-test-preset: { settings: {} }\n', 'utf8')
  try {
    await setPresetsPath(tmpFile)
    assert.equal(getPresetsPath(), path.resolve(tmpFile))
    assert.equal(getPresetsSource(), 'custom-test-preset: { settings: {} }\n')

    await setPresetsPath(null)
    assert.equal(getPresetsPath(), null)
    assert.equal(getPresetsSource(), defaultSource)

    await setPresetsPath(tmpFile)
    await setPresetsPath(undefined)
    assert.equal(getPresetsPath(), null)
    assert.equal(getPresetsSource(), defaultSource)
  } finally {
    await setPresetsPath(null)
    try { unlinkSync(tmpFile) } catch { /* ignore cleanup */ }
  }
})

test('enum_range rejects unsafe integers and excessive spans without looping infinitely', () => {
  assert.deepEqual([...enum_range(1, 3)], [1, 2, 3])
  assert.throws(() => enum_range(2 ** 53, 2 ** 53 + 2), RangeError)
  assert.throws(() => enum_range(0.5, 2.5), RangeError)
  assert.throws(() => enum_range(0, 1000000), RangeError)
})

test('resolveSettingValue preserves sparse slots without invoking inherited settings', () => {
  let calls = 0
  const input = Object.setPrototypeOf(Array(2), [() => ++calls])
  input[1] = input
  const result = resolveSettingValue(input, {})
  assert.equal(calls, 0)
  assert.equal(Object.hasOwn(result, 0), false)
  assert.equal(result[1], result)
})

test('resolveSettingValue handles cyclic objects, arrays, and functions and preserves typed arrays', () => {
  const cycObj = { name: 'root' }
  cycObj.self = cycObj
  const resolvedObj = resolveSettingValue(cycObj, {})
  assert.equal(resolvedObj.name, 'root')
  assert.equal(resolvedObj.self, resolvedObj)

  const cycArr = [1]
  cycArr.push(cycArr)
  const resolvedArr = resolveSettingValue(cycArr, {})
  assert.equal(resolvedArr[0], 1)
  assert.equal(resolvedArr[1], resolvedArr)

  const selfFn = () => selfFn
  assert.equal(resolveSettingValue(selfFn, {}), selfFn)

  const f32 = new Float32Array([0.25, 0.5, 0.75])
  const resolvedTyped = resolveSettingValue({ vec: f32 }, {})
  assert.equal(resolvedTyped.vec, f32)
  assert.ok(resolvedTyped.vec instanceof Float32Array)
})
