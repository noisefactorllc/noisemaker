import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { installMatchedParticleWorkload, readMatchedParticleCount } from './matched-particle-workload.js'

const surfaceId = 'global_xyz_node_2'
const sizeUniform = 'stateSize_node_2'

function graph() {
    const dimension = { param: sizeUniform }
    return {
        textures: new Map([[surfaceId, { width: dimension, height: dimension }]]),
        passes: [
            { uniforms: { stateSize: 1024, [sizeUniform]: 1024 } },
            { uniforms: { stateSize: 256, [sizeUniform]: 256 } },
            { uniforms: { stateSize: 512, stateSize_node_4: 512 } },
        ],
    }
}

test('the baseline fixture matches the particle count before initial allocation and live-edit compilation', async () => {
    const seen = []
    const renderer = {
        async _createRuntime(_dsl, options) {
            seen.push(options.graph)
            return { compilePrograms(candidate) { seen.push(candidate) } }
        },
    }
    installMatchedParticleWorkload(renderer, 1024)
    const pipeline = await renderer._createRuntime('', { graph: graph() })
    pipeline.compilePrograms(graph())

    for (const candidate of seen) {
        assert.deepEqual(candidate.passes.map(({ uniforms }) => uniforms), [
            { stateSize: 1024, [sizeUniform]: 1024 },
            { stateSize: 1024, [sizeUniform]: 1024 },
            { stateSize: 512, stateSize_node_4: 512 },
        ])
    }
    assert.equal(seen.length, 2)
})

test('the measured particle count requires a matching allocated surface', () => {
    const dimensions = { width: 256, height: 256 }
    const pipeline = {
        graph: graph(),
        surfaces: new Map([['xyz_node_2', { read: 'particle-read' }]]),
        backend: { textures: new Map([['particle-read', dimensions]]) },
    }
    assert.throws(() => readMatchedParticleCount(pipeline, 1024), /particle texture/)
    dimensions.width = 1024
    dimensions.height = 1024
    assert.equal(readMatchedParticleCount(pipeline, 1024), 1048576)
})

test('the matched fixture records each original DSL hash and authored particle size', () => {
    const fixture = new URL('./fixtures/w25/matched-particle-programs.json', import.meta.url)
    const { programs } = JSON.parse(readFileSync(fixture, 'utf8'))
    const expected = {
        'blaster:0BgVzw': 2048,
        'blaster:2ifcpA': 1024,
        'blaster:GyzQxg': 1024,
        'blaster:JSBacg': 2048,
        'blaster:u_8aBg': 1024,
    }
    assert.deepEqual(Object.keys(programs).sort(), Object.keys(expected))
    for (const [id, program] of Object.entries(programs)) {
        assert.deepEqual(Object.keys(program).sort(), ['dslSha256', 'matchedParticleStateSize'])
        assert.match(program.dslSha256, /^[a-f0-9]{64}$/)
        assert.equal(program.matchedParticleStateSize, expected[id])
    }
})

test('installMatchedParticleWorkload and readMatchedParticleCount validate renderer, pipeline, graph, and stateSize', async () => {
    for (const badRenderer of [null, undefined, 42, [], {}]) {
        assert.throws(
            () => installMatchedParticleWorkload(badRenderer, 1024),
            (err) => err instanceof TypeError && /renderer/i.test(err.message),
        )
    }

    const validRenderer = () => ({
        async _createRuntime() {
            return { compilePrograms() {} }
        },
    })
    for (const badSize of [0, -1, 1.5, NaN, Infinity, '1024', null, Symbol('size')]) {
        assert.throws(
            () => installMatchedParticleWorkload(validRenderer(), badSize),
            (err) => err instanceof RangeError && /stateSize/i.test(err.message),
        )
    }

    const missingOptionsRenderer = validRenderer()
    installMatchedParticleWorkload(missingOptionsRenderer, 1024)
    await assert.rejects(
        () => missingOptionsRenderer._createRuntime('', null),
        (err) => err instanceof TypeError && /graph/i.test(err.message),
    )
    await assert.rejects(
        () => missingOptionsRenderer._createRuntime('', { graph: { textures: null, passes: [] } }),
        (err) => err instanceof TypeError && /textures/i.test(err.message),
    )
    await assert.rejects(
        () => missingOptionsRenderer._createRuntime('', {
            graph: {
                textures: new Map([[Symbol('sym'), {}], [surfaceId, { width: { param: sizeUniform }, height: { param: sizeUniform } }]]),
                passes: [null, { uniforms: { stateSize: 1024, [sizeUniform]: 1024 } }],
            },
        }),
        (err) => err instanceof TypeError && /pass/i.test(err.message),
    )

    const badPipelineRenderer = {
        async _createRuntime() {
            return {}
        },
    }
    installMatchedParticleWorkload(badPipelineRenderer, 1024)
    await assert.rejects(
        () => badPipelineRenderer._createRuntime('', { graph: graph() }),
        (err) => err instanceof TypeError && /compilePrograms/i.test(err.message),
    )

    for (const badPipeline of [null, undefined, 42, {}, { graph: graph() }, { graph: graph(), surfaces: {} }]) {
        assert.throws(
            () => readMatchedParticleCount(badPipeline, 1024),
            (err) => err instanceof TypeError && /pipeline/i.test(err.message),
        )
    }
    const validPipeline = {
        graph: graph(),
        surfaces: new Map([['xyz_node_2', { read: 'particle-read' }]]),
        backend: { textures: new Map([['particle-read', { width: 1024, height: 1024 }]]) },
    }
    for (const badSize of [0, -1, 1.5, NaN, Infinity, '1024', Symbol('size')]) {
        assert.throws(
            () => readMatchedParticleCount(validPipeline, badSize),
            (err) => err instanceof RangeError && /stateSize/i.test(err.message),
        )
    }
})

test('matched-particle-workload rejects inherited graph collections, NUL scopes, and empty surface.read IDs', async () => {
    const renderer = {
        async _createRuntime() {
            return { compilePrograms() {} }
        },
    }
    installMatchedParticleWorkload(renderer, 1024)
    const base = graph()

    await assert.rejects(
        () => renderer._createRuntime('', {
            graph: Object.assign(Object.create({ textures: base.textures }), { passes: base.passes }),
        }),
        (err) => err instanceof TypeError && /textures/i.test(err.message),
    )

    await assert.rejects(
        () => renderer._createRuntime('', {
            graph: Object.assign(Object.create({ passes: base.passes }), { textures: base.textures }),
        }),
        (err) => err instanceof TypeError && /passes/i.test(err.message),
    )

    const nulScope = 'stateSize_\0node_2'
    await assert.rejects(
        () => renderer._createRuntime('', {
            graph: {
                textures: new Map([[surfaceId, { width: { param: nulScope }, height: { param: nulScope } }]]),
                passes: [{ uniforms: { stateSize: 1024, [nulScope]: 1024 } }],
            },
        }),
        /same scoped size/,
    )

    assert.throws(
        () => readMatchedParticleCount({
            graph: graph(),
            surfaces: new Map([['xyz_node_2', { read: '' }]]),
            backend: { textures: new Map([['', { width: 1024, height: 1024 }]]) },
        }, 1024),
        /Expected a 1024x1024 particle texture/,
    )
})
