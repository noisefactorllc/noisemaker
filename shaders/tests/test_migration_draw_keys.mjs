// Draws across renames: a migration entry that renames an effect or an input
// keeps the old name, and the compiler keys the element's draws by the first
// name in the chain. So a program whose effect or input a later revision
// renames draws the values it drew before: once migrated, and also unmigrated,
// where a deprecated alias resolves the old input name.
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'

register(new URL('./seeded-draw-log-hooks.mjs', import.meta.url))

const { CanvasRenderer, compile, unparse, migrate, getEffect, registerStarterOps, MIGRATION_ENTRIES, drawKeyEffectName, drawKeyParamName } = await import('../src/index.js')
const { mergeIntoEnums } = await import('../src/lang/enums.js')
const { ops, registerOp } = await import('../src/lang/ops.js')
const { registerParamAliases } = await import('../src/lang/paramAliases.js')

const renderer = new CanvasRenderer()
for (const id of [
    'filter/tint', 'synth/noise', 'synth/shape', 'synth/gradient',
    'filter/cellRefract', 'filter/kaleido', 'filter/refract', 'filter/palette',
    'mixer/coalesce', 'mixer/composite',
]) {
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

test('all five moved classicNoisedeck effects preserve draw keys, inherited seeds, and unparse round-trip', () => {
    const moved = [
        {
            oldOp: 'classicNoisedeck.cellRefract',
            newOp: 'filter.cellRefract',
            src: 'search synth, classicNoisedeck\nseed 5\nnoise(seed: 1).cellRefract(amount: rand(10, 50)).write(o0)\nnoise(seed: 1).cellRefract(amount: rand(10, 50), _id: "cr").write(o1)\nnoise(seed: 1).cellRefract(amount: rand(10, 50), _seed: 9).write(o2)\nrender(o0)',
            expectKeys: ['classicNoisedeck.cellRefract@cellRefract_1/amount', 'classicNoisedeck.cellRefract@cellRefract_1/seed/inherit', 'classicNoisedeck.cellRefract@cr/amount', 'classicNoisedeck.cellRefract@cr/seed/inherit', 'classicNoisedeck.cellRefract/amount', 'classicNoisedeck.cellRefract/seed/inherit']
        },
        {
            oldOp: 'classicNoisedeck.kaleido',
            newOp: 'filter.kaleido',
            src: 'search synth, classicNoisedeck\nseed 5\nlet k = kaleido(sides: 6)\nnoise(seed: 1).k(metric: randInt(0, 5)).write(o0)\nnoise(seed: 1).kaleido(sides: randInt(2, 8), _id: "kal").write(o1)\nnoise(seed: 1).kaleido(sides: randInt(2, 8), _seed: 11).write(o2)\nrender(o0)',
            expectKeys: ['let:k/classicNoisedeck.kaleido@kaleido_1/metric', 'let:k/classicNoisedeck.kaleido@kaleido_1/seed/inherit', 'classicNoisedeck.kaleido@kal/sides', 'classicNoisedeck.kaleido@kal/seed/inherit', 'classicNoisedeck.kaleido/sides', 'classicNoisedeck.kaleido/seed/inherit']
        },
        {
            oldOp: 'classicNoisedeck.refract',
            newOp: 'filter.refract',
            src: 'search synth, classicNoisedeck\nseed 5\npart p {\n  .refract(amount: rand(10, 40))\n}\nnoise(seed: 1).use(p).write(o0)\nnoise(seed: 1).refract(amount: rand(10, 40), _id: "ref").write(o1)\nnoise(seed: 1).refract(amount: rand(10, 40), _seed: 3).write(o2)\nrender(o0)',
            expectKeys: ['classicNoisedeck.refract@ref/amount', 'classicNoisedeck.refract/amount']
        },
        {
            oldOp: 'classicNoisedeck.coalesce',
            newOp: 'mixer.coalesce',
            src: 'search synth, classicNoisedeck\nseed 5\nnoise(seed: 1).coalesce(tex: noise(seed: 2).refract(amount: rand(10, 40)), mix: rand(20, 80)).write(o0)\nrender(o0)',
            expectKeys: ['classicNoisedeck.coalesce@coalesce_1/mix', 'classicNoisedeck.coalesce@coalesce_1/tex/e:classicNoisedeck.refract/amount']
        },
        {
            oldOp: 'classicNoisedeck.composite',
            newOp: 'mixer.composite',
            src: 'search synth, classicNoisedeck\nseed 5\nnoise(seed: 1).write(o0)\ngradient(seed: 1).composite(tex: o0, mix: rand(10, 90), _id: "comp").write(o1)\ngradient(seed: 1).composite(tex: o0, mix: rand(10, 90), _seed: 13).write(o2)\nrender(o1)',
            expectKeys: ['classicNoisedeck.composite@comp/mix', 'classicNoisedeck.composite/mix']
        }
    ]

    // Temporarily register the pre-move 1.x ops (using pre-rename `tex` on mixers) to measure exact pre-move draws.
    for (const { oldOp, newOp } of moved) {
        const current = ops[newOp]
        const preMove = {
            ...current,
            args: (current.args || []).map(a => a.name === 'blendTex' ? { ...a, name: 'tex' } : a),
        }
        registerOp(oldOp, preMove)
    }
    const beforeByOp = new Map()
    try {
        for (const item of moved) {
            beforeByOp.set(item.oldOp, drawsOf(item.src, { migrationEntries: [] }))
        }
    } finally {
        for (const { oldOp } of moved) {
            delete ops[oldOp]
        }
    }

    for (const item of moved) {
        const before = beforeByOp.get(item.oldOp)
        const migrated = migrate(item.src)
        assert.equal(migrated.changed, true, item.oldOp)
        const after = drawsOf(migrated.source)
        assert.deepEqual(after.keys, before.keys, `${item.oldOp}: migrated draw keys match pre-move`)
        assert.deepEqual(after.values, before.values, `${item.oldOp}: migrated draw values match pre-move`)
        for (const expectedKey of item.expectKeys) {
            assert.ok(after.keys.includes(expectedKey), `${item.oldOp}: missing expected draw key ${expectedKey} in ${JSON.stringify(after.keys)}`)
        }
        const saved = unparse(after.compiled, {}, { getEffectDef: getEffect })
        const reparsed = drawsOf(saved)
        assert.deepEqual(reparsed.keys, before.keys, `${item.oldOp}: saved/unparsed draw keys match pre-move`)
        assert.deepEqual(reparsed.values, before.values, `${item.oldOp}: saved/unparsed draw values match pre-move`)
    }

    // Multi-hop rename chain still keys under the first name (classicNoisedeck.kaleido).
    registerOp('filter.kaleidoNext', ops['filter.kaleido'])
    try {
        const chainEntries = [
            ...MIGRATION_ENTRIES,
            { revision: 3, kind: 'renameEffect', from: 'filter.kaleido', to: 'filter.kaleidoNext' }
        ]
        const before = beforeByOp.get('classicNoisedeck.kaleido')
        const twoHop = 'search synth, filter\nmigration 3\nseed 5\nlet k = kaleidoNext(sides: 6)\nnoise(seed: 1).k(metric: randInt(0, 5)).write(o0)\nnoise(seed: 1).kaleidoNext(sides: randInt(2, 8), _id: "kal").write(o1)\nnoise(seed: 1).kaleidoNext(sides: randInt(2, 8), _seed: 11).write(o2)\nrender(o0)'
        const after = drawsOf(twoHop, { migrationEntries: chainEntries })
        assert.deepEqual(after.keys, before.keys, 'two-hop rename chain keeps original classicNoisedeck.kaleido draw keys')
        assert.deepEqual(after.values, before.values, 'two-hop rename chain keeps original draw values')
    } finally {
        delete ops['filter.kaleidoNext']
    }
})

test('revision 6 classic noise merge keeps synth.noise draw keys intact and round-trips migrated chains with refract, kaleido, and palette', () => {
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 6 && e.kind === 'mergeEffect' && e.from === 'classicNoisedeck.noise' && e.to === 'synth.noise'))
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 6 && e.kind === 'renameParam' && e.op === 'classicNoisedeck.noise' && e.from === 'xScale' && e.to === 'scaleX'))
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 6 && e.kind === 'renameParam' && e.op === 'classicNoisedeck.noise' && e.from === 'yScale' && e.to === 'scaleY'))
    // Two effects merged into synth.noise: synth.noise keeps its own draw keys so existing synth/noise draws do not move.
    assert.equal(drawKeyEffectName('synth.noise'), 'synth.noise')
    assert.equal(drawKeyParamName('synth.noise', 'scaleX'), 'scaleX')
    assert.equal(drawKeyParamName('synth.noise', 'scaleY'), 'scaleY')
    assert.equal(drawKeyParamName('classicNoisedeck.noise', 'scaleX'), 'xScale')
    assert.equal(drawKeyParamName('classicNoisedeck.noise', 'scaleY'), 'yScale')

    const src = 'search synth, filter, classicNoisedeck\nseed 7\nfrom(classicNoisedeck, noise(xScale: rand(10, 80), yScale: rand(10, 80), refractAmt: rand(5, 40), kaleido: 6, metric: randInt(0, 5), colorMode: palette, palette: afterimage, _id: "n1")).write(o0)\nrender(o0)'
    const migrated = migrate(src)
    assert.equal(migrated.changed, true)
    const after = drawsOf(migrated.source)
    assert.ok(after.keys.includes('synth.noise@n1/scaleX'))
    assert.ok(after.keys.includes('synth.noise@n1/scaleY'))
    assert.ok(after.keys.includes('classicNoisedeck.refract@refract_1/amount'))
    assert.ok(after.keys.includes('classicNoisedeck.kaleido@kaleido_1/metric'))

    const saved = unparse(after.compiled, {}, { getEffectDef: getEffect })
    const reparsed = drawsOf(saved)
    assert.deepEqual(reparsed.keys, after.keys)
    assert.deepEqual(reparsed.values, after.values)
})

test('revision 8 classic shapes merge keeps synth.shape draw keys intact and round-trips migrated palette chains', () => {
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 8 && e.kind === 'mergeEffect' && e.from === 'classicNoisedeck.shapes' && e.to === 'synth.shape'))
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 8 && e.kind === 'mergeEffect' && e.from === 'synth.shape' && e.to === 'synth.shape'))
    // Two effects merged into synth.shape: synth.shape keeps its own draw keys so existing synth/shape draws do not move.
    assert.equal(drawKeyEffectName('synth.shape'), 'synth.shape')
    assert.equal(drawKeyEffectName('classicNoisedeck.shapes'), 'classicNoisedeck.shapes')

    const src = 'search synth, filter, classicNoisedeck\nseed 7\nshapes(loopAScale: rand(5, 80), loopBScale: rand(5, 80), speedA: 30.4, speedB: -19.6, palette: netOfGems, rotatePalette: rand(0, 50), _id: "sh1").write(o0)\nrender(o0)'
    const migrated = migrate(src)
    assert.equal(migrated.changed, true)
    const after = drawsOf(migrated.source)
    assert.ok(after.keys.includes('synth.shape@sh1/loopAScale'))
    assert.ok(after.keys.includes('synth.shape@sh1/loopBScale'))
    assert.ok(after.keys.includes('filter.palette@palette_1/offset'))

    const saved = unparse(after.compiled, {}, { getEffectDef: getEffect })
    const reparsed = drawsOf(saved)
    assert.deepEqual(reparsed.keys, after.keys)
    assert.deepEqual(reparsed.values, after.values)
})
