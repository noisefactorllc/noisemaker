import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compile, compileGraph, getEffect, mergeIntoEnums, migrate, stdEnums, unparse } from '../src/index.js'
import { drawU32, randFrom } from '../src/lang/draws.js'
import { setProgramSeed } from '../src/lang/seeding.js'

mergeIntoEnums(stdEnums)
await registerCatalogEffect(fileURLToPath(new URL('../../', import.meta.url)), 'vj/tessera', true)

await registerCatalogEffect(fileURLToPath(new URL('../../', import.meta.url)), 'tiles/abaloneSteps', true)

await registerCatalogEffect(fileURLToPath(new URL('../../', import.meta.url)), 'vj/endlessPrint', true)
await registerCatalogEffect(fileURLToPath(new URL('../../', import.meta.url)), 'synth/noise', true)

function checkDraws(elementSeed) {
    const local = elementSeed === undefined ? '' : '_seed: ' + elementSeed + ', '
    const source = [
        'search vj',
        'migration 11',
        'seed 7',
        'tessera(_id: "tile", ' + local + 'backdrop: rand(0.1, 0.9), glow: rand(0.8, 0.2)).write(o0)',
        'render(o0)',
    ].join('\n')
    const migrated = migrate(source)
    assert.match(migrated.source, /bgAlpha: rand/)
    assert.equal(migrate(migrated.source).changed, false)
    const program = compile(migrated.source)
    assert.deepEqual(program.diagnostics, [])
    assert.equal(program.seed, 7)

    // Revision 12 renamed the argument to bgAlpha, but the draw still belongs to backdrop.
    const key = elementSeed === undefined ? 'vj.tessera@tile' : 'vj.tessera'
    for (const seed of [7, 0, 4294967295]) {
        setProgramSeed(program, seed)
        const saved = unparse(program, {}, { getEffectDef: getEffect })
        const restored = compile(saved)
        assert.deepEqual(restored.diagnostics, [])
        assert.equal(restored.seed, seed)
        assert.equal(restored.plans[0].chain[0].args._seed, elementSeed)
        assert.equal(unparse(restored, {}, { getEffectDef: getEffect }), saved)

        const graph = compileGraph(saved)
        const { bgAlpha, glow } = graph.passes[0].uniforms
        const effective = elementSeed ?? seed
        assert.equal(bgAlpha, randFrom(drawU32(effective, key + '/backdrop'), 0.1, 0.9))
        assert.equal(glow, randFrom(drawU32(effective, key + '/glow'), 0.8, 0.2))
        assert.ok(bgAlpha >= 0.1 && bgAlpha <= 0.9)
        assert.ok(glow >= 0.2 && glow <= 0.8)
        if (seed === 7) assert.deepEqual(graph.passes, compileGraph(migrated.source).passes)
    }
}

test('migration removes retired inputs from chained calls of bare and partial effects', () => {
    for (const [binding, call, expected] of [
        ['let t = endlessPrint', 't(bass: 0.25, glow: 0.3)', 't(glow: 0.3)'],
        ['let t = endlessPrint(glow: 0.3)', 't(bass: 0.25)', 't()'],
        ['let t = endlessPrint\nlet f = t', 'f(glow: 0.3, bass: 0.25)', 'f(glow: 0.3)'],
    ]) {
        const source = [
            'search synth, vj',
            'migration 11',
            binding,
            'noise().' + call + '.write(o0)',
            'render(o0)',
        ].join('\n')
        const migrated = migrate(source)
        assert.equal(migrated.source, source.replace('migration 11', 'migration 12').replace(call, expected))
        assert.deepEqual(compile(migrated.source).diagnostics, [])
        assert.equal(compileGraph(migrated.source).passes.find(pass => pass.effectKey === 'vj.endlessPrint').uniforms.glow, 0.3)
        assert.equal(migrate(migrated.source).changed, false)
    }
})

test('a value sharing a catalog name leaves both head and chained effect calls visible', () => {
    for (const value of ['0.5', '#aabbcc', 'osc()', '[1, 2]', 'o1', 'vj.endlessPrint', 'endlessPrint()']) {
        for (const prefix of ['', 'noise().']) {
            const source = [
                'search synth, vj',
                'migration 11',
                'let endlessPrint = ' + value,
                prefix + 'endlessPrint(bass: 0.25, glow: 0.3).write(o0)',
                'render(o0)',
            ].join('\n')
            const migrated = migrate(source)
            assert.equal(migrated.source, source.replace('migration 11', 'migration 12').replace('bass: 0.25, ', ''))
            assert.deepEqual(compile(migrated.source).diagnostics, [])
            assert.equal(migrated.report.filter(item => item.input === 'bass').length, 1)
        }
    }
})

test('a numeric alias sharing a tile name does not hide a turn conversion', () => {
    const source = [
        'search synth, tiles',
        'migration 11',
        'let n = 0.5',
        'let abaloneSteps = n',
        'abaloneSteps(1, 0.25).write(o1)',
        'noise().abaloneSteps(1, 0.25).write(o0)',
        'render(o0)',
    ].join('\n')
    const migrated = migrate(source)
    assert.equal(migrated.source, source.replace('migration 11', 'migration 12').replaceAll('0.25', '90'))
    assert.deepEqual(compile(migrated.source).diagnostics, [])
})

test('a chained alias shadowing a collection effect migrates only the bound inputs', () => {
    const source = [
        'search synth, vj, tiles',
        'migration 11',
        'let endlessPrint = abaloneSteps',
        'noise().endlessPrint(2, 0.25, 0.125).write(o0)',
        'render(o0)',
    ].join('\n')
    const migrated = migrate(source)
    assert.equal(migrated.source, source.replace('migration 11', 'migration 12').replace('0.25', '90'))
    assert.deepEqual(compile(migrated.source).diagnostics, [])
    const tile = compileGraph(migrated.source).passes.find(pass => pass.effectKey === 'tiles.abaloneSteps')
    assert.equal(tile.uniforms.rotation, 90)
    assert.equal(tile.uniforms.phase, 0.125)
})

test('bare effect aliases migrate saved arguments at each call and partial binding', () => {
    const source = [
        'search vj',
        'migration 11',
        'seed 7',
        'let base = tessera',
        'let tile = base',
        'let fixed = tile(backdrop: 0.25)',
        'fixed().write(o1)',
        'base(_id: "draw", backdrop: rand(0.1, 0.9)).write(o0)',
        'render(o0)',
    ].join('\n')
    const migrated = migrate(source)
    assert.deepEqual(migrated.report.map(item => item.line).sort(), [6, 8])
    assert.equal(migrate(migrated.source).changed, false)
    assert.deepEqual(compile(migrated.source).diagnostics, [])
    const expected = source.replace('migration 11', 'migration 12').replaceAll('backdrop:', 'bgAlpha:')
    assert.equal(migrated.source, expected)
    const passes = compileGraph(migrated.source).passes
    assert.equal(passes[0].uniforms.bgAlpha, 0.25)
    assert.equal(passes.findLast(pass => pass.effectKey === 'vj.tessera').uniforms.bgAlpha, randFrom(drawU32(7, 'vj.tessera@draw/backdrop'), 0.1, 0.9))
})

test('a bare tile binding converts turns at its calls and respects shadowing', () => {
    const source = [
        'search tiles, vj',
        'migration 11',
        'let pattern = abaloneSteps',
        'pattern(angle: 0.25).write(o1)',
        'let pattern = tessera',
        'pattern(hue: 0.5).write(o0)',
        'render(o0)',
    ].join('\n')
    const migrated = migrate(source)
    assert.equal(migrated.source, source.replace('migration 11', 'migration 12').replace('angle: 0.25', 'rotation: 90'))
    assert.deepEqual(compile(migrated.source).diagnostics, [])
    assert.equal(compileGraph(migrated.source).passes[0].uniforms.rotation, 90)
})

test('a migrated VJ draw follows the saved program seed using the original argument key', () => {
    checkDraws()
})

test('a migrated VJ draw keeps its local seed across program seed edits and saves', () => {
    checkDraws(0)
    checkDraws(4294967295)
})
