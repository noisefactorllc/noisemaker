import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compile, compileGraph, getEffect, mergeIntoEnums, stdEnums, unparse } from '../src/index.js'
import { Backend } from '../src/runtime/backend.js'
import { Pipeline } from '../src/runtime/pipeline.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
await registerCatalogEffect(root, 'synth/noise', true)
await registerCatalogEffect(root, 'mixer/blendMode')

const names = Array.from({ length: 8 }, (_, i) => 'o' + i)

class OutputBackend extends Backend {
    cleared = []
    writes = []

    async init() {}
    resize() {}
    beginFrame() {}
    endFrame() {}
    getName() { return 'output-test' }

    createTexture(id, spec) {
        this.textures.set(id, { ...spec, id })
        return this.textures.get(id)
    }

    destroyTexture(id) { this.textures.delete(id) }
    clearTexture(id) { this.cleared.push(id) }
    async buildProgram(id) { return { handle: id } }

    executePass(pass, state) {
        if (pass.program !== 'blit') return
        // The pipeline reuses its frame state. Snapshot the bindings at each write.
        this.writes.push({
            src: pass.inputs.src,
            target: pass.outputs.color,
            bindings: names.map(name => [state.surfaces[name].id, state.writeSurfaces[name]]),
        })
    }
}

test('each output writes its own producer and clears only its own texture pair', async t => {
    const graph = compileGraph([
        'search synth',
        ...names.map((name, i) => 'noise(seed: ' + (i + 1) + ').write(' + name + ')'),
        'render(o5)',
    ].join('\n'))
    assert.equal(graph.renderSurface, 'o5')
    // Node needs program specs for the pipeline but does not compile GPU shaders.
    for (const pass of graph.passes) graph.programs[pass.program] ??= { fragment: 'void main() {}' }

    const backend = new OutputBackend(null)
    const pipeline = new Pipeline(graph, backend)
    t.after(() => pipeline.dispose())
    await pipeline.init(8, 8)
    const pairs = names.map(name => {
        const { read, write } = pipeline.surfaces.get(name)
        return [read, write]
    })
    assert.equal(new Set(pairs.flat()).size, 2 * names.length)

    pipeline.render(0)
    assert.equal(backend.writes.length, names.length)
    for (const [i, name] of names.entries()) {
        const producer = graph.passes.find(pass => pass.uniforms?.seed === i + 1)
        assert.ok(producer?.outputs.fragColor, name)
        const { src, target, bindings } = backend.writes[i]
        assert.equal(target, 'global_' + name)
        assert.equal(src, producer.outputs.fragColor)
        assert.deepEqual(bindings, pairs)
        pairs[i].reverse()
    }

    for (const [i, name] of names.entries()) {
        const { read, write } = pipeline.surfaces.get(name)
        assert.deepEqual([read, write], pairs[i])
        backend.cleared.length = 0
        pipeline.clearSurface(name)
        assert.deepEqual(backend.cleared, pairs[i])
    }
})

test('an unused chain calling an earlier scalar leaves a valid seeded output after saving', () => {
    for (const name of ['c', 'z']) {
        const source = [
            'search synth, mixer',
            'seed 7',
            'let ' + name + ' = 3',
            'let c = noise().' + name + '()',
            'noise().write(o0)',
            'render(o0)',
        ].join('\n')
        const program = compile(source)
        assert.deepEqual(program.diagnostics, [])
        const saved = unparse(program, {}, { getEffectDef: getEffect })
        const restored = compile(saved)
        assert.deepEqual(restored.diagnostics, [])
        assert.equal(unparse(restored, {}, { getEffectDef: getEffect }), saved)
        for (const text of [source, saved]) {
            const graph = compileGraph(text)
            assert.equal(graph.renderSurface, 'o0')
            assert.equal(graph.passes.length, 2)
            const [noise, write] = graph.passes
            assert.equal(noise.uniforms.seed, 22)
            assert.ok(noise.outputs.fragColor)
            assert.equal(write.inputs.src, noise.outputs.fragColor)
            assert.equal(write.outputs.color, 'global_o0')
        }

        const used = source.replace('noise().write', 'noise().blendMode(blendTex: c).write')
        assert.deepEqual(compile(used).diagnostics.map(d => [d.code, d.identifier]), [['S001', name]])
    }
})
