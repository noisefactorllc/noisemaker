// Draws across renames: a migration entry that renames an effect or an input
// keeps the old name, and the compiler keys the element's draws by the first
// name in the chain. So a program whose effect or input a later revision
// renames draws the values it drew before: once migrated, and also unmigrated,
// where a deprecated alias resolves the old input name.
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'

register(new URL('./seeded-draw-log-hooks.mjs', import.meta.url))

const { CanvasRenderer, compile, unparse, migrate, getEffect, registerStarterOps, MIGRATION_ENTRIES, MIGRATION_REVISION, drawKeyEffectName, drawKeyParamName, createNoisemakerPipeline } = await import('../src/index.js')
const { getBlockCategoryType, DEFAULT_BLOCK_CATEGORY_TYPE } = await import('../src/lang/constants.js')
const { revisionOf, isMergeOrRenameOrigin, isValidSplitOrigin, isValidDrawOrigin, drawKeySplitParamName } = await import('../src/lang/migration-entries.js')
const { mergeIntoEnums } = await import('../src/lang/enums.js')
const { ops, registerOp } = await import('../src/lang/ops.js')
const { registerParamAliases } = await import('../src/lang/paramAliases.js')

const renderer = new CanvasRenderer()
for (const id of [
    'filter/tint', 'filter/invert', 'filter/bloom', 'filter/fxaa',
    'synth/noise', 'synth/shape', 'synth/cell', 'synth/gradient',
    'filter/cellRefract', 'filter/kaleido', 'filter/refract', 'filter/palette',
    'mixer/coalesce', 'mixer/composite',
    'classicNoisedeck/effects',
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
    const map = {}
    for (const d of log) {
        assert.equal(Object.hasOwn(map, d.key), false, `duplicate draw key ${d.key} in:\n${src}`)
        map[d.key] = d.u
    }
    return { keys: log.map(d => d.key), values: log.map(d => d.u), map, compiled }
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

test('revision 6 classic noise merge preserves legacy classicNoisedeck.noise core and split-filter draws and native synth.noise draws across migrate and unparse', async () => {
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 6 && e.kind === 'mergeEffect' && e.from === 'classicNoisedeck.noise' && e.to === 'synth.noise'))
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 6 && e.kind === 'renameParam' && e.op === 'classicNoisedeck.noise' && e.from === 'xScale' && e.to === 'scaleX'))
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 6 && e.kind === 'renameParam' && e.op === 'classicNoisedeck.noise' && e.from === 'yScale' && e.to === 'scaleY'))
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 6 && e.kind === 'splitParam' && e.fromOp === 'classicNoisedeck.noise' && e.fromParam === 'refractAmt' && e.toOp === 'filter.refract' && e.toParam === 'amount'))
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 6 && e.kind === 'splitParam' && e.fromOp === 'classicNoisedeck.noise' && e.fromParam === 'kaleido' && e.toOp === 'filter.kaleido' && e.toParam === 'sides'))
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 6 && e.kind === 'splitParam' && e.fromOp === 'classicNoisedeck.noise' && e.fromParam === 'rotatePalette' && e.toOp === 'filter.palette' && e.toParam === 'offset'))
    // Two effects merged into synth.noise: synth.noise keeps its own draw keys so existing synth/noise draws do not move.
    assert.equal(drawKeyEffectName('synth.noise'), 'synth.noise')
    assert.equal(drawKeyParamName('synth.noise', 'scaleX'), 'scaleX')
    assert.equal(drawKeyParamName('synth.noise', 'scaleY'), 'scaleY')
    assert.equal(drawKeyParamName('classicNoisedeck.noise', 'scaleX'), 'xScale')
    assert.equal(drawKeyParamName('classicNoisedeck.noise', 'scaleY'), 'yScale')

    await mergeIntoEnums({
        classicNoisedeck: {
            noise: {
                colorMode: {
                    mono: { type: 'Number', value: 0 },
                    linearRgb: { type: 'Number', value: 1 },
                    srgb: { type: 'Number', value: 2 },
                    oklab: { type: 'Number', value: 3 },
                    palette: { type: 'Number', value: 4 },
                    hsv: { type: 'Number', value: 6 },
                }
            }
        }
    })
    const preMergeClassicNoise = {
        ...NOISE,
        args: [
            ...NOISE.args.map(a => {
                if (a.name === 'scaleX') return { ...a, name: 'xScale' }
                if (a.name === 'scaleY') return { ...a, name: 'yScale' }
                if (a.name === 'colorMode') {
                    return { ...a, enum: 'classicNoisedeck.noise.colorMode', enumPath: 'classicNoisedeck.noise.colorMode', choices: { mono: 0, linearRgb: 1, srgb: 2, oklab: 3, palette: 4, hsv: 6 } }
                }
                return a
            }),
            { name: 'refractMode', type: 'int', default: 0 },
            { name: 'refractAmt', type: 'float', default: 0, min: 0, max: 100 },
            { name: 'kaleido', type: 'int', default: 1, min: 1, max: 32 },
            { name: 'metric', type: 'int', default: 0, min: 0, max: 5 },
            { name: 'palette', type: 'member', default: 'palette.fiveG', enum: 'palette', enumPath: 'palette' },
            { name: 'paletteMode', type: 'int', default: 3 },
            { name: 'cyclePalette', type: 'int', default: 1, choices: { backward: -1, off: 0, forward: 1 } },
            { name: 'rotatePalette', type: 'float', default: 0, min: 0, max: 100 },
            { name: 'repeatPalette', type: 'float', default: 1, min: 1, max: 10 },
        ]
    }

    const cases = [
        {
            name: 'classicNoisedeck search-order explicit _id with xScale/yScale and explicit seed',
            src: 'search classicNoisedeck, synth, filter\nseed 7\nnoise(xScale: rand(5, 80), yScale: rand(5, 80), colorMode: mono, seed: 1, _id: "n1").write(o0)\nrender(o0)',
            expectMap: {
                'classicNoisedeck.noise@n1/xScale': 3235860949,
                'classicNoisedeck.noise@n1/yScale': 1264301394,
            }
        },
        {
            name: 'explicit _id with split refract, kaleido, palette draws and downstream user filters unshifted',
            src: 'search synth, filter, classicNoisedeck\nseed 7\nfrom(classicNoisedeck, noise(xScale: rand(10, 80), yScale: rand(10, 80), refractAmt: rand(5, 40), kaleido: randInt(2, 8), metric: randInt(0, 5), colorMode: palette, palette: pick(afterimage, fiveG), cyclePalette: pick(0, 1, -1), rotatePalette: rand(0, 50), repeatPalette: randInt(1, 5), _id: "n1")).refract(amount: rand(5, 40)).kaleido(sides: randInt(2, 8)).palette(offset: rand(0, 50)).write(o0)\nrender(o0)',
            expectMap: {
                'classicNoisedeck.noise@n1/xScale': 3235860949,
                'classicNoisedeck.noise@n1/yScale': 1264301394,
            },
            expectKeys: [
                'classicNoisedeck.noise@n1/refractAmt',
                'classicNoisedeck.noise@n1/kaleido',
                'classicNoisedeck.noise@n1/metric',
                'classicNoisedeck.noise@n1/palette',
                'classicNoisedeck.noise@n1/cyclePalette',
                'classicNoisedeck.noise@n1/rotatePalette',
                'classicNoisedeck.noise@n1/repeatPalette',
                'classicNoisedeck.noise@n1/seed/inherit',
                'classicNoisedeck.refract@refract_1/amount',
                'classicNoisedeck.kaleido@kaleido_1/sides',
                'classicNoisedeck.kaleido@kaleido_1/seed/inherit',
                'filter.palette@palette_1/offset',
            ]
        },
        {
            name: 'unnamed occurrence, _seed scope with split params, and let binding',
            src: 'search synth, filter, classicNoisedeck\nseed 7\nlet base = from(classicNoisedeck, noise(colorMode: hsv))\nbase(octaves: randInt(1, 8)).write(o0)\nfrom(classicNoisedeck, noise(xScale: rand(10, 80), colorMode: palette, rotatePalette: rand(0, 50))).write(o1)\nfrom(classicNoisedeck, noise(xScale: rand(10, 80), refractAmt: rand(5, 40), colorMode: palette, rotatePalette: rand(0, 50), _seed: 9)).write(o2)\nrender(o0)',
            expectKeys: [
                'let:base/classicNoisedeck.noise@noise_1/octaves',
                'let:base/classicNoisedeck.noise@noise_1/seed/inherit',
                'classicNoisedeck.noise@noise_2/xScale',
                'classicNoisedeck.noise@noise_2/rotatePalette',
                'classicNoisedeck.noise@noise_2/seed/inherit',
                'classicNoisedeck.noise/xScale',
                'classicNoisedeck.noise/refractAmt',
                'classicNoisedeck.noise/rotatePalette',
                'classicNoisedeck.noise/seed/inherit',
            ]
        },
        {
            name: 'seed-0 rand() without seed directive across split filter',
            src: 'search synth, filter, classicNoisedeck\nfrom(classicNoisedeck, noise(xScale: rand(10, 80), refractAmt: rand(5, 40), _id: "z1")).write(o0)\nrender(o0)',
            expectKeys: ['classicNoisedeck.noise@z1/xScale', 'classicNoisedeck.noise@z1/refractAmt']
        },
        {
            name: 'mixed program with both classicNoisedeck/noise and native synth/noise',
            src: 'search synth, filter, classicNoisedeck\nseed 7\nfrom(classicNoisedeck, noise(xScale: rand(10, 80), yScale: rand(10, 80), _id: "classic1")).write(o0)\nnoise(scaleX: rand(10, 80), scaleY: rand(10, 80), _id: "n1").write(o1)\nfrom(classicNoisedeck, noise(xScale: rand(10, 80))).write(o2)\nnoise(scaleX: rand(10, 80)).write(o3)\nrender(o0)',
            expectMap: {
                'synth.noise@n1/scaleX': 1034291935,
                'synth.noise@n1/scaleY': 3203109633,
            },
            expectKeys: [
                'classicNoisedeck.noise@classic1/xScale',
                'classicNoisedeck.noise@classic1/yScale',
                'classicNoisedeck.noise@noise_3/xScale',
                'synth.noise@noise_4/scaleX',
            ]
        }
    ]

    registerOp('classicNoisedeck.noise', preMergeClassicNoise)
    registerStarterOps(['classicNoisedeck.noise'])
    const beforeEntries = MIGRATION_ENTRIES.filter(e => e.revision < 6)
    const beforeByName = new Map()
    try {
        for (const item of cases) {
            beforeByName.set(item.name, drawsOf(item.src, { migrationEntries: beforeEntries }))
        }
    } finally {
        delete ops['classicNoisedeck.noise']
    }

    for (const item of cases) {
        const before = beforeByName.get(item.name)
        const migrated = migrate(item.src)
        assert.equal(migrated.changed, true, item.name)
        assert.ok(migrated.source.includes('_drawOp: "classicNoisedeck.noise"'), `${item.name}: emits _drawOp`)
        const after = drawsOf(migrated.source)
        assert.deepEqual(after.map, before.map, `${item.name}: migrated keyed draws match pre-merge`)
        if (item.expectKeys) {
            for (const key of item.expectKeys) {
                assert.ok(Object.hasOwn(after.map, key), `${item.name}: missing ${key} in ${JSON.stringify(Object.keys(after.map))}`)
            }
        }
        if (item.expectMap) {
            for (const [key, expectedValue] of Object.entries(item.expectMap)) {
                assert.equal(after.map[key], expectedValue, `${item.name}: draw value for ${key}`)
            }
        }
        const saved = unparse(after.compiled, {}, { getEffectDef: getEffect })
        const reparsed = drawsOf(saved)
        assert.deepEqual(reparsed.map, before.map, `${item.name}: saved/unparsed keyed draws match pre-merge`)
    }

    // Non-seeded classic noise migration does not emit _drawOp on primary or split steps.
    const plainMigrated = migrate('search synth, filter, classicNoisedeck\nfrom(classicNoisedeck, noise(xScale: 40, yScale: 60, refractAmt: 20, kaleido: 6, colorMode: palette, palette: afterimage)).write(o0)\nrender(o0)')
    assert.equal(plainMigrated.changed, true)
    assert.ok(!plainMigrated.source.includes('_drawOp'))
})

test('revision 8 classic shapes merge preserves legacy classicNoisedeck.shapes core and split-palette draws and native synth.shape draws across migrate and unparse', () => {
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 8 && e.kind === 'mergeEffect' && e.from === 'classicNoisedeck.shapes' && e.to === 'synth.shape'))
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 8 && e.kind === 'mergeEffect' && e.from === 'synth.shape' && e.to === 'synth.shape'))
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 8 && e.kind === 'splitParam' && e.fromOp === 'classicNoisedeck.shapes' && e.fromParam === 'rotatePalette' && e.toOp === 'filter.palette' && e.toParam === 'offset'))
    // Two effects merged into synth.shape: synth.shape keeps its own draw keys so existing synth/shape draws do not move.
    assert.equal(drawKeyEffectName('synth.shape'), 'synth.shape')
    assert.equal(drawKeyEffectName('classicNoisedeck.shapes'), 'classicNoisedeck.shapes')

    const SHAPE = ops['synth.shape']
    const preMergeClassicShapes = {
        ...SHAPE,
        args: [
            ...SHAPE.args,
            { name: 'palette', type: 'member', default: 'palette.sulphur', enum: 'palette', enumPath: 'palette' },
            { name: 'paletteMode', type: 'int', default: 0 },
            { name: 'cyclePalette', type: 'int', default: 1, choices: { backward: -1, off: 0, forward: 1 } },
            { name: 'rotatePalette', type: 'float', default: 0, min: 0, max: 100 },
            { name: 'repeatPalette', type: 'float', default: 1, min: 1, max: 10 },
        ]
    }

    const cases = [
        {
            name: 'classicNoisedeck search-order explicit _id with explicit seed',
            src: 'search classicNoisedeck, synth, filter\nseed 7\nshapes(loopAScale: rand(5, 80), loopBScale: rand(5, 80), seed: 1, _id: "sh1").write(o0)\nrender(o0)',
            expectMap: {
                'classicNoisedeck.shapes@sh1/loopAScale': 906033530,
                'classicNoisedeck.shapes@sh1/loopBScale': 2786601048,
            }
        },
        {
            name: 'explicit _id with split rotatePalette and inherited seed',
            src: 'search synth, filter, classicNoisedeck\nseed 7\nshapes(loopAScale: rand(5, 80), loopBScale: rand(5, 80), speedA: 30.4, speedB: -19.6, palette: netOfGems, rotatePalette: rand(0, 50), _id: "sh1").write(o0)\nrender(o0)',
            expectMap: {
                'classicNoisedeck.shapes@sh1/loopAScale': 906033530,
                'classicNoisedeck.shapes@sh1/loopBScale': 2786601048,
                'classicNoisedeck.shapes@sh1/rotatePalette': 706966684,
            },
            expectKeys: ['classicNoisedeck.shapes@sh1/seed/inherit']
        },
        {
            name: 'all split palette params randomized plus downstream user palette unshifted',
            src: 'search synth, filter, classicNoisedeck\nseed 7\nshapes(loopAScale: rand(5, 80), palette: pick(netOfGems, sulphur), cyclePalette: pick(0, 1, -1), rotatePalette: rand(0, 50), repeatPalette: randInt(1, 5), _id: "sh1").palette(offset: rand(0, 50)).write(o0)\nrender(o0)',
            expectMap: {
                'classicNoisedeck.shapes@sh1/loopAScale': 906033530,
                'classicNoisedeck.shapes@sh1/rotatePalette': 706966684,
            },
            expectKeys: [
                'classicNoisedeck.shapes@sh1/palette',
                'classicNoisedeck.shapes@sh1/cyclePalette',
                'classicNoisedeck.shapes@sh1/repeatPalette',
                'classicNoisedeck.shapes@sh1/seed/inherit',
                'filter.palette@palette_1/offset',
            ]
        },
        {
            name: 'unnamed occurrence, _seed scope with split rotatePalette, let binding, part/use, and inline surface',
            src: 'search synth, filter, mixer, classicNoisedeck\nseed 7\npart p {\n  shapes(loopAScale: rand(5, 80), rotatePalette: rand(0, 50)).write(o4)\n}\nlet s = shapes(palette: none)\ns(loopAScale: rand(5, 80)).write(o0)\nshapes(loopAScale: rand(5, 80), rotatePalette: rand(0, 50)).write(o1)\nshapes(loopAScale: rand(5, 80), rotatePalette: rand(0, 50), _seed: 9).write(o2)\nnoise(seed: 1).composite(blendTex: shapes(loopAScale: rand(5, 80), rotatePalette: rand(0, 50)), mix: 50).write(o3)\nuse(p, _id: "u1")\nrender(o0)',
            expectKeys: [
                'let:s/classicNoisedeck.shapes@shapes_1/loopAScale',
                'let:s/classicNoisedeck.shapes@shapes_1/seed/inherit',
                'classicNoisedeck.shapes@shapes_2/loopAScale',
                'classicNoisedeck.shapes@shapes_2/rotatePalette',
                'classicNoisedeck.shapes@shapes_2/seed/inherit',
                'classicNoisedeck.shapes/loopAScale',
                'classicNoisedeck.shapes/rotatePalette',
                'classicNoisedeck.shapes/seed/inherit',
                'classicNoisedeck.composite@composite_1/tex/e:classicNoisedeck.shapes/loopAScale',
                'classicNoisedeck.composite@composite_1/tex/e:classicNoisedeck.shapes/rotatePalette',
                'classicNoisedeck.composite@composite_1/tex/e:classicNoisedeck.shapes/seed/inherit',
                'use@u1/classicNoisedeck.shapes@shapes_1/loopAScale',
                'use@u1/classicNoisedeck.shapes@shapes_1/rotatePalette',
                'use@u1/classicNoisedeck.shapes@shapes_1/seed/inherit',
            ]
        },
        {
            name: 'seed-0 rand() without seed directive across split palette',
            src: 'search synth, filter, classicNoisedeck\nshapes(loopAScale: rand(5, 80), rotatePalette: rand(0, 50), _id: "z1").write(o0)\nrender(o0)',
            expectKeys: ['classicNoisedeck.shapes@z1/loopAScale', 'classicNoisedeck.shapes@z1/rotatePalette']
        },
        {
            name: 'mixed program with both classicNoisedeck/shapes and native synth/shape',
            src: 'search synth, filter, classicNoisedeck\nseed 7\nshapes(loopAScale: rand(5, 80), loopBScale: rand(5, 80), rotatePalette: rand(0, 50), _id: "classic1").write(o0)\nshape(loopAScale: rand(5, 80), loopBScale: rand(5, 80), _id: "sh1").write(o1)\nshapes(loopAScale: rand(5, 80), rotatePalette: rand(0, 50)).write(o2)\nshape(loopAScale: rand(5, 80)).write(o3)\nrender(o0)',
            expectMap: {
                'synth.shape@sh1/loopAScale': 2032477773,
                'synth.shape@sh1/loopBScale': 2638353725,
            },
            expectKeys: [
                'classicNoisedeck.shapes@classic1/loopAScale',
                'classicNoisedeck.shapes@classic1/loopBScale',
                'classicNoisedeck.shapes@classic1/rotatePalette',
                'classicNoisedeck.shapes@shapes_2/loopAScale',
                'classicNoisedeck.shapes@shapes_2/rotatePalette',
                'synth.shape@shape_2/loopAScale',
            ]
        }
    ]

    registerOp('classicNoisedeck.shapes', preMergeClassicShapes)
    registerStarterOps(['classicNoisedeck.shapes'])
    const beforeEntries = MIGRATION_ENTRIES.filter(e => e.revision < 8)
    const beforeByName = new Map()
    try {
        for (const item of cases) {
            beforeByName.set(item.name, drawsOf(item.src, { migrationEntries: beforeEntries }))
        }
    } finally {
        delete ops['classicNoisedeck.shapes']
    }

    for (const item of cases) {
        const before = beforeByName.get(item.name)
        const migrated = migrate(item.src)
        assert.equal(migrated.changed, true, item.name)
        assert.ok(migrated.source.includes('_drawOp: "classicNoisedeck.shapes"'), `${item.name}: emits _drawOp`)
        const after = drawsOf(migrated.source)
        assert.deepEqual(after.map, before.map, `${item.name}: migrated keyed draws match pre-merge`)
        if (item.expectKeys) {
            for (const key of item.expectKeys) {
                assert.ok(Object.hasOwn(after.map, key), `${item.name}: missing ${key} in ${JSON.stringify(Object.keys(after.map))}`)
            }
        }
        if (item.expectMap) {
            for (const [key, expectedValue] of Object.entries(item.expectMap)) {
                assert.equal(after.map[key], expectedValue, `${item.name}: draw value for ${key}`)
            }
        }
        const saved = unparse(after.compiled, {}, { getEffectDef: getEffect })
        const reparsed = drawsOf(saved)
        assert.deepEqual(reparsed.map, before.map, `${item.name}: saved/unparsed keyed draws match pre-merge`)
    }

    // Non-seeded classic shapes migration does not emit _drawOp on primary or split palette steps.
    const plainMigrated = migrate('search synth, filter, classicNoisedeck\nshapes(loopAScale: 25, loopBScale: 40, palette: netOfGems).write(o0)\nrender(o0)')
    assert.equal(plainMigrated.changed, true)
    assert.ok(!plainMigrated.source.includes('_drawOp'))
})

test('_drawOp validation rejects unrecorded origins, non-strings, random expressions, variables, and supports splitEffect', () => {
    const invalidOrigin = compile('search synth\nseed 7\nshape(_drawOp: "filter.tint").write(o0)\nrender(o0)')
    assert.ok(invalidOrigin.diagnostics.some(d => d.severity === 'error' && d.code === 'S001'))

    const nonString = compile('search synth\nseed 7\nshape(_drawOp: 42).write(o0)\nrender(o0)')
    assert.ok(nonString.diagnostics.some(d => d.severity === 'error' && d.code === 'S001'))

    const randomOrigin = compile('search synth\nseed 7\nshape(_drawOp: pick("classicNoisedeck.shapes")).write(o0)\nrender(o0)')
    assert.ok(randomOrigin.diagnostics.some(d => d.severity === 'error' && d.code === 'S013'))

    const varOrigin = compile('search synth\nseed 7\nlet origin = "classicNoisedeck.shapes"\nshape(_drawOp: origin).write(o0)\nrender(o0)')
    assert.ok(varOrigin.diagnostics.some(d => d.severity === 'error' && d.code === 'S001'))

    // A parameterless splitEffect step keeps downstream user occurrence counts unshifted.
    const splitEntries = [
        ...MIGRATION_ENTRIES,
        { revision: MIGRATION_REVISION + 1, kind: 'splitEffect', fromOp: 'classicNoisedeck.shapes', toOp: 'filter.tint' }
    ]
    const splitRun = drawsOf(
        'search synth, filter\nseed 7\nshape(loopAScale: rand(5, 80), _drawOp: "classicNoisedeck.shapes").tint(_drawOp: "classicNoisedeck.shapes").tint(alpha: rand()).write(o0)\nrender(o0)',
        { migrationEntries: splitEntries }
    )
    assert.ok(Object.hasOwn(splitRun.map, 'classicNoisedeck.shapes@shapes_1/loopAScale'))
    assert.ok(Object.hasOwn(splitRun.map, 'filter.tint@tint_1/alpha'))
})

test('revision 9 classic cellNoise merge preserves legacy classicNoisedeck.cellNoise core, renamed smooth, split invert/palette draws and native synth.cell draws across migrate and unparse', async () => {
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 9 && e.kind === 'mergeEffect' && e.from === 'classicNoisedeck.cellNoise' && e.to === 'synth.cell'))
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 9 && e.kind === 'mergeEffect' && e.from === 'synth.cell' && e.to === 'synth.cell'))
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 9 && e.kind === 'renameParam' && e.op === 'classicNoisedeck.cellNoise' && e.from === 'smooth' && e.to === 'cellSmooth'))
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 9 && e.kind === 'splitEffect' && e.fromOp === 'classicNoisedeck.cellNoise' && e.toOp === 'filter.invert'))
    assert.ok(MIGRATION_ENTRIES.some(e => e.revision === 9 && e.kind === 'splitParam' && e.fromOp === 'classicNoisedeck.cellNoise' && e.fromParam === 'rotatePalette' && e.toOp === 'filter.palette' && e.toParam === 'offset'))
    // Two effects merged into synth.cell: synth.cell keeps its own draw keys so existing synth/cell draws do not move.
    assert.equal(drawKeyEffectName('synth.cell'), 'synth.cell')
    assert.equal(drawKeyParamName('synth.cell', 'cellSmooth'), 'cellSmooth')
    assert.equal(drawKeyEffectName('classicNoisedeck.cellNoise'), 'classicNoisedeck.cellNoise')
    assert.equal(drawKeyParamName('classicNoisedeck.cellNoise', 'cellSmooth'), 'smooth')

    await mergeIntoEnums({
        classicNoisedeck: {
            cellNoise: {
                colorMode: {
                    mono: { type: 'Number', value: 0 },
                    monoInverse: { type: 'Number', value: 1 },
                    palette: { type: 'Number', value: 2 },
                }
            }
        }
    })
    const CELL = ops['synth.cell']
    const preMergeClassicCellNoise = {
        ...CELL,
        args: [
            ...CELL.args.map(a => (a.name === 'cellSmooth' ? { ...a, name: 'smooth', default: 11 } : a)),
            { name: 'colorMode', type: 'int', default: 0, enum: 'classicNoisedeck.cellNoise.colorMode', enumPath: 'classicNoisedeck.cellNoise.colorMode', choices: { mono: 0, monoInverse: 1, palette: 2 } },
            { name: 'palette', type: 'member', default: 'palette.netOfGems', enum: 'palette', enumPath: 'palette' },
            { name: 'paletteMode', type: 'int', default: 4 },
            { name: 'cyclePalette', type: 'int', default: 1, choices: { backward: -1, off: 0, forward: 1 } },
            { name: 'rotatePalette', type: 'float', default: 0, min: 0, max: 100 },
            { name: 'repeatPalette', type: 'int', default: 1, min: 1, max: 10 },
        ]
    }

    const cases = [
        {
            name: 'classicNoisedeck search-order explicit _id with smooth->cellSmooth and explicit seed',
            src: 'search classicNoisedeck, synth, filter\nseed 7\ncellNoise(scale: rand(10, 80), smooth: rand(0, 100), seed: 1, _id: "c1").write(o0)\nrender(o0)',
            expectKeys: [
                'classicNoisedeck.cellNoise@c1/scale',
                'classicNoisedeck.cellNoise@c1/smooth',
            ]
        },
        {
            name: 'colorMode monoInverse emits split invert(_drawOp) without shifting downstream user invert occurrence',
            src: 'search synth, filter, classicNoisedeck\nseed 7\ncellNoise(scale: rand(10, 80), smooth: rand(0, 50), colorMode: monoInverse, _id: "inv1").invert(mode: pick(0, 1)).write(o0)\nrender(o0)',
            expectKeys: [
                'classicNoisedeck.cellNoise@inv1/scale',
                'classicNoisedeck.cellNoise@inv1/smooth',
                'classicNoisedeck.cellNoise@inv1/seed/inherit',
                'filter.invert@invert_1/mode',
            ]
        },
        {
            name: 'colorMode palette preserves all split palette params and leaves downstream user palette unshifted',
            src: 'search synth, filter, classicNoisedeck\nseed 7\ncellNoise(scale: rand(10, 80), smooth: rand(0, 50), colorMode: palette, palette: pick(netOfGems, barstow), cyclePalette: pick(0, 1, -1), rotatePalette: rand(0, 50), repeatPalette: randInt(1, 5), _id: "c1").palette(offset: rand(0, 50)).write(o0)\nrender(o0)',
            expectKeys: [
                'classicNoisedeck.cellNoise@c1/scale',
                'classicNoisedeck.cellNoise@c1/smooth',
                'classicNoisedeck.cellNoise@c1/palette',
                'classicNoisedeck.cellNoise@c1/cyclePalette',
                'classicNoisedeck.cellNoise@c1/rotatePalette',
                'classicNoisedeck.cellNoise@c1/repeatPalette',
                'classicNoisedeck.cellNoise@c1/seed/inherit',
                'filter.palette@palette_1/offset',
            ]
        },
        {
            name: 'unnamed occurrence, _seed scope, let binding, part/use, and inline surface with palette split',
            src: 'search synth, filter, mixer, classicNoisedeck\nseed 7\npart p {\n  cellNoise(scale: rand(10, 80), colorMode: palette, rotatePalette: rand(0, 50)).write(o4)\n}\nlet c = cellNoise(colorMode: mono)\nc(scale: rand(10, 80)).write(o0)\ncellNoise(scale: rand(10, 80), colorMode: palette, rotatePalette: rand(0, 50)).write(o1)\ncellNoise(scale: rand(10, 80), colorMode: palette, rotatePalette: rand(0, 50), _seed: 9).write(o2)\nnoise(seed: 1).composite(blendTex: cellNoise(scale: rand(10, 80), colorMode: palette, rotatePalette: rand(0, 50)), mix: 50).write(o3)\nuse(p, _id: "u1")\nrender(o0)',
            expectKeys: [
                'let:c/classicNoisedeck.cellNoise@cellNoise_1/scale',
                'let:c/classicNoisedeck.cellNoise@cellNoise_1/seed/inherit',
                'classicNoisedeck.cellNoise@cellNoise_2/scale',
                'classicNoisedeck.cellNoise@cellNoise_2/rotatePalette',
                'classicNoisedeck.cellNoise@cellNoise_2/seed/inherit',
                'classicNoisedeck.cellNoise/scale',
                'classicNoisedeck.cellNoise/rotatePalette',
                'classicNoisedeck.cellNoise/seed/inherit',
                'classicNoisedeck.composite@composite_1/tex/e:classicNoisedeck.cellNoise/scale',
                'classicNoisedeck.composite@composite_1/tex/e:classicNoisedeck.cellNoise/rotatePalette',
                'classicNoisedeck.composite@composite_1/tex/e:classicNoisedeck.cellNoise/seed/inherit',
                'use@u1/classicNoisedeck.cellNoise@cellNoise_1/scale',
                'use@u1/classicNoisedeck.cellNoise@cellNoise_1/rotatePalette',
                'use@u1/classicNoisedeck.cellNoise@cellNoise_1/seed/inherit',
            ]
        },
        {
            name: 'seed-0 rand() without seed directive across split palette',
            src: 'search synth, filter, classicNoisedeck\ncellNoise(smooth: rand(0, 50), colorMode: palette, rotatePalette: rand(0, 50), _id: "z1").write(o0)\nrender(o0)',
            expectKeys: ['classicNoisedeck.cellNoise@z1/smooth', 'classicNoisedeck.cellNoise@z1/rotatePalette']
        },
        {
            name: 'mixed program with both classicNoisedeck/cellNoise and native synth/cell',
            src: 'search synth, filter, classicNoisedeck\nseed 7\ncellNoise(scale: rand(10, 80), smooth: rand(0, 50), colorMode: palette, rotatePalette: rand(0, 50), _id: "classic1").write(o0)\ncell(scale: rand(10, 80), cellSmooth: rand(0, 50), _id: "core1").write(o1)\ncellNoise(scale: rand(10, 80), colorMode: monoInverse).write(o2)\ncell(scale: rand(10, 80)).write(o3)\nrender(o0)',
            expectKeys: [
                'classicNoisedeck.cellNoise@classic1/scale',
                'classicNoisedeck.cellNoise@classic1/smooth',
                'classicNoisedeck.cellNoise@classic1/rotatePalette',
                'synth.cell@core1/scale',
                'synth.cell@core1/cellSmooth',
                'classicNoisedeck.cellNoise@cellNoise_2/scale',
                'synth.cell@cell_2/scale',
            ]
        }
    ]

    registerOp('classicNoisedeck.cellNoise', preMergeClassicCellNoise)
    registerStarterOps(['classicNoisedeck.cellNoise'])
    const beforeEntries = MIGRATION_ENTRIES.filter(e => e.revision < 9)
    const beforeByName = new Map()
    try {
        for (const item of cases) {
            beforeByName.set(item.name, drawsOf(item.src, { migrationEntries: beforeEntries }))
        }
    } finally {
        delete ops['classicNoisedeck.cellNoise']
    }

    for (const item of cases) {
        const before = beforeByName.get(item.name)
        const migrated = migrate(item.src)
        assert.equal(migrated.changed, true, item.name)
        assert.ok(migrated.source.includes('_drawOp: "classicNoisedeck.cellNoise"'), `${item.name}: emits _drawOp`)
        const after = drawsOf(migrated.source)
        assert.deepEqual(after.map, before.map, `${item.name}: migrated keyed draws match pre-merge`)
        for (const key of item.expectKeys) {
            assert.ok(Object.hasOwn(after.map, key), `${item.name}: missing ${key} in ${JSON.stringify(Object.keys(after.map))}`)
        }
        const saved = unparse(after.compiled, {}, { getEffectDef: getEffect })
        const reparsed = drawsOf(saved)
        assert.deepEqual(reparsed.map, before.map, `${item.name}: saved/unparsed keyed draws match pre-merge`)
    }

    // Non-seeded classic cellNoise migration does not emit _drawOp on primary or split steps.
    const plainMigrated = migrate('search synth, filter, classicNoisedeck\ncellNoise(scale: 40, colorMode: palette, palette: barstow).write(o0)\ncellNoise(colorMode: monoInverse).write(o1)\nrender(o0)')
    assert.equal(plainMigrated.changed, true)
    assert.ok(!plainMigrated.source.includes('_drawOp'))
})

test('getBlockCategoryType isolates Object.prototype, migration-entries helpers guard null/malformed entries, and createNoisemakerPipeline validates canvas/options', async () => {
    // 1. getBlockCategoryType ignores inherited Object.prototype keys while keeping own mappings
    for (const protoKey of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
        assert.equal(getBlockCategoryType(protoKey), DEFAULT_BLOCK_CATEGORY_TYPE, `proto key ${protoKey}`)
    }
    assert.equal(getBlockCategoryType('Synths'), 'synth')
    assert.equal(getBlockCategoryType('Mixers'), 'mixer')
    assert.equal(getBlockCategoryType('Post'), 'post')

    // 2. migration-entries helpers handle null/non-array entries, null elements, and missing/non-finite revisions
    assert.equal(revisionOf(null), 0)
    assert.equal(revisionOf(undefined), 0)
    assert.equal(revisionOf('bad'), 0)
    assert.equal(revisionOf([null, undefined, {}, { revision: NaN }, { revision: Infinity }, { revision: '2' }]), 0)
    assert.equal(revisionOf([null, { revision: NaN }, { revision: 3 }, { revision: 5 }]), 5)

    for (const badEntries of [null, 'bad', [null, undefined, 42]]) {
        assert.equal(drawKeyEffectName('synth.noise', badEntries), 'synth.noise')
        assert.equal(drawKeyParamName('synth.noise', 'scaleX', badEntries), 'scaleX')
        assert.equal(isMergeOrRenameOrigin('a', 'b', badEntries), false)
        assert.equal(isValidSplitOrigin('a', 'b', badEntries), false)
        assert.equal(isValidDrawOrigin('a', 'b', badEntries), false)
        assert.equal(drawKeySplitParamName('a', 'b', 'c', badEntries), 'c')
    }

    // Valid entries mixed with null entries still resolve cleanly
    const mixedEntries = [
        null,
        { revision: 2, kind: 'renameEffect', from: 'old.a', to: 'new.a' },
        { revision: 2, kind: 'splitParam', fromOp: 'old.a', fromParam: 'oldP', toOp: 'new.b', toParam: 'newP' }
    ]
    assert.equal(drawKeyEffectName('new.a', mixedEntries), 'old.a')
    assert.equal(isMergeOrRenameOrigin('old.a', 'new.a', mixedEntries), true)
    assert.equal(isValidSplitOrigin('old.a', 'new.b', mixedEntries), true)
    assert.equal(drawKeySplitParamName('old.a', 'new.b', 'newP', mixedEntries), 'oldP')

    // 3. createNoisemakerPipeline validates canvas explicitly and normalizes null options
    for (const badCanvas of [null, undefined, 'canvas', 123]) {
        await assert.rejects(
            () => createNoisemakerPipeline(badCanvas, '', null),
            { name: 'TypeError', message: /createNoisemakerPipeline: canvas/ }
        )
    }
    let nullOptsErr = null
    try {
        await createNoisemakerPipeline({ width: 1, height: 1 }, '', null)
    } catch (err) {
        nullOptsErr = err
    }
    if (nullOptsErr) {
        assert.ok(!/preferWebGPU/.test(nullOptsErr.message),
            `createNoisemakerPipeline with null options must not crash reading preferWebGPU: ${nullOptsErr.message}`)
    }
})

test('disabled classic split steps compile as skipped, keep downstream steps active, and preserve draw keys across unparse (GAP-396)', () => {
    // 1. Exact migration 1 dual-synth case from GAP-396 compiles with zero diagnostics and leaves only bloom and fxaa active on o1.
    const dualSynthDsl = [
        'search synth, filter, mixer, classicNoisedeck',
        'migration 1',
        'from(classicNoisedeck, noise(seed: 1, colorMode: hsv)).write(o0)',
        'from(classicNoisedeck, noise(seed: 2, colorMode: hsv, refractAmt: 33, _skip: true)).coalesce(tex: read(o0), _skip: true).bloom().effects(_skip: true).effects(_skip: true).fxaa().write(o1)',
        'render(o1)'
    ].join('\n')
    const dualMigrated = migrate(dualSynthDsl)
    assert.equal(dualMigrated.changed, true)
    const dualCompiled = drawsOf(dualMigrated.source).compiled
    const o1Plan = dualCompiled.plans.find(p => p.write?.name === 'o1')
    assert.ok(o1Plan, 'expected o1 plan')
    assert.deepEqual(
        o1Plan.chain.filter(step => !step.builtin).map(step => [step.op, step.args?._skip === true]),
        [
            ['synth.noise', true],
            ['filter.refract', true],
            ['mixer.coalesce', true],
            ['filter.bloom', false],
            ['classicNoisedeck.effects', true],
            ['classicNoisedeck.effects', true],
            ['filter.fxaa', false],
        ]
    )
    const dualSaved = unparse(dualCompiled, {}, { getEffectDef: getEffect })
    const dualReparsed = drawsOf(dualSaved).compiled.plans.find(p => p.write?.name === 'o1')
    assert.deepEqual(
        dualReparsed.chain.filter(step => !step.builtin).map(step => [step.op, step.args?._skip === true]),
        [
            ['synth.noise', true],
            ['filter.refract', true],
            ['mixer.coalesce', true],
            ['filter.bloom', false],
            ['classicNoisedeck.effects', true],
            ['classicNoisedeck.effects', true],
            ['filter.fxaa', false],
        ]
    )

    // 2. Seeded disabled classic noise, shapes, and cellNoise keep every split step skipped, downstream steps active, and draw keys intact across unparse.
    const splitCases = [
        {
            name: 'disabled classic noise with refract, kaleido, palette + active downstream filters',
            src: 'search synth, filter, classicNoisedeck\nseed 7\nfrom(classicNoisedeck, noise(xScale: rand(10, 80), refractAmt: rand(5, 40), kaleido: randInt(2, 8), colorMode: palette, rotatePalette: rand(0, 50), _skip: true, _id: "dn1")).refract(amount: rand(5, 40)).bloom().write(o0)\nrender(o0)',
            expectedSkips: [
                ['synth.noise', true],
                ['filter.refract', true],
                ['filter.kaleido', true],
                ['filter.palette', true],
                ['filter.refract', false],
                ['filter.bloom', false],
            ],
            expectKeys: [
                'classicNoisedeck.noise@dn1/xScale',
                'classicNoisedeck.noise@dn1/refractAmt',
                'classicNoisedeck.noise@dn1/kaleido',
                'classicNoisedeck.noise@dn1/rotatePalette',
                'classicNoisedeck.refract@refract_1/amount',
            ],
        },
        {
            name: 'disabled classic shapes with split palette + active downstream palette',
            src: 'search synth, filter, classicNoisedeck\nseed 7\nshapes(loopAScale: rand(5, 80), palette: netOfGems, rotatePalette: rand(0, 50), _skip: true, _id: "ds1").palette(offset: rand(0, 50)).write(o0)\nrender(o0)',
            expectedSkips: [
                ['synth.shape', true],
                ['filter.palette', true],
                ['filter.palette', false],
            ],
            expectKeys: [
                'classicNoisedeck.shapes@ds1/loopAScale',
                'classicNoisedeck.shapes@ds1/rotatePalette',
                'filter.palette@palette_1/offset',
            ],
        },
        {
            name: 'disabled classic cellNoise monoInverse with split invert + active downstream invert',
            src: 'search synth, filter, classicNoisedeck\nseed 7\ncellNoise(scale: rand(10, 80), colorMode: monoInverse, _skip: true, _id: "dc1").invert(mode: pick(0, 1)).write(o0)\nrender(o0)',
            expectedSkips: [
                ['synth.cell', true],
                ['filter.invert', true],
                ['filter.invert', false],
            ],
            expectKeys: [
                'classicNoisedeck.cellNoise@dc1/scale',
                'filter.invert@invert_1/mode',
            ],
        },
        {
            name: 'disabled classic cellNoise palette without filter in search (from(filter, ...))',
            src: 'search classicNoisedeck\nseed 7\ncellNoise(scale: rand(10, 80), colorMode: palette, rotatePalette: rand(0, 50), _skip: true, _id: "dc2").write(o0)\nrender(o0)',
            expectedSkips: [
                ['synth.cell', true],
                ['filter.palette', true],
            ],
            expectKeys: [
                'classicNoisedeck.cellNoise@dc2/scale',
                'classicNoisedeck.cellNoise@dc2/rotatePalette',
            ],
        },
    ]

    for (const item of splitCases) {
        const migrated = migrate(item.src)
        assert.equal(migrated.changed, true, item.name)
        const after = drawsOf(migrated.source)
        const o0Plan = after.compiled.plans.find(p => p.write?.name === 'o0')
        assert.ok(o0Plan, `${item.name}: expected o0 plan`)
        assert.deepEqual(
            o0Plan.chain.filter(step => !step.builtin).map(step => [step.op, step.args?._skip === true]),
            item.expectedSkips,
            `${item.name}: compiled skip flags`
        )
        for (const key of item.expectKeys) {
            assert.ok(Object.hasOwn(after.map, key), `${item.name}: missing draw key ${key}`)
        }
        const saved = unparse(after.compiled, {}, { getEffectDef: getEffect })
        const reparsed = drawsOf(saved)
        assert.deepEqual(reparsed.map, after.map, `${item.name}: unparsed draw keys match`)
        assert.deepEqual(
            reparsed.compiled.plans.find(p => p.write?.name === 'o0').chain.filter(step => !step.builtin).map(step => [step.op, step.args?._skip === true]),
            item.expectedSkips,
            `${item.name}: unparsed skip flags preserved`
        )
    }
})

test('GAP-823: validate requires own migrationEntries option property', () => {
    const customEntries = [{
        revision: 9999,
        kind: 'renameEffect',
        from: 'synth.gap823Old',
        to: 'synth.noise',
    }]
    const src = 'search synth\nseed 42\nnoise().write(o0)'
    const base = drawsOf(src)
    const inh = drawsOf(src, Object.create({ migrationEntries: customEntries }))
    const shadowed = drawsOf(src, Object.assign(Object.create({ migrationEntries: customEntries }), { migrationEntries: undefined }))
    const own = drawsOf(src, { migrationEntries: customEntries })
    assert.notDeepEqual(own.map, base.map, 'own custom migrationEntries should rename draw keys')
    assert.deepEqual(inh.map, base.map, 'inherited migrationEntries must be ignored')
    assert.deepEqual(shadowed.map, base.map, 'own undefined migrationEntries must shadow prototype')
})
