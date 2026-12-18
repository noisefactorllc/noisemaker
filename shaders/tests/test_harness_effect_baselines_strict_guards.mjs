import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { EffectHarness } from './harness_effect.js'
import { correctiveBaselines } from './corrective_baselines.js'

const HARNESS_URL = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'test-harness.js')).href

test('test-harness.js guards direct entry and rejects unknown, invalid, or NUL-byte CLI flags', async () => {
    const probe = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `import(${JSON.stringify(HARNESS_URL)}).then((m) => process.stdout.write(typeof m.parseArgs))`],
        { encoding: 'utf8', timeout: 15000 },
    )
    assert.equal(probe.status, 0, `importing test-harness.js should not invoke main(): ${probe.stderr}`)
    assert.equal(probe.stdout.trim(), 'function')
    const mod = await import(HARNESS_URL)
    assert.throws(() => mod.parseArgs('bad'), TypeError)
    assert.throws(() => mod.parseArgs(['--unknown-flag']), /Unknown/i)
    assert.throws(() => mod.parseArgs(['--backend']), /requires a value|--backend/i)
    assert.throws(() => mod.parseArgs(['--backend', 'metal']), /webgl2|webgpu|backend/i)
    assert.throws(() => mod.parseArgs(['--effects']), /requires a value|--effects/i)
    assert.throws(() => mod.parseArgs(['--effects', 'synth/noise\0bad']), /without NUL bytes|NUL/i)
})

test('harness_effect.js validates effectDef and update dt', () => {
    assert.throws(() => new EffectHarness(null), TypeError)
    assert.throws(() => new EffectHarness([]), TypeError)
    assert.throws(() => new EffectHarness('bad'), TypeError)
    const harness = new EffectHarness({ globals: {} })
    harness.mount()
    assert.throws(() => harness.update(NaN), RangeError)
    assert.throws(() => harness.update(-0.1), RangeError)
    assert.throws(() => harness.update(Infinity), RangeError)
})

test('corrective_baselines.js validates identity objects and handles circular/BigInt identities safely', () => {
    assert.throws(() => correctiveBaselines(null), (err) => err instanceof TypeError && /Unsupported GPU/i.test(err.message))
    assert.throws(() => correctiveBaselines([]), (err) => err instanceof TypeError && /Unsupported GPU/i.test(err.message))
    const circular = { vendor: 'other' }
    circular.self = circular
    assert.throws(() => correctiveBaselines(circular), /Unsupported GPU/i)
    assert.throws(() => correctiveBaselines({ vendor: 1n }), /Unsupported GPU/i)
})
