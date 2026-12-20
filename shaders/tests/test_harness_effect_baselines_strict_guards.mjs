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

test('harness_effect.js guards unprintable dt, __proto__ uniform mutation, array constructor returns, and time overflow', () => {
    const h = new EffectHarness({ globals: {} })
    h.mount()
    assert.throws(
        () => h.update(Object.create(null)),
        err => err instanceof RangeError && /\[unprintable\]/.test(err.message),
    )

    const protoGlobals = Object.defineProperty({}, '__proto__', {
        value: { default: { polluted: true } },
        enumerable: true,
        writable: true,
        configurable: true,
    })
    const protoHarness = new EffectHarness({ globals: protoGlobals })
    protoHarness.mount()
    assert.equal(Object.hasOwn(protoHarness.context.uniforms, '__proto__'), true)
    assert.equal(Object.getPrototypeOf(protoHarness.context.uniforms), Object.prototype)

    class ArrayReturningEffect {
        constructor() {
            return []
        }
    }
    const arrHarness = new EffectHarness(ArrayReturningEffect)
    assert.throws(() => arrHarness.mount(), TypeError)
    assert.throws(() => arrHarness.update(0.016), TypeError)

    const overflowHarness = new EffectHarness({ globals: {} })
    overflowHarness.mount()
    overflowHarness.update(Number.MAX_VALUE)
    assert.throws(() => overflowHarness.update(Number.MAX_VALUE), RangeError)
    assert.equal(overflowHarness.context.time, Number.MAX_VALUE)
})

test('corrective_baselines.js formats Symbol, function, and circular throwing-toStringTag identities safely', () => {
    assert.throws(
        () => correctiveBaselines(Symbol('gpu')),
        (err) => err instanceof TypeError && /Unsupported GPU.*Symbol\(gpu\)/.test(err.message),
    )
    assert.throws(
        () => correctiveBaselines(() => {}),
        (err) => err instanceof TypeError && /Unsupported GPU.*\[object Function\]/.test(err.message),
    )
    const circularBadTag = { vendor: 'other' }
    circularBadTag.self = circularBadTag
    Object.defineProperty(circularBadTag, Symbol.toStringTag, {
        get() {
            throw new Error('boom tag')
        },
    })
    assert.throws(
        () => correctiveBaselines(circularBadTag),
        (err) => err instanceof Error && /Unsupported GPU.*\[unformattable\]/.test(err.message),
    )
})

test('corrective_baselines.js returns a non-aliasing defensive copy of the baseline map entry', () => {
    const validM4 = {
        renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)',
        vendor: 'apple',
        architecture: 'metal-3',
        device: '0x0000',
        description: 'Apple M4',
        hostGpus: [{ model: 'Apple M4', vendor: 'sppci_vendor_Apple' }],
    }
    const first = correctiveBaselines(validM4)
    const originalMosaic = first.mosaic
    first.mosaic = 'corrupted'
    const second = correctiveBaselines(validM4)
    assert.notEqual(first, second)
    assert.equal(second.mosaic, originalMosaic)
})
