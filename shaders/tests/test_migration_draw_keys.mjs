// Draws across renames: a migration entry that renames an effect or an input
// keeps the old name, and the compiler keys the element's draws by the first
// name in the chain. So a program whose effect or input a later revision
// renames draws the values it drew before: once migrated, and also unmigrated,
// where a deprecated alias resolves the old input name.
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'

register(new URL('./seeded-draw-log-hooks.mjs', import.meta.url))

const { CanvasRenderer, compile, registerStarterOps } = await import('../src/index.js')
const { mergeIntoEnums } = await import('../src/lang/enums.js')
const { ops, registerOp } = await import('../src/lang/ops.js')
const { registerParamAliases } = await import('../src/lang/paramAliases.js')

const renderer = new CanvasRenderer()
for (const id of ['filter/tint', 'synth/noise']) {
    const { default: exported } = await import(`../effects/${id}/definition.js`)
    const instance = typeof exported === 'function' ? new exported() : exported
    const namespace = id.slice(0, id.indexOf('/'))
    const choices = renderer.registerEffectWithRuntime({ namespace, name: instance.name, instance })
    if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
    if (namespace === 'synth') registerStarterOps([`${namespace}.${instance.func}`])
}

// A compile's draws, by key, and its errors.
function drawsOf(src, options) {
    const log = []
    globalThis.__seededDrawLog = log
    let compiled
    try {
        compiled = compile(src, options)
    } finally {
        globalThis.__seededDrawLog = undefined
    }
    const errors = compiled.diagnostics.filter(d => d.severity === 'error')
    assert.deepEqual(errors, [], src)
    return { keys: log.map(d => d.key), values: log.map(d => d.u), compiled }
}

const NOISE = ops['synth.noise']

test('an element whose effect is renamed draws under the effect\'s first name', () => {
    // Before the rename, the effect was `oldNoise`.
    registerOp('synth.oldNoise', NOISE)
    registerStarterOps(['synth.oldNoise'])
    const before = drawsOf('search synth, filter\nseed 5\nlet n = oldNoise(scaleY: 2)\noldNoise(scaleX: rand(1, 9)).tint(alpha: rand()).write(o0)\noldNoise(scaleX: rand(1, 9), _id: "pond").write(o1)\nn().write(o2)\nrender(o0)')
    // The let's element is counted first, so the chains below are oldNoise_2 and the pond.
    assert.ok(before.keys.includes('synth.oldNoise@oldNoise_2/scaleX'))
    assert.ok(before.keys.includes('synth.oldNoise@pond/scaleX'))
    assert.ok(before.keys.every(k => !k.includes('synth.noise@')))
    const entries = [{ revision: 2, kind: 'renameEffect', from: 'synth.oldNoise', to: 'synth.noise' }]
    const migrated = 'search synth, filter\nseed 5\nlet n = noise(scaleY: 2)\nnoise(scaleX: rand(1, 9)).tint(alpha: rand()).write(o0)\nnoise(scaleX: rand(1, 9), _id: "pond").write(o1)\nn().write(o2)\nrender(o0)'
    const after = drawsOf(migrated, { migrationEntries: entries })
    assert.deepEqual(after.keys, before.keys)
    assert.deepEqual(after.values, before.values)
    // Without the entry, the renamed effect would draw other values.
    const unkeyed = drawsOf(migrated)
    assert.notDeepEqual(unkeyed.keys, before.keys)
})

test('an input that is renamed draws under its first name, migrated or resolved through its alias', () => {
    // Before the rename, noise's scaleX was `oldScale`.
    const oldSpec = { ...NOISE, args: NOISE.args.map(a => a.name === 'scaleX' ? { ...a, name: 'oldScale' } : a) }
    registerOp('synth.noise', oldSpec)
    let before
    try {
        before = drawsOf('search synth\nseed 7\nnoise(oldScale: rand(1, 9)).write(o0)\nrender(o0)')
    } finally {
        registerOp('synth.noise', NOISE)
    }
    assert.ok(before.keys.includes('synth.noise@noise_1/oldScale'))
    const entries = [{ revision: 2, kind: 'renameParam', op: 'synth.noise', from: 'oldScale', to: 'scaleX' }]
    const migrated = drawsOf('search synth\nseed 7\nnoise(scaleX: rand(1, 9)).write(o0)\nrender(o0)', { migrationEntries: entries })
    assert.deepEqual(migrated.keys, before.keys)
    assert.deepEqual(migrated.values, before.values)
    // An unmigrated program names the old input, which the alias resolves.
    registerParamAliases('synth.noise', { oldScale: 'scaleX' })
    const aliased = drawsOf('search synth\nseed 7\nnoise(oldScale: rand(1, 9)).write(o0)\nrender(o0)', { migrationEntries: entries })
    assert.ok(aliased.compiled.diagnostics.some(d => d.code === 'S007'))
    assert.deepEqual(aliased.keys, before.keys)
    assert.deepEqual(aliased.values, before.values)
})

test('with no rename entries, keys are the names as written', () => {
    const plain = drawsOf('search synth\nseed 7\nnoise(scaleX: rand(1, 9)).write(o0)\nrender(o0)')
    assert.deepEqual(plain.keys, ['synth.noise@noise_1/scaleX', 'synth.noise@noise_1/seed/inherit'])
})
