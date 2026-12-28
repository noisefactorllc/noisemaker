import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compile, compileGraph, mergeIntoEnums, stdEnums } from '../src/index.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
await registerCatalogEffect(root, 'synth/noise', true)
await registerCatalogEffect(root, 'synth/media', true)
await registerCatalogEffect(root, 'mixer/blendMode')

function source(body) {
    return 'search synth, mixer\nseed 7\n' + body + '.write(o0)\nrender(o0)'
}

function chain(body, codes = []) {
    const program = compile(source(body))
    assert.deepEqual(program.diagnostics.map(d => d.code), codes, body)
    return program.plans[0].chain
}

test('a local seed changes only its own draw and respects an explicit seed argument', () => {
    const seeds = body => chain(body).filter(step => step.op === 'synth.noise').map(step => step.args.seed)
    assert.deepEqual(seeds('noise().noise()'), [8, 22])
    assert.deepEqual(seeds('noise(_seed: 9).noise()'), [92, 22])
    assert.deepEqual(seeds('noise(_seed: 9, octaves: 3).noise()'), [92, 22])
    assert.deepEqual(seeds('noise(seed: 5, _seed: 9).noise()'), [5, 22])
})

test('a locally seeded texture stays separate from the main blend input', () => {
    const body = 'noise().blendMode(blendTex: noise(_seed: 9))'
    const [main, texture, blend] = compileGraph(source(body)).passes
    assert.deepEqual([main.uniforms.seed, texture.uniforms.seed], [8, 92])
    assert.notEqual(main.outputs.fragColor, texture.outputs.fragColor)
    assert.equal(blend.inputs.inputTex, main.outputs.fragColor)
    assert.equal(blend.inputs.tex, texture.outputs.fragColor)
})

test('negative and fractional local seeds are rejected', () => {
    for (const seed of ['-1', '1.5']) {
        chain(`noise(_seed: ${seed})`, ['S012'])
    }
})

test('scalar image dimensions in a let report S002 and keep the media default', () => {
    for (const value of ['123', 'true', 'false']) {
        const [media] = chain(`let size = ${value}\nmedia(imageSize: size)`, ['S002'])
        assert.deepEqual(media.args.imageSize, [1024, 1024])
    }
    const [media] = chain('let size = [1, 2]\nmedia(imageSize: size)')
    assert.deepEqual(media.args.imageSize, [1, 2])
})

test('a recorded draw origin selects the original seed without becoming a uniform', () => {
    for (const [origin, seed] of [['synth.noise', 8], ['classicNoisedeck.noise', 13]]) {
        const body = `noise(_drawOp: "${origin}")`
        const [noise] = chain(body)
        assert.equal(noise.args._drawOp, origin)
        const [pass] = compileGraph(source(body)).passes
        assert.equal(pass.uniforms.seed, seed)
        assert.equal(Object.hasOwn(pass.uniforms, '_drawOp'), false)
    }
})

test('draw origins must be recorded literal effect names', () => {
    chain('noise(_drawOp: "filter.blur")', ['S001'])
    chain('noise(_drawOp: 1)', ['S001'])
    chain('noise(_drawOp: randInt(1, 2))', ['S013'])
})
