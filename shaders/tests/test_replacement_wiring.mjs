import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compile, compileGraph, mergeIntoEnums, Pipeline, replaceEffect, stdEnums, unparse } from '../src/index.js'
import { Backend } from '../src/runtime/backend.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
await registerCatalogEffect(root, 'synth/noise', true)
await registerCatalogEffect(root, 'filter/blur')
await registerCatalogEffect(root, 'filter/feedback')
await registerCatalogEffect(root, 'mixer/blendMode')

const header = 'search synth, filter, mixer\nseed 7\n'

function replaceBlur(body, args = {}) {
    const original = compile(header + body + '\nrender(o2)')
    assert.deepEqual(original.diagnostics, [])
    const before = unparse(original)
    const blur = original.plans[0].chain.find(step => step.op === 'filter.blur')
    const result = replaceEffect(original, blur.temp, 'filter.feedback', args)
    assert.ok(result.success, result.error)
    assert.equal(unparse(original), before)
    const saved = unparse(result.program)
    const restored = compile(saved)
    assert.deepEqual(restored.diagnostics, [], saved)
    return { edited: result.program, restored, saved }
}

test('replacing a filter accepts an explicit ID and keeps the named write target', () => {
    const { edited, restored, saved } = replaceBlur('noise().blur().write(o2, _id: "finish")', { _id: 'soft' })
    for (const program of [edited, restored]) {
        const [, filter, write] = program.plans[0].chain
        assert.equal(filter.op, 'filter.feedback')
        assert.equal(filter.args._id, 'soft')
        assert.equal(write.args._id, 'finish')
        assert.equal(write.args.tex.name, 'o2')
        assert.equal(write.from, filter.temp)
    }
    const graph = compileGraph(saved)
    assert.equal(graph.renderSurface, 'o2')
    assert.equal(graph.passes[1].inputs.selfTex, 'id_soft@filter.feedback__selfTex')
})

test('replacing inside a maybe block quotes the supplied ID', () => {
    const { saved, restored } = replaceBlur('noise().maybe(1) { .blur() }.write(o2)', { _id: 'echo' })
    assert.match(saved, /maybe\(1\)\s*\{\s*\.feedback\(_id: "echo"\)/)
    assert.equal(restored.plans[0].chain[1].args._id, 'echo')
})

test('replacing a filter without an ID drops the old ID', () => {
    const { edited, restored } = replaceBlur('noise().blur(_id: "old").write(o2)')
    for (const program of [edited, restored]) {
        assert.equal(program.plans[0].chain[1].args._id, undefined)
    }
})

for (const [label, args, expected] of [
    ['quotes the new ID', { _id: 'fresh' }, 'fresh'],
    ['drops the old ID when omitted', {}, undefined]
]) {
    test(`replacing a let preserves the call ID and ${label}`, () => {
        const { edited, restored, saved } = replaceBlur([
            'let wash = blur(_id: "soft")',
            'noise().wash(_id: "first").write(o1)',
            'read(o1).wash().write(o2)'
        ].join('\n'), args)
        assert.match(saved, /let wash = feedback\(/)
        for (const program of [edited, restored]) {
            assert.deepEqual(program.plans.map(plan => {
                const filter = plan.chain[1]
                return [filter.op, filter.letCall, filter.args._id, plan.chain.at(-1).args.tex.name]
            }), [
                ['filter.feedback', 'wash', 'first', 'o1'],
                ['filter.feedback', 'wash', expected, 'o2']
            ])
        }
    })
}

test('replacing a saved texture producer preserves the binding and quotes its new ID', () => {
    const { saved, restored } = replaceBlur([
        'let grain = noise().blur()',
        'noise().blendMode(blendTex: grain).write(o2)'
    ].join('\n'), { _id: 'grainBlur' })
    assert.match(saved, /blendTex: grain/)
    const [, , producer, blend] = restored.plans[0].chain
    assert.equal(producer.op, 'filter.feedback')
    assert.equal(producer.args._id, 'grainBlur')
    assert.deepEqual(blend.args.blendTex, { kind: 'temp', index: producer.temp })
})

test('replacing a part filter quotes the new ID in each use scope', () => {
    const { edited, restored } = replaceBlur([
        'part layer { .blur(_id: "old") }',
        'noise().use(layer, _id: "left").use(layer, _id: "right").write(o2)'
    ].join('\n'), { _id: 'soft' })
    for (const program of [edited, restored]) {
        const filters = program.plans[0].chain.filter(step => step.op === 'filter.feedback')
        assert.deepEqual(filters.map(step => [step.idScope, step.args._id]), [
            ['left', 'soft'], ['right', 'soft']
        ])
    }
})

test('a part wires a nested blend and publishes its write before the next chain', t => {
    const graph = compileGraph(header + `part layer {
    let size = 3
    noise().subchain(name: "mix") {
        .blur().blendMode(blendTex: noise(scaleX: size))
    }.write(o2)
}
use(layer, size: 5)
read(o2).blendMode(blendTex: noise()).write(o0)
render(o0)`)
    assert.deepEqual(graph.passes.map(pass => pass.effectKey ?? pass.program), [
        'synth.noise', 'filter.blur', 'filter.blur', 'synth.noise', 'mixer.blendMode', 'blit',
        'synth.noise', 'mixer.blendMode', 'blit'
    ])
    const [base, horizontal, vertical, nested, blend, write, other, consume, output] = graph.passes
    assert.equal(horizontal.inputs.inputTex, base.outputs.fragColor)
    assert.equal(vertical.inputs.inputTex, horizontal.outputs.fragColor)
    assert.equal(nested.uniforms.scaleX, 5)
    assert.equal(blend.inputs.inputTex, vertical.outputs.fragColor)
    assert.equal(blend.inputs.tex, nested.outputs.fragColor)
    assert.equal(write.inputs.src, blend.outputs.fragColor)
    assert.equal(write.outputs.color, 'global_o2')
    assert.equal(consume.inputs.inputTex, write.outputs.color)
    assert.equal(consume.inputs.tex, other.outputs.fragColor)
    assert.equal(output.inputs.src, consume.outputs.fragColor)
    assert.equal(output.outputs.color, 'global_o0')

    const executed = []
    let written, read
    class RecordingBackend extends Backend {
        createTexture(id, spec) {
            this.textures.set(id, { ...spec, id })
            return this.textures.get(id)
        }
        destroyTexture(id) { this.textures.delete(id) }
        beginFrame() {}
        endFrame() {}
        getName() { return 'Mock' }
        executePass(pass, state) {
            executed.push(pass.id)
            if (pass.id === write.id) written = state.writeSurfaces.o2
            if (pass.id === consume.id) read = state.surfaces.o2.id
        }
    }

    const pipeline = new Pipeline(graph, new RecordingBackend(null))
    t.after(() => pipeline.dispose())
    pipeline.resize(8, 8)
    pipeline.render(0)
    assert.deepEqual(executed, graph.passes.map(pass => pass.id))
    assert.ok(written)
    assert.equal(read, written)
})
