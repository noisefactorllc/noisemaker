import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { Preset } from '../../js/noisemaker/composer.js'
import { PRESETS, setPresetsPath } from '../../js/noisemaker/presets.js'
import { normalize, ridge } from '../../js/noisemaker/value.js'

test('presets.js buildPresets preserves non-object presets and array settings/generator so Preset rejects them instead of coercing to objects', async () => {
    const tmp = path.join(os.tmpdir(), `nm-presets-guard-${process.pid}-${Date.now()}.dsl`)
    fs.writeFileSync(tmp, `{
  "prim_preset": 123,
  "arr_preset": [1, 2],
  "arr_settings": { "settings": [1, 2] },
  "arr_gen": { "generator": [1, 2] }
}\n`)
    try {
        await setPresetsPath(tmp)
        const table = PRESETS()
        assert.throws(() => new Preset('prim_preset', table), /should be an object, not "number"/)
        assert.throws(() => new Preset('arr_preset', table), /should be an object, not "array"/)
        assert.throws(() => new Preset('arr_settings', table), /Key "settings" should be object, not array/)
        assert.throws(() => new Preset('arr_gen', table), /Key "generator" should be object, not array/)
    } finally {
        await setPresetsPath(null)
        fs.rmSync(tmp, { force: true })
    }
})

test('composer.js Preset handles Symbol frameIndex/frame options and Symbol/null-prototype ancestor errors safely', async () => {
    const p = new Preset('ok', { ok: { generator: () => ({ freq: 2 }) } })
    const out1 = await p.render(1, { width: 4, height: 4, frameIndex: Symbol('f') })
    assert.deepEqual(out1.shape, [4, 4, 3])
    const out2 = await p.render(1, { width: 4, height: 4, frame: Symbol('f') })
    assert.deepEqual(out2.shape, [4, 4, 3])

    assert.throws(
        () => new Preset('child', {
            parent: { settings: () => { throw Symbol('boom') } },
            child: { layers: ['parent'] },
        }),
        (err) => err instanceof Error && !(err instanceof TypeError) && /Symbol\(boom\)/.test(err.message),
    )
    assert.throws(
        () => new Preset('child', {
            parent: { settings: () => { throw Object.create(null) } },
            child: { layers: ['parent'] },
        }),
        (err) => err instanceof Error && !(err instanceof TypeError) && /In ancestor "parent"/.test(err.message),
    )
})

test('value.js normalize and ridge reject truncated tensor buffers with RangeError', () => {
    const tShort = { ctx: null, shape: [2, 2, 3], read: () => new Float32Array(3) }
    assert.throws(
        () => normalize(tShort),
        (err) => err instanceof RangeError && /data length/i.test(err.message),
    )
    assert.throws(
        () => ridge(tShort),
        (err) => err instanceof RangeError && /data length/i.test(err.message),
    )
})
