import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { ProgramState } from '../../demo/shaders/lib/program-state.js'
import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compile, compileGraph, getEffect, mergeIntoEnums, replaceEffect, stdEnums, unparse } from '../src/index.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
for (const id of ['synth/noise', 'synth/solid', 'synth3d/noise3d']) {
    await registerCatalogEffect(root, id, true)
}
for (const id of ['filter/feedback', 'filter/blur', 'mixer/blendMode', 'render/render3d']) {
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

test('ProgramState preserves color channels through undo, redo, filter replacement and reload', () => {
    for (const [body, color] of [
        ['solid(color: vec3(0.1, 0.2, 0.3))', [0.1, 0.2, 0.3]],
        ['solid([0.1, 0.2, 0.3])', [0.1, 0.2, 0.3]],
        ['let c = vec4(0.1, 0.2, 0.3, 0.45)\nlet s = solid(color: c)\ns()', [0.1, 0.2, 0.3, 0.45]],
    ]) {
        const source = 'search synth, filter\n' + body + '.feedback().write(o0)\n' +
            'noise(speed: osc(min: 1, max: 8)).write(o1)\nrender(o0)'
        const state = new ProgramState({ renderer: { currentDsl: source, enums: stdEnums } })
        state.fromDsl(source)
        const undo = state.serialize()
        state.setValue('step_0', 'alpha', 0.65)
        const redo = state.serialize()
        state.deserialize(undo)
        assert.deepEqual(compile(state.toDsl()).plans[0].chain[0].args, { color, alpha: 1 })
        state.deserialize(redo)
        const restored = compile(state.toDsl())
        assert.deepEqual(restored.plans[0].chain[0].args, { color, alpha: 0.65 })
        const replacement = replaceEffect(restored, restored.plans[0].chain[1].temp, 'filter.blur', { radiusX: 7 })
        assert.ok(replacement.success, replacement.error)
        const saved = unparse(replacement.program, {}, { getEffectDef: getEffect })
        const reloaded = compile(saved)
        assert.deepEqual(reloaded.diagnostics, [], saved)
        assert.deepEqual(reloaded.plans[0].chain[0].args, { color, alpha: 0.65 })
        assert.equal(reloaded.plans[0].chain[1].op, 'filter.blur')
        assert.equal(reloaded.plans[0].chain[1].args.radiusX, 7)
        assert.match(saved, /noise\(speed: osc\(/)
        assert.equal(compileGraph(saved).renderSurface, 'o0')
    }
})

test('saving an authored color vector preserves its channels when editing another parameter', () => {
    for (const [argument, color] of [
        ['color: vec3(0.1, 0.2, 0.3)', [0.1, 0.2, 0.3]],
        ['vec4(0.11, 0.17, 0.32, 0.47)', [0.11, 0.17, 0.32, 0.47]],
    ]) {
        const solid = (args) => 'search synth\nsolid(' + args + ').write(o0)\nrender(o0)'
        const source = solid(argument)
        const program = compile(source)
        const edited = unparse(program, { 0: { color: color.slice(), alpha: 0.65 } }, { getEffectDef: getEffect })
        assert.deepEqual(compile(edited).plans[0].chain[0].args, { color, alpha: 0.65 })
        assert.deepEqual(compileGraph(edited).passes, compileGraph(solid(argument + ', alpha: 0.65')).passes)
        assert.equal(save(edited), edited)
        roundTrip(source)
        const recolored = unparse(program, { 0: { color: [1, 0, 0] } }, { getEffectDef: getEffect })
        assert.match(recolored, /color: #ff0000/)
    }
})

test('expanding a let keeps its numeric color vector unless the color was edited', () => {
    for (const [argument, color] of [
        ['color: vec3(0.1, 0.2, 0.3)', [0.1, 0.2, 0.3]],
        ['vec4(0.11, 0.17, 0.32, 0.47)', [0.11, 0.17, 0.32, 0.47]],
    ]) {
        const source = 'search synth, filter\nlet s = solid(' + argument + ')\ns().feedback().write(o0)\nrender(o0)'
        const program = compile(source)
        const edited = unparse(program, { 0: { alpha: 0.65 } }, { getEffectDef: getEffect })
        assert.deepEqual(compile(edited).plans[0].chain[0].args, { color, alpha: 0.65 })
        assert.equal(save(edited), edited)
        roundTrip(source)
        const recolored = unparse(program, { 0: { color: [1, 0, 0] } }, { getEffectDef: getEffect })
        assert.match(recolored, /solid\(color: #ff0000\)/)
    }
})

test('an effect let captures its named and positional color references before rebinding', () => {
    for (const [argument, color] of [
        ['color: tint', [0.1, 0.2, 0.3]],
        ['tint', [0.123456789, 0.2, 0.3, 0.45]],
    ]) {
        const source = [
            'search synth',
            `let c = vec${color.length}(${color.join(', ')})`,
            'let tint = c',
            `let s = solid(${argument})`,
            'let tint = vec3(1, 1, 1)',
            's().write(o0)',
            'render(o0)',
        ].join('\n')
        const program = compile(source)
        const edited = unparse(program, { 0: { alpha: 0.65 } }, { getEffectDef: getEffect })
        assert.deepEqual(compile(edited).plans[0].chain[0].args, { color, alpha: 0.65 })
        roundTrip(source)
        program.plans[0].chain[0].args.color[0] = 1
        const recolored = unparse(program, {}, { getEffectDef: getEffect })
        assert.match(recolored, /solid\(color: #ff/)
    }
})

test('a partial call inherits the vector from its original binding after shadowing', () => {
    roundTrip([
        'search synth',
        'let s = solid(vec3(0.1, 0.2, 0.3))',
        'let t = s(alpha: 0.75)',
        'let s = solid(#112233)',
        't().write(o0)',
        'render(o0)',
    ].join('\n'))
})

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
