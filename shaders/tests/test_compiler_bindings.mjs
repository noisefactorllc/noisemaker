import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compile, compileGraph, expand, mergeIntoEnums, stdEnums } from '../src/index.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
await registerCatalogEffect(root, 'synth/noise', true)
await registerCatalogEffect(root, 'filter/blur')
await registerCatalogEffect(root, 'filter/feedback')
await registerCatalogEffect(root, 'filter/convolutionFeedback')
await registerCatalogEffect(root, 'synth/solid', true)
await registerCatalogEffect(root, 'mixer/blendMode')

test('inline and final blits keep the feedback target kind', () => {
    const compiled = compile('search synth\nnoise().write(o0)\nrender(o0)')
    const write = { kind: 'feedback', name: 'f1' }
    const read = { op: '_read', builtin: true, args: { tex: { kind: 'output', name: 'o1' } }, temp: 0 }
    const inline = { op: '_write', builtin: true, args: { tex: write }, temp: 1 }
    for (const chain of [[read], [read, inline]]) {
        const graph = expand({ ...compiled, plans: [{ chain, write }] })
        assert.deepEqual(graph.errors, [])
        assert.deepEqual(graph.passes.map(pass => pass.outputs.color), ['feedback_f1'])
    }
})

test('direct string surface arguments bind inputs without leaking into uniforms', () => {
    const compiled = compile('search synth, mixer\nnoise().blendMode(blendTex: o1).write(o0)\nrender(o0)')
    compiled.plans[0].chain[1].args.blendTex = 'o1'
    const graph = expand(compiled)
    assert.deepEqual(graph.errors, [])
    const pass = graph.passes.find(p => p.effectFunc === 'blendMode')
    assert.equal(pass.inputs.tex, 'global_o1')
    assert.ok(graph.passes.every(p => !Object.values(p.uniforms).includes('o1')))
})

test('plan writes ignore inherited or malformed names for feedback and direct output', () => {
    const compiled = compile('search synth, filter\nnoise().convolutionFeedback().write(o2)\nrender(o2)')
    const [plan] = compiled.plans
    // Exercise the direct output path without a trailing inline write.
    const chain = plan.chain.slice(0, -1)
    const check = (target, read, output) => {
        const { passes, errors } = expand({ ...compiled, plans: [Object.assign(target, { chain })] })
        assert.deepEqual(errors, [])
        assert.equal(passes[1].inputs.inputTex, read)
        assert.equal(passes.at(-1).outputs.fragColor, output)
    }
    for (const write of [plan.write, 'o2', Object.assign(Object.create({ kind: 'feedback' }), { name: 'o2' })]) {
        check({ write }, 'global_o2', 'global_o2')
    }
    for (const write of [Object.create(plan.write), { name: 42 }, { name: Symbol('o2') }, 'none']) {
        check({ write }, 'node_0_out', 'node_1_out')
    }
    check(Object.create({ write: plan.write }), 'node_0_out', 'node_1_out')
})

function checkFeedback(program, expected) {
    const graph = compileGraph('search synth, filter, mixer\n' + program + '\nrender(o0)')
    const passes = graph.passes.filter(p => p.effectFunc === 'feedback')
    const reads = passes.filter(p => p.program.endsWith('_feedback'))
    const writes = passes.filter(p => p.program.endsWith('_copy'))
    assert.deepEqual(reads.map(p => p.inputs.selfTex), expected)
    assert.deepEqual(writes.map(p => p.outputs.fragColor), expected)
    assert.deepEqual(writes.map(p => p.inputs.inputTex), reads.map(p => p.outputs.fragColor))
    return graph.elementKeys
}

test('labelled feedback keeps its texture when a chain and a blur are inserted', () => {
    const hero = 'id_hero@filter.feedback__selfTex'
    const initial = checkFeedback('noise().feedback(_id: "hero").write(o0)', [hero])
    const edited = checkFeedback('noise().write(o1)\nnoise().blur().feedback(_id: "hero").write(o0)', [hero])
    assert.equal(initial.hero.state._selfTex, hero)
    assert.equal(edited.hero.state._selfTex, hero)
})

test('unlabelled feedback follows its node after the same edit', () => {
    checkFeedback('noise().feedback().write(o0)', ['node_1__selfTex'])
    checkFeedback('noise().write(o1)\nnoise().blur().feedback().write(o0)', ['node_4__selfTex'])
})

test('two feedback labels bind separate read and copy targets', () => {
    const keys = checkFeedback(
        'noise().feedback(_id: "other").write(o1)\nnoise().blur().feedback(_id: "hero").write(o0)',
        ['id_other@filter.feedback__selfTex', 'id_hero@filter.feedback__selfTex']
    )
    assert.equal(keys.other.state._selfTex, 'id_other@filter.feedback__selfTex')
    assert.equal(keys.hero.state._selfTex, 'id_hero@filter.feedback__selfTex')
})

test('a first declaration closing a bare alias cycle fails compilation with S001', () => {
    const source = 'search synth\nlet a = noise\nlet noise = a\nnoise().write(o0)\nrender(o0)'
    assert.throws(() => compileGraph(source), error => {
        assert.equal(error.code, 'ERR_COMPILATION_FAILED')
        assert.deepEqual(error.diagnostics.map(d => [d.code, d.severity, d.identifier]), [['S001', 'error', 'noise']])
        assert.match(error.diagnostics[0].message, /noise -> a -> noise/)
        assert.deepEqual(error.diagnostics[0].location, { line: 2, column: 9 })
        return true
    })
})

test('rebinding through a copy of a bare alias keeps the original starter', () => {
    const source = 'search synth\nlet b = noise\nlet c = b\nlet b = c\nb().write(o0)\nrender(o0)'
    const result = compile(source)
    assert.deepEqual(result.diagnostics, [])
    assert.deepEqual(result.plans.flatMap(plan => plan.chain.map(step => step.op)), ['synth.noise', '_write'])
})

test('a partial blend uses the saved texture draw after its starter is rebound', () => {
    for (const copy of [false, true]) {
        const graph = compileGraph([
            'search synth, mixer',
            'seed 7',
            'let a = noise().noise()',
            'let c = a()',
            'let a = noise',
            ...(copy ? ['let t = c'] : []),
            copy ? 'let d = blendMode(blendTex: t)' : 'let d = blendMode(blendTex: c)',
            'solid().d().write(o0)',
            'render(o0)',
        ].join('\n'))
        const noise = graph.passes.filter(p => p.effectFunc === 'noise')
        const blend = graph.passes.find(p => p.effectFunc === 'blendMode')
        assert.equal(noise.length, 1)
        assert.equal(noise[0].uniforms.seed, 32)
        assert.ok(noise[0].outputs.fragColor)
        assert.equal(blend.inputs.tex, noise[0].outputs.fragColor)
    }
})

test('two feedback labels inside one saved texture keep distinct targets across edits', () => {
    const held = 'let t = noise().feedback(_id: "x").feedback(_id: "y")'
    for (const program of [
        held + '\nnoise().blendMode(blendTex: t).write(o0)',
        'noise().write(o1)\n' + held + '\nnoise().blur().blendMode(blendTex: t).write(o0)',
    ]) {
        const keys = checkFeedback(program, ['id_x@filter.feedback__selfTex', 'id_y@filter.feedback__selfTex'])
        assert.equal(keys.x.state._selfTex, 'id_x@filter.feedback__selfTex')
        assert.equal(keys.y.state._selfTex, 'id_y@filter.feedback__selfTex')
    }
})
