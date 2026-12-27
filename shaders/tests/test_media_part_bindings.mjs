import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compile, compileGraph, mergeIntoEnums, stdEnums } from '../src/index.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { elementStateKey } from '../src/runtime/expander.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
await registerCatalogEffect(root, 'synth/media', true)
await registerCatalogEffect(root, 'synth/noise', true)

function checkMedia(body, expected, diagnostics = []) {
    const source = ['search synth', ...body, 'render(o0)'].join('\n')
    assert.deepEqual(compile(source).diagnostics.map(d => [d.code, d.severity]), diagnostics)
    const graph = compileGraph(source)
    const renderer = Object.create(CanvasRenderer.prototype)
    renderer._pipeline = { graph }

    const steps = renderer.getMediaSteps()
    assert.equal(steps.length, expected.length)
    assert.equal(new Set(steps.map(step => step.textureId)).size, expected.length)
    for (const [i, [id, output, stepIndex]] of expected.entries()) {
        const key = elementStateKey(id, 'synth.media') + '_imageTex'
        assert.equal(renderer.keyOf(id, 'imageTex'), key)
        assert.deepEqual(steps[i], { textureId: key, uniform: 'imageTex', stepIndex, effect: 'synth.media' })
        const write = graph.passes.find(pass => pass.outputs.color === 'global_' + output)
        const media = graph.passes.find(pass => pass.outputs.fragColor === write.inputs.src)
        assert.equal(media.inputs.imageTex, key)
    }
    return graph
}

test('reordering outputs moves each labelled media step with its let binding', () => {
    const lets = ['let m = media(_id: "a")', 'let n = media(_id: "b")']
    const a = 'm().write(o0)'
    const b = 'n().write(o1)'
    checkMedia([...lets, a, b], [['a', 'o0', 0], ['b', 'o1', 2]])
    checkMedia([...lets, b, a], [['b', 'o1', 0], ['a', 'o0', 2]])
})

test('the same media label in different parts follows its use path, including a primed path', () => {
    const parts = [
        'part left {\n let m = media(_id: "photo")\n m().write(o0)\n}',
        'part right {\n let m = media(_id: "photo")\n m().write(o1)\n}',
    ]
    const left = 'use(left, _id: "a")'
    const right = 'use(right, _id: "b")'
    checkMedia([...parts, left, right], [['a/photo', 'o0', 0], ['b/photo', 'o1', 2]])
    checkMedia([...parts, right, left], [['b/photo', 'o1', 0], ['a/photo', 'o0', 2]])

    // The first label takes the second use's fallback name, forcing a prime.
    checkMedia([...parts, 'use(left, _id: "use_2")', 'use(right, _id: "use_2")'],
        [['use_2/photo', 'o0', 0], ["use_2'/photo", 'o1', 2]], [['S014', 'warning']])
})

test('a part reads the outer media let before shadowing it and leaves it intact afterwards', () => {
    const graph = checkMedia([
        'let source = media()',
        'part view {',
        '    source(_id: "first").write(o0)',
        '    let source = noise(seed: 17)',
        '    source().write(o1)',
        '}',
        'use(view, _id: "tile")',
        'source(_id: "last").write(o2)',
    ], [['tile/first', 'o0', 0], ['last', 'o2', 4]])
    const noise = graph.passes.find(pass => pass.uniforms?.seed === 17)
    const write = graph.passes.find(pass => pass.outputs.color === 'global_o1')
    assert.equal(write.inputs.src, noise.outputs.fragColor)
})
