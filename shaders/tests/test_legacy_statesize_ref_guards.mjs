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

test('findParticleEmitterSegments ignores inherited AST fields and sparse array holes', () => {
    const withProto = (key, value, fn) => {
        Object.defineProperty(Object.prototype, key, { value, configurable: true, writable: true })
        try {
            return fn()
        } finally {
            delete Object.prototype[key]
        }
    }

    // Sparse plans hole + inherited Object.prototype[0]
    const sparsePlans = new Array(1)
    assert.deepEqual(
        withProto(0, { chain: [{ type: 'Call', name: 'render.pointsEmit', kwargs: {} }] }, () =>
            findParticleEmitterSegments({ plans: sparsePlans })),
        [],
    )

    // Sparse chain hole + inherited Object.prototype[1]
    const sparseChain = new Array(2)
    sparseChain[0] = { type: 'Call', name: 'render.pointsEmit', kwargs: {} }
    const sparseChainSegs = withProto(1, { type: 'Call', name: 'points.flow', kwargs: {} }, () =>
        findParticleEmitterSegments({ plans: [{ chain: sparseChain }] }))
    assert.equal(sparseChainSegs.length, 1)
    assert.equal(sparseChainSegs[0].downstreamCalls.length, 0)

    // Inherited Call type and inherited stateSize AST arg fields
    const inheritedCall = Object.create({ type: 'Call', name: 'render.pointsEmit', kwargs: {} })
    const inheritedArg = Object.create({ type: 'Number', value: 64 })
    const segs = findParticleEmitterSegments({
        plans: [{
            chain: [
                inheritedCall,
                { type: 'Call', name: 'render.pointsEmit', kwargs: { stateSize: inheritedArg } },
            ],
        }],
    })
    assert.equal(segs.length, 1)
    assert.equal(segs[0].writtenToken, null)
    assert.equal(segs[0].writtenValue, 256)
})

test('auditInheritedParticleStateSize ignores inherited pass/def/surface fields and sparse arrays', () => {
    const withProto = (key, value, fn) => {
        Object.defineProperty(Object.prototype, key, { value, configurable: true, writable: true })
        try {
            return fn()
        } finally {
            delete Object.prototype[key]
        }
    }

    // Sparse pass hole + inherited Object.prototype[0]
    const sparsePasses = new Array(2)
    sparsePasses[1] = { id: 'p1', nodeId: 'n1', effectKey: 'points/flow', effectFunc: 'flow', inheritsStateSize: true, uniforms: { stateSize: 64, stateSize_n0: 64 } }
    const sparseResult = withProto(
        0,
        { id: 'p0', nodeId: 'n0', effectKey: 'render/pointsEmit', effectFunc: 'pointsEmit', uniforms: { stateSize: 64, stateSize_n0: 64 } },
        () => auditInheritedParticleStateSize({
            passes: sparsePasses,
            textures: {},
            backendTextures: {},
            expectedEmitters: [{ stateSize: 64 }],
            activeDefs: {},
        }),
    )
    assert.equal(sparseResult.ok, false)
    assert.ok(sparseResult.problems.some(p => p.includes('graph pass entry must be an object')), sparseResult.problems.join('\n'))
    assert.equal(sparseResult.auditedEmitters, 0)

    // Inherited pass.inputs/outputs, def.func, and surf.read must not be treated as own bindings
    const inheritedPass = Object.assign(Object.create({
        inputs: { tex: 'global_state_n0' },
        outputs: { out: 'global_state_n0' },
    }), {
        id: 'p0',
        nodeId: 'n0',
        effectKey: 'render/pointsEmit',
        effectFunc: 'pointsEmit',
        uniforms: { stateSize: 64, stateSize_n0: 64 },
    })
    const inheritedDef = Object.assign(Object.create({ func: 'flow' }), {
        textures: {
            global_state: { width: { param: 'stateSize' }, height: { param: 'stateSize' } },
        },
    })
    const inheritedSurface = Object.create({ read: 'gpu_tex_0' })
    const result = auditInheritedParticleStateSize({
        passes: [
            inheritedPass,
            { id: 'p1', nodeId: 'n1', effectKey: 'points/flow', effectFunc: 'flow', inheritsStateSize: true, uniforms: { stateSize: 64, stateSize_n0: 64 } },
        ],
        textures: {
            global_state_n0: { width: { param: 'stateSize_n0' }, height: { param: 'stateSize_n0' } },
        },
        backendTextures: { gpu_tex_0: { width: 64, height: 64 } },
        surfaces: { state_n0: inheritedSurface },
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: {
            'custom/unrelated': inheritedDef,
            'render/pointsEmit': {
                textures: {
                    global_state: { width: { param: 'stateSize' }, height: { param: 'stateSize' } },
                },
            },
        },
    })
    assert.equal(result.ok, false)
    assert.ok(result.problems.some(p => p.includes('active edition definition missing for points/flow')), result.problems.join('\n'))
    assert.ok(result.problems.some(p => p.includes('missing GPU backend allocation')), result.problems.join('\n'))
})
