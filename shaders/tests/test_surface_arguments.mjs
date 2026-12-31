import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compile, mergeIntoEnums, registerStarterOps, stdEnums } from '../src/index.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
await registerCatalogEffect(root, 'synth/noise', true)
await registerCatalogEffect(root, 'synth3d/cellularAutomata3d', true)
await registerCatalogEffect(root, 'filter/blur')
await registerCatalogEffect(root, 'mixer/blendMode')
// Match the renderer's registration of the bare starter alongside synth.noise.
registerStarterOps(['noise'])

function program(body) {
    return compile('search synth, synth3d, filter, mixer\nseed 7\n' + body + '\nrender(o0)')
}

test('names starting with surface references survive comments in a noise call', () => {
    const result = program([
        'let o0_scale = 3',
        'let vol0_seed = 13',
        'let geo1_mix = 2',
        'noise(/* width */ scaleX: o0_scale, // variation',
        '    seed: vol0_seed, speed: geo1_mix, /* end */).blur(/* defaults */).write(o0)'
    ].join('\n'))
    assert.deepEqual(result.diagnostics, [])
    assert.deepEqual(result.plans[0].chain.map(step => step.op), ['synth.noise', 'filter.blur', '_write'])
    const { scaleX, seed, speed } = result.plans[0].chain[0].args
    assert.deepEqual(scaleX, { _varRef: 'o0_scale', value: 3 })
    assert.deepEqual(seed, { _varRef: 'vol0_seed', value: 13 })
    assert.deepEqual(speed, { _varRef: 'geo1_mix', value: 2 })
})

test('a saved starter chain is a valid texture but cannot serve as a condition', () => {
    const saved = 'let a = noise().blur()\n'
    const texture = program(saved + 'noise().blendMode(blendTex: a).write(o0)')
    assert.deepEqual(texture.diagnostics, [])
    const steps = texture.plans.flatMap(plan => plan.chain)
    const blur = steps.find(step => step.op === 'filter.blur')
    const blend = steps.find(step => step.op === 'mixer.blendMode')
    assert.deepEqual(blend.args.blendTex, { kind: 'temp', index: blur.temp })

    const condition = program(saved + 'if (a) { noise().write(o0) }')
    assert.deepEqual(condition.diagnostics.map(d => [d.code, d.severity, d.identifier, d.location]), [
        ['S006', 'error', 'noise', { line: 3, column: 9 }]
    ])
})

test('a read can supply a texture directly but cannot start a texture argument chain', () => {
    const direct = program('noise().blendMode(blendTex: read(o1)).write(o0)')
    assert.deepEqual(direct.diagnostics, [])
    assert.deepEqual(direct.plans[0].chain[1].args.blendTex, { kind: 'output', name: 'o1' })

    const chained = program('noise().blendMode(blendTex: read(o1).blur()).write(o0)')
    assert.deepEqual(chained.diagnostics.map(d => [d.code, d.severity, d.location]), [
        ['S001', 'error', { line: 3, column: 29 }]
    ])
    assert.match(chained.diagnostics[0].message, /'blendTex'.*only effect calls/)
    assert.equal(chained.plans[0].chain[1].args.blendTex, null)
})

test('random _skip in a saved texture reports both the binding and the effect', () => {
    const output = '\nnoise().blendMode(blendTex: mask).write(o0)'
    const fixed = program('let mask = noise(_skip: false)' + output)
    assert.deepEqual(fixed.diagnostics, [])
    const random = program('let mask = noise(_skip: chance(0.5))' + output)
    assert.deepEqual(random.diagnostics.map(d => [d.code, d.severity, d.identifier]), [
        ['S013', 'error', 'mask'],
        ['S013', 'error', 'noise']
    ])
    assert.match(random.diagnostics[0].message, /effect held by a let/)
    assert.match(random.diagnostics[1].message, /cannot set _skip/)
    assert.deepEqual(random.diagnostics[1].location, { line: 3, column: 12 })
})

test('a part accepts a literal seed and rejects a random seed at its use site', () => {
    const part = 'part p { noise().write(o0) }\n'
    assert.deepEqual(program(part + 'use(p, _seed: 3)').diagnostics, [])
    const result = program(part + 'use(p, _seed: randInt(1, 5))')
    assert.deepEqual(result.diagnostics.map(d => [d.code, d.severity, d.location]), [
        ['S013', 'error', { line: 4, column: 1 }]
    ])
    assert.match(result.diagnostics[0].message, /A random call cannot set _seed: it must be a literal/)
})

for (const [key, read, message, expected] of [
    ['seedVol', 'read3d(vol1, _skip: chance(0.5))', /cannot set _skip/, { kind: 'vol', name: 'vol1' }],
    ['seedGeo', 'read3d(geo1, _skip: chance(0.5))', /cannot set _skip/, { kind: 'geo', name: 'geo1' }],
    ['seedVol', 'read3d(pick(vol1, vol2))', /cannot choose a surface/, { kind: 'vol', name: 'none' }],
    ['seedGeo', 'read3d(pick(geo1, geo2))', /cannot choose a surface/, { kind: 'geo', name: 'none' }]
]) {
    test(`cellularAutomata3d reports S013 for ${key}: ${read}`, () => {
        const result = program(`cellularAutomata3d(${key}: ${read}).write3d(vol0, geo0)`)
        assert.deepEqual(result.diagnostics.map(d => [d.code, d.severity, d.location]), [
            ['S013', 'error', { line: 3, column: 29 }]
        ])
        assert.match(result.diagnostics[0].message, message)
        assert.deepEqual(result.plans[0].chain[0].args[key], expected)
    })
}
