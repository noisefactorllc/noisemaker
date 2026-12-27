import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compile, compileGraph, getEffect, mergeIntoEnums, stdEnums, unparse } from '../src/index.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
for (const id of ['synth/noise', 'synth/solid', 'synth3d/noise3d']) {
    await registerCatalogEffect(root, id, true)
}
for (const id of ['filter/feedback', 'mixer/blendMode', 'render/render3d']) {
    await registerCatalogEffect(root, id)
}

function save(source) {
    const program = compile(source)
    assert.deepEqual(program.diagnostics, [], source)
    return unparse(program, {}, { getEffectDef: getEffect })
}

function roundTrip(source) {
    const saved = save(source)
    const before = compileGraph(source)
    const after = compileGraph(saved)
    assert.deepEqual(after.passes, before.passes)
    assert.deepEqual(after.elementKeys, before.elementKeys)
    assert.equal(after.renderSurface, before.renderSurface)
    assert.equal(save(saved), saved)
    return saved
}

test('saving preserves skipped starters in a chain and as a blend texture', () => {
    for (const body of [
        'noise().noise3d(volumeSize: x16, _skip: true)',
        'noise3d(volumeSize: x16).solid(_skip: true).render3d()',
        'noise().blendMode(blendTex: solid(_skip: true))',
        'let t = solid(_skip: true)\nnoise().blendMode(blendTex: t)',
    ]) {
        const saved = roundTrip('search synth, synth3d, render, mixer\n' + body + '.write(o0)\nrender(o0)')
        assert.match(saved, /_skip: true/)
    }
})

test('saving a partial blend after rebinding preserves its seeded texture draw', () => {
    for (const binding of ['let d = blendMode(blendTex: c)', 'let t = c\nlet d = blendMode(blendTex: t)']) {
        roundTrip([
            'search synth, mixer',
            'seed 7',
            'let a = noise().noise()',
            'let c = a()',
            'let a = noise',
            binding,
            'solid().d().write(o0)',
            'render(o0)',
        ].join('\n'))
    }
})

test('saving a let-bound texture preserves both feedback state keys', () => {
    roundTrip([
        'search synth, filter, mixer',
        'let t = noise().feedback(_id: "x").feedback(_id: "y")',
        'noise().blendMode(blendTex: t).write(o0)',
        'render(o0)',
    ].join('\n'))
})
