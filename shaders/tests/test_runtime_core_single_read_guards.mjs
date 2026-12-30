import assert from 'node:assert/strict'
import test from 'node:test'

import { DiagnosticCollector } from '../src/runtime/backends/diagnostics.js'
import { invert3 } from '../src/runtime/display-p3-conversion.js'
import { composePointMotion } from '../src/runtime/point-motion.js'
import { SinkManager } from '../src/runtime/sink.js'

import { configureWebGPUCanvas, configureWebGPUColorOutput } from '../src/runtime/color-output.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import {
    GAUSSIAN_PLY_PROFILE,
    GAUSSIAN_PLY_PROPERTIES,
    computeGaussianStorageDimensions,
    decodeGaussianPly,
    encodeGaussianPly,
    generateProceduralGaussians,
} from '../src/runtime/gaussian-ply.js'

test('color-output configureWebGPUColorOutput and configureWebGPUCanvas snapshot configuration fields once', () => {
    let unusedDeviceReads = 0
    const unusedConfig = {
        get device() {
            unusedDeviceReads += 1
            return {}
        },
    }
    assert.equal(configureWebGPUColorOutput(null, unusedConfig), 'srgb')
    assert.equal(unusedDeviceReads, 0)

    let deviceReads = 0
    const config = {
        get device() {
            deviceReads += 1
            return deviceReads === 1 ? 'gpu-device' : 'mutated-device'
        },
        format: 'bgra8unorm',
    }
    const configured = []
    const ctx = {
        configure(cfg) {
            configured.push(cfg)
        },
        getConfiguration() {
            return { colorSpace: 'srgb' }
        },
    }
    assert.equal(configureWebGPUColorOutput(ctx, config), 'srgb')
    assert.equal(deviceReads, 1)
    assert.equal(configured.length, 2)
    assert.equal(configured[0].device, 'gpu-device')
    assert.equal(configured[1].device, 'gpu-device')

    let usageReads = 0
    let formatReads = 0
    const p3Config = {
        device: 'gpu-device',
        get format() {
            formatReads += 1
            return 'bgra8unorm'
        },
        get usage() {
            usageReads += 1
            return usageReads === 1 ? 0x10 : -1
        },
    }
    const p3Ctx = {
        last: null,
        configure(cfg) {
            this.last = cfg
        },
        getConfiguration() {
            return this.last
        },
    }
    const env = { matchMedia: () => ({ matches: true }) }
    const out = configureWebGPUCanvas(p3Ctx, p3Config, { requested: 'display-p3', env })
    assert.equal(out.colorOutput, 'display-p3')
    assert.equal(usageReads, 1)
    assert.equal(formatReads, 0)
    assert.equal(out.configuration.usage, 0x11)
})

test('gaussian-ply encode, decode, and storage dimensions snapshot option getters once', () => {
    const generated = generateProceduralGaussians({ seed: 7, count: 2 })

    let orderReads = 0
    const encodeOpts = {
        get propertyOrder() {
            orderReads += 1
            return orderReads === 1 ? [...GAUSSIAN_PLY_PROPERTIES] : 'invalid'
        },
    }
    const bytes = encodeGaussianPly(generated.rawVertices, encodeOpts)
    assert.equal(orderReads, 1)

    let profileReads = 0
    const decodeOpts = {
        get profile() {
            profileReads += 1
            return profileReads === 1 ? GAUSSIAN_PLY_PROFILE : 'bad-profile'
        },
    }
    const decoded = decodeGaussianPly(bytes, decodeOpts)
    assert.equal(decoded.count, 2)
    assert.equal(profileReads, 1)

    let widthReads = 0
    let heightReads = 0
    const dims = computeGaussianStorageDimensions(4, {
        get width() {
            widthReads += 1
            return widthReads === 1 ? 2 : -1
        },
        get height() {
            heightReads += 1
            return heightReads === 1 ? 2 : -1
        },
    })
    assert.deepEqual(dims, { width: 2, height: 2 })
    assert.equal(widthReads, 1)
    assert.equal(heightReads, 1)
})

test('effect-validator snapshots uniformLayout entries, enabledBy branches/ops, displayOrder, step, and blend once', () => {
    let slotReads = 0
    let compReads = 0
    let stepReads = 0
    let andReads = 0
    let inReads = 0
    let order0Reads = 0
    let blend0Reads = 0
    let blend1Reads = 0

    const displayOrder = ['a']
    Object.defineProperty(displayOrder, 0, {
        enumerable: true,
        configurable: true,
        get() {
            order0Reads += 1
            return order0Reads === 1 ? 'a' : 'unknownChoice'
        },
    })

    const blend = ['src-alpha', 'one-minus-src-alpha']
    Object.defineProperty(blend, 0, {
        enumerable: true,
        configurable: true,
        get() {
            blend0Reads += 1
            return blend0Reads === 1 ? 'src-alpha' : ''
        },
    })
    Object.defineProperty(blend, 1, {
        enumerable: true,
        configurable: true,
        get() {
            blend1Reads += 1
            return blend1Reads === 1 ? 'one-minus-src-alpha' : ''
        },
    })

    const inCond = {
        param: 'mode',
        get in() {
            inReads += 1
            return inReads === 1 ? [0] : 'not-an-array'
        },
    }
    const enabledBy = {
        get and() {
            andReads += 1
            return andReads === 1 ? [inCond] : 'not-an-array'
        },
    }

    const errors = validateEffectDefinition({
        name: 'Probe',
        globals: {
            mode: {
                type: 'int',
                default: 0,
                choices: { a: 0 },
                displayOrder,
                get step() {
                    stepReads += 1
                    return stepReads === 1 ? 1 : -1
                },
            },
            gain: {
                type: 'float',
                default: 0.5,
                ui: { enabledBy },
            },
        },
        passes: [{ program: 'main', blend }],
        uniformLayout: {
            gain: {
                get slot() {
                    slotReads += 1
                    return slotReads === 1 ? 0 : -1
                },
                get components() {
                    compReads += 1
                    return compReads === 1 ? 'x' : 'bad'
                },
            },
        },
    })

    assert.deepEqual(errors, [])
    assert.equal(slotReads, 1)
    assert.equal(compReads, 1)
    assert.equal(stepReads, 1)
    assert.equal(andReads, 1)
    assert.equal(inReads, 1)
    assert.equal(order0Reads, 1)
    assert.equal(blend0Reads, 1)
    assert.equal(blend1Reads, 1)
})

const descriptorChecks = {
    motion() {
        const passes = ['a', 'b'].map(nodeId => ({
            id: nodeId, nodeId, effectKey: 'points.flow', inputs: {}, outputs: { outXYZ: 'xyz', outVel: 'vel' },
            scopedParams: { particleDepth: 'depth' }, uniforms: { particleDepth: 1, depth: 1 }
        }))
        composePointMotion(passes, {}, {}, [])
        return passes[2].program
    },
    colorOutput() {
        const configs = []
        const ctx = {
            configure(cfg) { configs.push(cfg) },
            getConfiguration() { return { colorSpace: 'srgb' } },
        }
        configureWebGPUColorOutput(ctx, { device: 'gpu-device', format: 'bgra8unorm' })
        return configs
    },
    displayP3() {
        return invert3([[1, 0, 0], [0, 2, 0], [0, 0, 3]])
    },
    gaussianPly() {
        const { rawVertices } = generateProceduralGaussians({ seed: 7, count: 2 })
        return encodeGaussianPly(rawVertices, { propertyOrder: GAUSSIAN_PLY_PROPERTIES })
    },
    sink() {
        const manager = new SinkManager()
        const sink = { configure() {}, submit() { return true }, close() {} }
        manager.add(sink)
        return manager.stats.get(sink)
    },
    diagnostics() {
        const collector = new DiagnosticCollector(2)
        collector.add('first')
        collector.add('second')
        collector.add('third')
        return collector.records
    },
}

for (const [name, run] of Object.entries(descriptorChecks)) {
    test(name + ' preserves own data properties when descriptor fields are inherited', () => {
        const expected = run()
        const old = Object.getOwnPropertyDescriptor(Object.prototype, 'get')
        let result
        try {
            Object.defineProperty(Object.prototype, 'get', {
                __proto__: null, configurable: true, value() { throw new Error('inherited descriptor getter') }
            })
            result = run()
        } finally {
            if (old) Object.defineProperty(Object.prototype, 'get', { __proto__: null, ...old })
            else delete Object.prototype.get
        }
        assert.deepEqual(result, expected)
    })
}
