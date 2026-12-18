import assert from 'node:assert/strict'
import test from 'node:test'

import { basic, multires } from '../../js/noisemaker/generators.js'
import { gatherStageSnapshots, writeProgramUniforms } from '../../js/noisemaker/composer.js'

test('generators.js basic and multires validate shape dimensions, finite numeric options, octaves, effect lists, progressCallback, and input tensor', async () => {
    await assert.rejects(() => basic(2, [0, 4, 3]), RangeError)
    await assert.rejects(() => basic(2, [4, -2, 3]), RangeError)
    await assert.rejects(() => basic(2, [1e8, 1e8, 3]), RangeError)
    await assert.rejects(() => basic(2, [4, 4, 3], { time: Number.NaN }), RangeError)
    await assert.rejects(() => basic(2, [4, 4, 3], { speed: Number.POSITIVE_INFINITY }), RangeError)
    await assert.rejects(() => basic(2, [4, 4, 3], { saturation: Number.NaN }), RangeError)
    await assert.rejects(() => basic(2, [4, 4, 3], { hueRange: Number.NaN }), RangeError)
    await assert.rejects(() => basic(2, [4, 4, 3], { latticeDrift: Number.NaN }), RangeError)
    await assert.rejects(
        () => basic(2, [4, 4, 3], { octaveEffects: 123 }),
        (err) => err instanceof TypeError && /octaveEffects/i.test(err.message)
    )
    await assert.rejects(
        () => basic([Symbol('y'), 2], [4, 4, 3], { latticeDrift: 1 }),
        (err) => err instanceof Error && !(err instanceof TypeError) && /Invalid frequency/i.test(err.message)
    )

    await assert.rejects(() => multires(2, [1e8, 1e8, 3]), RangeError)
    await assert.rejects(() => multires(2, [4, 4, 3], { octaves: 0 }), RangeError)
    await assert.rejects(() => multires(2, [4, 4, 3], { octaves: -1 }), RangeError)
    await assert.rejects(() => multires(2, [4, 4, 3], { octaves: Number.NaN }), RangeError)
    await assert.rejects(() => multires(2, [4, 4, 3], { octaves: Number.POSITIVE_INFINITY }), RangeError)
    await assert.rejects(() => multires(2, [4, 4, 3], { octaves: 1.5 }), RangeError)
    await assert.rejects(
        () => multires(2, [4, 4, 3], { postEffects: 123 }),
        (err) => err instanceof TypeError && /postEffects/i.test(err.message)
    )
    await assert.rejects(
        () => multires(2, [4, 4, 3], { finalEffects: 123 }),
        (err) => err instanceof TypeError && /finalEffects/i.test(err.message)
    )
    await assert.rejects(
        () => multires(2, [4, 4, 3], { progressCallback: 123 }),
        (err) => err instanceof TypeError && /progressCallback/i.test(err.message)
    )
    await assert.rejects(
        () => multires(2, [4, 4, 3], { tensor: {} }),
        (err) => err instanceof TypeError && /tensor/i.test(err.message)
    )
})

test('composer.js writeProgramUniforms and gatherStageSnapshots guard malformed program methods, non-iterable snapshots, Symbol values, infinite field sizes, and __proto__ stage params', () => {
    assert.doesNotThrow(() => writeProgramUniforms({ stageCount: 1 }, [], 0))
    assert.doesNotThrow(() => writeProgramUniforms({ stageCount: Number.POSITIVE_INFINITY, getStageDescriptor: () => null }, [], 0))
    assert.doesNotThrow(() => writeProgramUniforms({
        stageCount: 1,
        getStageDescriptor: () => null,
        getUniformBufferView: () => null,
    }, 123, 0))

    const buf = new ArrayBuffer(8)
    const view = new DataView(buf)
    const program = {
        stageCount: 1,
        getStageDescriptor: () => ({
            signature: 's0',
            gpuSupported: true,
            uniformLayout: {
                fields: [
                    null,
                    { name: Object.create(null), offset: 0, size: 4, components: 1, defaultValue: 1 },
                    { name: 'badComp', offset: 0, size: 4, components: Number.NaN, defaultValue: 1 },
                    { name: 'hugeSize', offset: 0, size: Number.POSITIVE_INFINITY, components: 1, defaultValue: 1 },
                    { name: 'symVal', offset: 0, size: 4, components: 1, defaultValue: 0 },
                    { name: 'ok', offset: 4, size: 4, components: 1, scalarType: 'u32', defaultValue: 9 },
                ],
            },
            defaultParams: {},
        }),
        getUniformBufferView: () => ({ view }),
    }
    assert.doesNotThrow(() => writeProgramUniforms(program, [{ signature: 's0', params: { symVal: Symbol('v') } }], 0))
    assert.equal(view.getFloat32(0, true), 0)
    assert.equal(view.getUint32(4, true), 9)

    const protoParams = JSON.parse('{"__proto__":{"polluted":true},"freq":2}')
    const stages = gatherStageSnapshots({
        generator: protoParams,
        post_effects: [{ name: Symbol('fx'), params: protoParams }],
    })
    assert.equal(Object.getPrototypeOf(stages[0].params), Object.prototype)
    assert.equal(Object.hasOwn(stages[0].params, '__proto__'), true)
    assert.equal(({}).polluted, undefined)
    assert.equal(stages[1].signature, 'post:Symbol(fx)')
})
