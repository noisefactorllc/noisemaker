import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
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

test('the matched copies carry the authored workload and verified DSL', () => {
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
        const emitters = [...program.dsl.matchAll(/\.pointsEmit\(stateSize:\s*x(\d+)\)/g)]
        assert.deepEqual(emitters.map(([, size]) => Number(size)), [expected[id]])
        assert.equal(program.matchedParticleStateSize, expected[id])
        assert.equal(createHash('sha256').update(program.dsl).digest('hex'), program.dslSha256)
    }
})
