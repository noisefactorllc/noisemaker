import test from 'node:test'
import assert from 'node:assert/strict'

import { SimulationClock } from '../src/runtime/simulation-clock.js'
import { currentLightInView, legacyValues, modeOf, nearOutput, OUTPUTS, provable, proveProgram } from './camera-migration-projection.mjs'
import { auditSchemaLoss } from './definition-schema.js'
import { disposeCaseRenderer, renderCaseAtFrame, runIsolatedCase } from './framing-corpus-lifecycle.mjs'
import { installMatchedParticleWorkload, readMatchedParticleCount } from './matched-particle-workload.js'
import { fetchDeliveryReference } from './portable-delivery-reference.mjs'
import { load as seededDrawLogLoad } from './seeded-draw-log-hooks.mjs'

function sparseWithProto(len, entries) {
    const arr = new Array(len)
    Object.setPrototypeOf(arr, Object.assign(Object.create(Array.prototype), entries))
    return arr
}

test('schema loss compares the shared pass prefix and actual own field names', () => {
    const schema = { value: NaN, nested: { a: undefined }, extra: true, passes: [{ program: 'one' }, { program: 'two' }] }
    const upstream = Object.assign(Object.create({ extra: true }), { value: NaN, nested: { b: 1 }, passes: [{ program: 'other' }] })
    const audit = auditSchemaLoss(schema, upstream)
    assert.deepEqual(audit.droppedTopLevelFields, ['extra'])
    assert.deepEqual(audit.contradictions, [{ where: 'top-level nested' }, { where: 'passes[0].program' }])
    assert.deepEqual(audit.truncatedPasses, [{ index: 1, droppedFields: ['program'] }])
})

test('projection follows chained lets, preserves unary signs and rejects empty evidence', () => {
    const id = name => ({ type: 'Ident', name })
    const lets = new Map([['p', id('motion')], ['motion', { type: 'Oscillator' }]])
    const call = { name: 'pointsRender', kwargs: {
        posX: id('p'), posY: { type: 'Unary', op: '+', arg: { type: 'Number', value: 3 } },
    } }
    const values = legacyValues(call, lets, 1)
    assert.equal(values.posX, 50)
    assert.equal(values.posY, 3)
    assert.equal(modeOf({ kwargs: { viewMode: { type: 'Number', value: 99 } } }, 'points'), null)
    assert.equal(modeOf({ kwargs: { viewMode: id('unlisted') } }, 'points'), null)
    assert.throws(() => proveProgram('empty', 'search synth\nrender(o0)'), /no .*points/i)
})

test('frame traces require time on both the frame and each rendered pass', async () => {
    for (const phase of ['beginFrame', 'executePass']) {
        const backend = { beginFrame() {}, executePass() {} }
        const uniforms = which => phase === which ? { frame: 0 } : { frame: 0, time: 0 }
        const pipeline = { backend, frameIndex: 0, graph: { passes: [{}] }, globalUniforms: uniforms('executePass') }
        const render = () => {
            backend.beginFrame({ globalUniforms: uniforms('beginFrame') })
            backend.executePass()
            pipeline.frameIndex++
        }
        await assert.rejects(renderCaseAtFrame({ pipeline, render }, 0, 0), new RegExp(phase + ' globalUniforms.time'))
    }
})

test('camera-migration-projection guards sparse vectors, inherited dimensions/report entries, and null/inherited calls', () => {
    assert.throws(
        () => nearOutput(sparseWithProto(2, { 0: 100, 1: 100 }), { width: 1024, height: 1024 }),
        TypeError,
    )
    assert.throws(
        () => nearOutput([100, 100], Object.create({ width: 1024, height: 1024 })),
        RangeError,
    )

    assert.deepEqual(
        provable([null, Object.create({ line: 1, kind: 'unsupported' })], 1),
        OUTPUTS,
    )

    assert.throws(() => modeOf(null, 'points'), TypeError)
    assert.equal(
        modeOf({ kwargs: Object.create({ viewMode: { type: 'Ident', name: 'perspective' } }) }, 'points'),
        'flat',
    )

    const baseCamera = { pos: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 4, near: 0.1, far: 100 }
    assert.throws(
        () => currentLightInView({ camera: baseCamera, lightDirection: sparseWithProto(3, { 0: 0, 1: 1, 2: 0 }) }),
        RangeError,
    )
})

test('framing-corpus-lifecycle formats Symbols safely, uses own options, and guards non-function hooks', async () => {
    await assert.rejects(() => renderCaseAtFrame({}, Symbol('t')), RangeError)
    await assert.rejects(() => renderCaseAtFrame({}, 0, Symbol('f')), RangeError)

    let created = false
    const makeRenderer = () => {
        created = true
        return {}
    }
    await assert.rejects(
        () => runIsolatedCase(makeRenderer, Object.create({ dsl: 'render(o0)', backend: 'webgl2' })),
        TypeError,
    )
    await assert.rejects(
        () => runIsolatedCase(makeRenderer, { dsl: 'render(o0)', backend: Symbol('b') }),
        RangeError,
    )
    await assert.rejects(
        () => runIsolatedCase(makeRenderer, { dsl: 'render(o0)', backend: 'webgl2', prepare: 123 }),
        TypeError,
    )
    await assert.rejects(
        () => runIsolatedCase(makeRenderer, { dsl: 'render(o0)', backend: 'webgl2', afterRender: 123 }),
        TypeError,
    )
    assert.equal(created, false)

    await disposeCaseRenderer({ pipeline: null, dispose: 123, canvas: { remove: 123 } }, 'webgl2')
})

test('matched-particle-workload guards own options.graph, sparse passes, and own texture dimension params', async () => {
    const renderer = {
        async _createRuntime() {
            return { compilePrograms() {} }
        },
    }
    installMatchedParticleWorkload(renderer, 1024)

    const validGraph = {
        textures: new Map([['global_xyz_node_2', { width: { param: 'stateSize_node_2' }, height: { param: 'stateSize_node_2' } }]]),
        passes: [{ uniforms: { stateSize: 1024, stateSize_node_2: 1024 } }],
    }
    await assert.rejects(
        () => renderer._createRuntime('', Object.create({ graph: validGraph })),
        TypeError,
    )
    await assert.rejects(
        () => renderer._createRuntime('', {
            graph: {
                textures: validGraph.textures,
                passes: sparseWithProto(1, { 0: { uniforms: { stateSize: 1024, stateSize_node_2: 1024 } } }),
            },
        }),
        TypeError,
    )
    await assert.rejects(
        () => renderer._createRuntime('', {
            graph: {
                textures: new Map([[
                    'global_xyz_node_2',
                    { width: Object.create({ param: 'stateSize_node_2' }), height: { param: 'stateSize_node_2' } },
                ]]),
                passes: validGraph.passes,
            },
        }),
        /scoped size/,
    )

    // Overflowing stateSize * stateSize rejected before allocation or multiplication
    assert.throws(
        () => installMatchedParticleWorkload(renderer, 2 ** 30),
        { name: 'RangeError', message: /stateSize\*stateSize exceeds safe integer/i },
    )
    assert.throws(
        () => readMatchedParticleCount({
            graph: validGraph,
            surfaces: new Map([['xyz_node_2', { read: 'p' }]]),
            backend: { textures: new Map([['p', { width: 1024, height: 1024 }]]) },
        }, 2 ** 30),
        { name: 'RangeError', message: /stateSize\*stateSize exceeds safe integer/i },
    )

    // Array pipeline returned by _createRuntime rejected, and non-undefined falsy nextGraph validated
    const arrPipelineRenderer = {
        async _createRuntime() {
            return Object.assign([], { compilePrograms() {} })
        },
    }
    installMatchedParticleWorkload(arrPipelineRenderer, 1024)
    await assert.rejects(
        () => arrPipelineRenderer._createRuntime('', { graph: validGraph }),
        { name: 'TypeError', message: /installMatchedParticleWorkload requires pipeline\.compilePrograms\(\)/ },
    )
    const okPipeline = await renderer._createRuntime('', { graph: validGraph })
    assert.doesNotThrow(() => okPipeline.compilePrograms(undefined))
    assert.throws(() => okPipeline.compilePrograms(null), { name: 'TypeError', message: /matched particle workload requires a graph object/ })
    assert.throws(() => okPipeline.compilePrograms(0), { name: 'TypeError', message: /matched particle workload requires a graph object/ })

    // Sparse graph.textures array cannot spoof scoped texture from Array.prototype
    const spoofedEntry = ['global_xyz_node_2', { width: { param: 'stateSize_node_2' }, height: { param: 'stateSize_node_2' } }]
    const sparseTextures = sparseWithProto(1, { 0: spoofedEntry })
    await assert.rejects(
        () => renderer._createRuntime('', { graph: { textures: sparseTextures, passes: validGraph.passes } }),
        /one scoped particle texture/,
    )

    // readMatchedParticleCount rejects array backend and inherited surface.read / texture.width / texture.height
    assert.throws(
        () => readMatchedParticleCount({
            graph: validGraph,
            surfaces: new Map([['xyz_node_2', { read: 'p' }]]),
            backend: Object.assign([], { textures: new Map([['p', { width: 1024, height: 1024 }]]) }),
        }, 1024),
        { name: 'TypeError', message: /readMatchedParticleCount requires a pipeline with graph, surfaces, and backend\.textures/ },
    )
    assert.throws(
        () => readMatchedParticleCount({
            graph: validGraph,
            surfaces: new Map([['xyz_node_2', Object.create({ read: 'p' })]]),
            backend: { textures: new Map([['p', { width: 1024, height: 1024 }]]) },
        }, 1024),
        /Expected a 1024x1024 particle texture/,
    )
    assert.throws(
        () => readMatchedParticleCount({
            graph: validGraph,
            surfaces: new Map([['xyz_node_2', { read: 'p' }]]),
            backend: { textures: new Map([['p', Object.create({ width: 1024, height: 1024 })]]) },
        }, 1024),
        /Expected a 1024x1024 particle texture/,
    )
    assert.throws(
        () => readMatchedParticleCount({
            graph: validGraph,
            surfaces: new Map([['xyz_node_2', { read: 'p' }]]),
            backend: { textures: new Map([['p', Object.assign([], { width: 1024, height: 1024 })]]) },
        }, 1024),
        /Expected a 1024x1024 particle texture/,
    )
})

test('portable-delivery-reference reads own options and validates expectedIds and fetcher upfront', async () => {
    const reference = { version: '2.0.0', source: '1'.repeat(40) }
    let fetched = false
    const badFetcher = () => {
        fetched = true
        throw new Error('should not fetch')
    }
    await assert.rejects(
        () => fetchDeliveryReference(
            'nonexistent-dest',
            Object.create({ ...reference, expectedIds: [], fetcher: badFetcher }),
        ),
        /2\.x release/,
    )
    await assert.rejects(
        () => fetchDeliveryReference('nonexistent-dest', {
            ...reference,
            expectedIds: 'not-an-array',
            fetcher: badFetcher,
        }),
        TypeError,
    )
    await assert.rejects(
        () => fetchDeliveryReference('nonexistent-dest', {
            ...reference,
            expectedIds: [],
            fetcher: null,
        }),
        /fetcher must be a function/i,
    )
    assert.equal(fetched, false)
})

test('seeded-draw-log-hooks rejects array results, inherited source, and Symbol source', async () => {
    const url = 'file:///repo/shaders/src/lang/draws.js'
    await assert.rejects(
        () => seededDrawLogLoad(url, {}, async () => Object.create({ source: 'export function drawU32(seed, key) {}' })),
        TypeError,
    )
    await assert.rejects(
        () => seededDrawLogLoad(url, {}, async () => Object.assign([], { source: 'export function drawU32(seed, key) {}' })),
        TypeError,
    )
    await assert.rejects(
        () => seededDrawLogLoad(url, {}, async () => ({ source: Symbol('src') })),
        TypeError,
    )
})

test('framing-corpus-lifecycle guards unprintable formatVal, MAX_SAFE_INTEGER expectedFrame, Symbol frame/time diagnostics, and invalid createRenderer return', async () => {
    const unprintable = Object.create(null)
    await assert.rejects(
        () => renderCaseAtFrame({}, unprintable),
        err => err instanceof RangeError && /\[unprintable\]/.test(err.message),
    )
    await assert.rejects(
        () => renderCaseAtFrame({}, 0, Number.MAX_SAFE_INTEGER),
        RangeError,
    )
    await assert.rejects(
        () => runIsolatedCase(() => ({}), { dsl: 'render(o0)', backend: 'webgl2', expectedFrame: Number.MAX_SAFE_INTEGER }),
        RangeError,
    )

    const symBeforeRenderer = {
        pipeline: { frameIndex: Symbol('before'), backend: {} },
        render: async () => {},
    }
    await assert.rejects(
        () => renderCaseAtFrame(symBeforeRenderer, 0, 0),
        /Expected pipeline\.frameIndex === 0 before render, got Symbol\(before\)/,
    )

    const makeSymTraceRenderer = ({ beginFrameVal = 0, beginTimeVal = 0, passFrameVal = 0, passTimeVal = 0, afterFrame = 1 }) => {
        const backend = {
            beginFrame() {},
            executePass() {},
        }
        const pipeline = {
            frameIndex: 0,
            backend,
            graph: { passes: [{}] },
            globalUniforms: { frame: passFrameVal, time: passTimeVal },
        }
        return {
            pipeline,
            async render() {
                backend.beginFrame({ globalUniforms: { frame: beginFrameVal, time: beginTimeVal } })
                backend.executePass()
                pipeline.frameIndex = afterFrame
            },
        }
    }

    await assert.rejects(
        () => renderCaseAtFrame(makeSymTraceRenderer({ beginFrameVal: Symbol('bf') }), 0, 0),
        /Expected beginFrame globalUniforms\.frame === 0, observed \[Symbol\(bf\)\]/,
    )
    await assert.rejects(
        () => renderCaseAtFrame(makeSymTraceRenderer({ beginTimeVal: Symbol('bt') }), 0, 0),
        /Expected beginFrame globalUniforms\.time === 0, observed \[Symbol\(bt\)\]/,
    )
    await assert.rejects(
        () => renderCaseAtFrame(makeSymTraceRenderer({ passFrameVal: Symbol('pf') }), 0, 0),
        /Expected executePass globalUniforms\.frame === 0, observed \[Symbol\(pf\)\]/,
    )
    await assert.rejects(
        () => renderCaseAtFrame(makeSymTraceRenderer({ passTimeVal: Symbol('pt') }), 0, 0),
        /Expected executePass globalUniforms\.time === 0, observed \[Symbol\(pt\)\]/,
    )
    await assert.rejects(
        () => renderCaseAtFrame(makeSymTraceRenderer({ afterFrame: Symbol('af') }), 0, 0),
        /Expected pipeline\.frameIndex === 1 after render, got Symbol\(af\)/,
    )

    await assert.rejects(
        () => runIsolatedCase(() => null, { dsl: 'render(o0)', backend: 'webgl2' }),
        err => err instanceof TypeError && /createRenderer must return a renderer with compile\(\)/.test(err.message),
    )
    await assert.rejects(
        () => runIsolatedCase(() => ({}), { dsl: 'render(o0)', backend: 'webgl2' }),
        err => err instanceof TypeError && /createRenderer must return a renderer with compile\(\)/.test(err.message),
    )
})

test('framing-corpus-lifecycle rejects primitive/array pipeline or backend and guards own globalUniforms/clock; matched-particle-workload rejects NUL texture/read IDs', async () => {
    await assert.rejects(
        () => renderCaseAtFrame({ pipeline: 123, render: async () => {} }, 0, 0),
        /no compiled pipeline\/backend/,
    )
    await assert.rejects(
        () => renderCaseAtFrame({ pipeline: { backend: [] }, render: async () => {} }, 0, 0),
        /no compiled pipeline\/backend/,
    )

    // Primitive globalUniforms must not throw TypeError from `'time' in ...`
    const makePrimitiveUniformsRenderer = (beginUniforms, passUniforms) => {
        const backend = { beginFrame() {}, executePass() {} }
        const pipeline = {
            frameIndex: 0,
            backend,
            graph: { passes: [{}] },
            globalUniforms: passUniforms,
        }
        return {
            pipeline,
            async render() {
                backend.beginFrame({ globalUniforms: beginUniforms })
                backend.executePass()
                pipeline.frameIndex = 1
            },
        }
    }
    await assert.rejects(
        () => renderCaseAtFrame(makePrimitiveUniformsRenderer('not-an-object', { frame: 0, time: 0 }), 0, 0),
        /Expected beginFrame globalUniforms\.frame === 0, observed \[undefined\]/,
    )
    await assert.rejects(
        () => renderCaseAtFrame(makePrimitiveUniformsRenderer({ frame: 0, time: 0 }, 42), 0, 0),
        /Expected executePass globalUniforms\.frame === 0, observed \[undefined\]/,
    )

    // Inherited Object.prototype frame/time/stepsSinceStart must not spoof or corrupt observations
    const protoKeys = { frame: 0, time: 99, stepsSinceStart: 99 }
    for (const [k, v] of Object.entries(protoKeys)) {
        Object.defineProperty(Object.prototype, k, { value: v, configurable: true, writable: true })
    }
    try {
        const backend = { beginFrame() {}, executePass() {} }
        const pipeline = {
            frameIndex: 0,
            backend,
            graph: { passes: [{}] },
            globalUniforms: {},
            clock: {},
        }
        const protoRenderer = {
            pipeline,
            async render() {
                backend.beginFrame({ globalUniforms: {} })
                backend.executePass()
                pipeline.frameIndex = 1
            },
        }
        await assert.rejects(
            () => renderCaseAtFrame(protoRenderer, 0, 0),
            /Expected beginFrame globalUniforms\.frame === 0, observed \[undefined\]/,
        )

        const okBackend = { beginFrame() {}, executePass() {} }
        const okPipeline = {
            frameIndex: 0,
            backend: okBackend,
            graph: { passes: [{}] },
            globalUniforms: { frame: 0, time: 0 },
            clock: {},
        }
        const okRenderer = {
            pipeline: okPipeline,
            async render() {
                okBackend.beginFrame({ globalUniforms: { frame: 0, time: 0 } })
                okBackend.executePass()
                okPipeline.frameIndex = 1
            },
        }
        const trace = await renderCaseAtFrame(okRenderer, 0, 0)
        assert.deepEqual(trace.beginFrames, [0])
        assert.deepEqual(trace.passFrames, [0])
    } finally {
        for (const k of Object.keys(protoKeys)) delete Object.prototype[k]
    }

    // Real SimulationClock exposes stepsSinceStart as a class prototype getter and must enforce the single-frame check
    const makeRealClockRenderer = (stepsToAdvance) => {
        const backend = { beginFrame() {}, executePass() {} }
        const clock = new SimulationClock(10)
        const pipeline = {
            frameIndex: 0,
            backend,
            graph: { passes: [{}] },
            globalUniforms: { frame: 0, time: 0 },
            clock,
        }
        return {
            pipeline,
            async render() {
                for (let k = 0; k < stepsToAdvance; k++) {
                    clock.advance(0.1 + k * clock.stepSize)
                }
                backend.beginFrame({ globalUniforms: { frame: 0, time: 0 } })
                backend.executePass()
                pipeline.frameIndex = 1
            },
        }
    }
    await renderCaseAtFrame(makeRealClockRenderer(1), 0, 0)
    await assert.rejects(
        () => renderCaseAtFrame(makeRealClockRenderer(2), 0, 0),
        /Expected single-frame simulation render \(stepsSinceStart in \{0, 1\}\), got 2/,
    )

    // matched-particle-workload must reject NUL bytes in particle texture IDs and surface.read IDs
    const nulTexPipeline = {
        graph: { textures: [['global_xyz_node_a\0b', { width: { param: 'stateSize_a' }, height: { param: 'stateSize_a' } }]] },
        surfaces: new Map([['xyz_node_a\0b', { read: 'tex0' }]]),
        backend: { textures: new Map([['tex0', { width: 4, height: 4 }]]) },
    }
    assert.throws(
        () => readMatchedParticleCount(nulTexPipeline, 4),
        /must have one scoped particle texture/,
    )

    const nulReadPipeline = {
        graph: { textures: [['global_xyz_node_a', { width: { param: 'stateSize_a' }, height: { param: 'stateSize_a' } }]] },
        surfaces: new Map([['xyz_node_a', { read: 'tex\0bad' }]]),
        backend: { textures: new Map([['tex\0bad', { width: 4, height: 4 }]]) },
    }
    assert.throws(
        () => readMatchedParticleCount(nulReadPipeline, 4),
        /Expected a 4x4 particle texture, got undefinedxundefined/,
    )
})
