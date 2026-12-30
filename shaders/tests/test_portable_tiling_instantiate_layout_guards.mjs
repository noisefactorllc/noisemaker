import test from 'node:test'
import assert from 'node:assert/strict'

import {
    computeProgramOverlap,
    evaluateSamplingRadius,
} from '../src/runtime/tiling.js'
import {
    checkPointAttributeLayoutCompatibility,
    decodePointAttributePayload,
    encodePointAttributePayload,
    validatePackagePointAttributePayloads,
} from '../src/portable/point-attribute-layout.js'
import { instantiatePortableEffect } from '../src/portable/instantiate.js'

function detachBuffer(buffer) {
    if (typeof buffer.transfer === 'function') {
        buffer.transfer()
        return
    }
    structuredClone(buffer, { transfer: [buffer] })
}

test('evaluateSamplingRadius reads px, combiner arrays, and param value/min/max getters once', () => {
    let pxReads = 0
    const pxSpec = {
        get px() {
            pxReads += 1
            return 6
        },
        renderScale: false,
    }
    assert.equal(evaluateSamplingRadius(pxSpec), 6)
    assert.equal(pxReads, 1)

    let maxReads = 0
    const maxSpec = {
        get max() {
            maxReads += 1
            return [{ px: 3 }, { px: 9 }]
        },
    }
    assert.equal(evaluateSamplingRadius(maxSpec), 9)
    assert.equal(maxReads, 1)

    let sumReads = 0
    const sumSpec = {
        get sum() {
            sumReads += 1
            return [{ px: 2 }, { px: 5 }]
        },
    }
    assert.equal(evaluateSamplingRadius(sumSpec), 7)
    assert.equal(sumReads, 1)

    let prodReads = 0
    const prodSpec = {
        get prod() {
            prodReads += 1
            return [{ px: 2 }, { px: 4 }]
        },
    }
    assert.equal(evaluateSamplingRadius(prodSpec), 8)
    assert.equal(prodReads, 1)

    let valueReads = 0
    const valueParam = {
        get value() {
            valueReads += 1
            return 4
        },
    }
    assert.equal(evaluateSamplingRadius({ param: 'radius' }, { radius: valueParam }), 4)
    assert.equal(valueReads, 1)

    let minReads = 0
    let maxBoundReads = 0
    const rangeParam = {
        get min() {
            minReads += 1
            return 2
        },
        get max() {
            maxBoundReads += 1
            return 7
        },
    }
    assert.equal(evaluateSamplingRadius({ param: 'radius' }, { radius: rangeParam }), 7)
    assert.equal(minReads, 1)
    assert.equal(maxBoundReads, 1)
})

test('computeProgramOverlap ignores inherited effectDef.tiling and inherited plan.write', () => {
    const inheritedEffect = Object.create({ tiling: 'exact', samplingRadius: 0 })
    const compiled = {
        plans: [{
            chain: [{ temp: 0, op: 'custom.proto', args: {} }],
            final: 0,
            write: { kind: 'output', name: 'o0' },
        }],
        render: { kind: 'output', name: 'o0' },
    }
    const effectResult = computeProgramOverlap(compiled, {
        getEffect: () => inheritedEffect,
    })
    assert.equal(effectResult.canTile, false)
    assert.ok(effectResult.blockers.some(b => /does not declare tiling/.test(b.reason)))

    const inheritedPlan = Object.assign(
        Object.create({ write: { kind: 'output', name: 'o0' } }),
        {
            chain: [{ temp: 0, op: 'custom.exact', args: {} }],
            final: 0,
        }
    )
    const planResult = computeProgramOverlap(
        { plans: [inheritedPlan], render: { kind: 'output', name: 'o0' } },
        { getEffect: () => ({ tiling: 'exact' }) }
    )
    assert.equal(planResult.canTile, false)
    assert.ok(planResult.blockers.some(b => /never written/.test(b.reason)))
})

test('point-attribute payload encode/decode/validate reject detached buffers', () => {
    const rgba8 = new Uint8Array(16)
    detachBuffer(rgba8.buffer)
    assert.throws(() => encodePointAttributePayload(rgba8, 'rgba8'), TypeError)
    assert.throws(() => decodePointAttributePayload(rgba8, 'rgba8', 2, 2), TypeError)

    const rgba32f = new Float32Array(16)
    detachBuffer(rgba32f.buffer)
    assert.throws(() => encodePointAttributePayload(rgba32f, 'rgba32f'), TypeError)

    const layout = {
        version: 1,
        kind: 'points',
        width: 2,
        height: 2,
        capacity: 4,
        attributes: [
            { name: 'legacyRgba', format: 'rgba8', role: 'legacy-premul-srgb', defaultValue: [0, 0, 0, 0], asset: 'assets/rgba.bin' },
        ],
    }
    const diags = validatePackagePointAttributePayloads(layout, new Map([['assets/rgba.bin', rgba8]]))
    assert.ok(diags.some(d => d.code === 'invalid-value' && /detached/i.test(d.message)))
})

test('checkPointAttributeLayoutCompatibility rejects missing or non-string attribute names and reads getters once', () => {
    const currentBad = {
        version: 1,
        kind: 'points',
        width: 2,
        height: 2,
        capacity: 4,
        attributes: [{ format: 'rgba32f' }],
    }
    const candidateBad = {
        version: 1,
        kind: 'points',
        width: 2,
        height: 2,
        capacity: 4,
        attributes: [{ format: 'rgba32f' }],
    }
    const badRes = checkPointAttributeLayoutCompatibility(currentBad, candidateBad)
    assert.equal(badRes.ok, false)
    assert.ok(badRes.diagnostics.some(d => d.code === 'invalid-value'))

    let currentNameReads = 0
    let currentFormatReads = 0
    let candidateNameReads = 0
    let candidateFormatReads = 0
    const currentAttr = {
        get name() {
            currentNameReads += 1
            return 'xyz'
        },
        get format() {
            currentFormatReads += 1
            return 'rgba32f'
        },
    }
    const candidateAttr = {
        get name() {
            candidateNameReads += 1
            return 'xyz'
        },
        get format() {
            candidateFormatReads += 1
            return 'rgba32f'
        },
    }
    const res = checkPointAttributeLayoutCompatibility(
        { version: 1, kind: 'points', width: 2, height: 2, capacity: 4, attributes: [currentAttr] },
        { version: 1, kind: 'points', width: 2, height: 2, capacity: 4, attributes: [candidateAttr] }
    )
    assert.equal(res.ok, true)
    assert.equal(currentNameReads, 1)
    assert.equal(currentFormatReads, 1)
    assert.equal(candidateNameReads, 1)
    assert.equal(candidateFormatReads, 1)
})

test('instantiatePortableEffect reads lifecycle hooks, methods, and declaration options once', () => {
    let onInitReads = 0
    let onUpdateReads = 0
    let methodReads = 0
    let methodsPropReads = 0
    let optionReads = 0
    let receivedOptions = null
    let initCalls = 0
    let updateCalls = 0

    const provider = {
        id: 'test/single-read',
        version: 1,
        descriptor: {
            id: 'test/single-read',
            version: 1,
            options: { flag: { type: 'boolean' } },
            methods: ['ping'],
        },
        create({ options }) {
            receivedOptions = options
            return {
                get onInit() {
                    onInitReads += 1
                    return onInitReads === 1 ? () => { initCalls += 1 } : undefined
                },
                get onUpdate() {
                    onUpdateReads += 1
                    return onUpdateReads === 1
                        ? () => {
                            updateCalls += 1
                            return { uVal: 1 }
                        }
                        : undefined
                },
                get methods() {
                    methodsPropReads += 1
                    return {
                        get ping() {
                            methodReads += 1
                            return () => 'pong'
                        },
                    }
                },
            }
        },
    }
    const customRegistry = {
        get(id) {
            return id === 'test/single-read' ? provider : undefined
        },
    }

    const declaration = {
        id: 'test/single-read',
        version: 1,
        get options() {
            optionReads += 1
            return optionReads === 1 ? { flag: true } : { flag: false }
        },
    }
    const definition = {
        name: 'SingleReadEffect',
        namespace: 'user',
        func: 'singleReadEffect',
        globals: {},
        passes: [{ program: 'main', outputs: { fragColor: 'outputTex' } }],
        capabilities: [declaration],
    }

    const effect = instantiatePortableEffect(
        { definition, shaders: { main: { glsl: 'void main() {}' } } },
        { capabilities: customRegistry }
    )

    effect.onInit()
    effect.onInit()
    const uniforms = effect.onUpdate({})
    effect.onUpdate({})
    assert.deepEqual(uniforms, { uVal: 1 })
    assert.equal(effect.ping(), 'pong')
    assert.equal(initCalls, 2)
    assert.equal(updateCalls, 2)
    assert.equal(onInitReads, 1)
    assert.equal(onUpdateReads, 1)
    assert.equal(methodsPropReads, 1)
    assert.equal(methodReads, 1)
    assert.equal(optionReads, 1)
    assert.deepEqual(receivedOptions, { flag: true })
})
