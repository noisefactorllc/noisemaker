import test from 'node:test'
import assert from 'node:assert/strict'
import {
    auditInheritedParticleStateSize,
    findParticleEmitterSegments,
} from '../../scripts/lib/legacy-statesize-ref.mjs'

test('findParticleEmitterSegments guards null or non-object AST inputs', () => {
    assert.deepEqual(findParticleEmitterSegments(null), [])
    assert.deepEqual(findParticleEmitterSegments(undefined), [])
    assert.deepEqual(findParticleEmitterSegments({ plans: null }), [])
})

test('auditInheritedParticleStateSize guards null options, null pass/emitter entries, and prototype lookup keys', () => {
    const nullOpts = auditInheritedParticleStateSize(null)
    assert.equal(nullOpts.ok, false)

    const nullEntries = auditInheritedParticleStateSize({
        passes: [
            null,
            { id: 'p0', nodeId: 'n0', effectKey: 'render/pointsEmit', effectFunc: 'pointsEmit', uniforms: { stateSize: 64, stateSize_n0: 64 } },
            { id: 'p1', nodeId: 'n1', effectKey: 'points/flow', effectFunc: 'flow', inheritsStateSize: true, uniforms: { stateSize: 64, stateSize_n0: 64 } },
        ],
        textures: {},
        backendTextures: {},
        expectedEmitters: [null],
        activeDefs: {},
    })
    assert.equal(nullEntries.ok, false)
    assert.ok(nullEntries.problems.some(p => p.includes('graph pass entry must be an object')), nullEntries.problems.join('\n'))
    assert.ok(nullEntries.problems.some(p => p.includes('expectedEmitters[0] must be an object')), nullEntries.problems.join('\n'))

    const protoCheck = auditInheritedParticleStateSize({
        passes: [
            { id: 'p0', nodeId: 'n0', effectKey: 'toString', effectFunc: 'pointsEmit', uniforms: { stateSize: 64, stateSize_n0: 64 } },
            { id: 'p1', nodeId: 'n1', effectKey: 'points/flow', effectFunc: 'flow', inheritsStateSize: true, uniforms: { stateSize: 64, stateSize_n0: 64 } },
        ],
        textures: {},
        backendTextures: {},
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: {},
    })
    assert.equal(protoCheck.ok, false)
    assert.ok(protoCheck.problems.some(p => p.includes('active edition definition missing for toString')), protoCheck.problems.join('\n'))
})
