import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compile, compileGraph, getEffect, mergeIntoEnums, migrate, stdEnums, unparse } from '../src/index.js'
import { drawU32, randFrom } from '../src/lang/draws.js'
import { setProgramSeed } from '../src/lang/seeding.js'

mergeIntoEnums(stdEnums)
await registerCatalogEffect(fileURLToPath(new URL('../../', import.meta.url)), 'vj/tessera', true)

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

test('a migrated VJ draw follows the saved program seed using the original argument key', () => {
    checkDraws()
})

test('a migrated VJ draw keeps its local seed across program seed edits and saves', () => {
    checkDraws(0)
    checkDraws(4294967295)
})
