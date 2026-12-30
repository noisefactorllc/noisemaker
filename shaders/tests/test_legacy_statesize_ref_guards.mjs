import test from 'node:test'
import assert from 'node:assert/strict'
import { composePointMotion } from '../src/runtime/point-motion.js'
import {
    applyLegacy1xReferenceStateSize,
    auditInheritedParticleStateSize,
    findParticleEmitterSegments,
    validateLegacy1xReferenceStateSize,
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

test('findParticleEmitterSegments handles null-prototype Ident.name and Number.value without throwing', () => {
    const nullProto = Object.create(null)
    const segs = findParticleEmitterSegments({
        plans: [{
            chain: [
                { type: 'Call', name: 'render.pointsEmit', kwargs: { stateSize: { type: 'Ident', name: nullProto } } },
                { type: 'Call', name: 'render.pointsEmit', kwargs: { stateSize: { type: 'Number', value: nullProto } } },
                { type: 'Call', name: 'render.pointsEmit', kwargs: { stateSize: { type: 'Number', value: Symbol('sz') } } },
            ],
        }],
    })
    assert.equal(segs.length, 3)
    for (const seg of segs) {
        assert.equal(seg.writtenToken, null)
        assert.equal(seg.writtenValue, 256)
    }
})

test('applyLegacy1xReferenceStateSize rejects sparse emitterLines holes instead of leaking prototype indices', () => {
    const dsl = 'search synth, points, render\npointsEmit(stateSize: x64).flow().write(o0)\n'
    const sparseLines = new Array(2)
    sparseLines[0] = 2

    Object.defineProperty(Object.prototype, 1, { value: 2, configurable: true, writable: true })
    try {
        assert.throws(
            () => applyLegacy1xReferenceStateSize(dsl, { emitterLines: sparseLines }),
            TypeError,
        )
    } finally {
        delete Object.prototype[1]
    }
})

test('auditInheritedParticleStateSize handles non-string Map keys, null-proto lookups, inherited pass metadata, and unsafe diagnostic values', () => {
    const nullProto = Object.create(null)
    const throwingObj = {
        toString() {
            throw new Error('toString boom')
        },
        get [Symbol.toStringTag]() {
            throw new Error('tag boom')
        },
    }
    const cyclic = {}
    cyclic.self = cyclic

    // 1. Non-string keys in activeDefs Map (exercising suffix scan) and textures Map (exercising prefix scan + reverse check)
    const activeDefsMap = new Map([
        [Symbol('symKey'), { func: 'unrelated' }],
        [42, { func: 'other' }],
        [nullProto, { func: 'other2' }],
        ['render/pointsEmit', {
            textures: {
                global_state: { width: { param: 'stateSize' }, height: { param: 'stateSize' } },
            },
        }],
        ['custom/flow', {
            textures: {
                global_state: { width: { param: 'stateSize' }, height: { param: 'stateSize' } },
            },
        }],
    ])
    const texturesMap = new Map([
        [Symbol('nonStringTex'), { width: { param: 'stateSize_n0' }, height: { param: 'stateSize_n0' } }],
        [nullProto, { width: { param: 'stateSize_n0' }, height: { param: 'stateSize_n0' } }],
        ['global_state_n0', { width: { param: 64n }, height: { param: cyclic } }],
    ])

    const mapResult = auditInheritedParticleStateSize({
        passes: [
            { id: 'p0', nodeId: 'n0', effectKey: 'render/pointsEmit', effectFunc: 'pointsEmit', uniforms: { stateSize: 64, stateSize_n0: 64 } },
            { id: 'p1', nodeId: 'n1', effectKey: 'points/flow', effectFunc: 'flow', inheritsStateSize: true, uniforms: { stateSize: 64, stateSize_n0: 64 } },
        ],
        textures: texturesMap,
        backendTextures: { global_state_n0: { width: Symbol('w'), height: throwingObj } },
        surfaces: { state_n0: { read: nullProto } },
        frameReadTextures: { state_n0: nullProto },
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: activeDefsMap,
    })
    assert.equal(mapResult.ok, false)
    assert.ok(mapResult.problems.some(p => p.includes('width.param=64n')), mapResult.problems.join('\n'))
    assert.ok(mapResult.problems.some(p => p.includes('height.param=')), mapResult.problems.join('\n'))
    assert.ok(mapResult.problems.some(p => p.includes('GPU allocation Symbol(w)x')), mapResult.problems.join('\n'))

    // Also exercise missing global texture fallback scan over textures Map with non-string keys
    const missingGlobalResult = auditInheritedParticleStateSize({
        passes: [
            { id: 'p0', nodeId: 'n0', effectKey: 'render/pointsEmit', effectFunc: 'pointsEmit', uniforms: { stateSize: 64, stateSize_n0: 64 } },
            { id: 'p1', nodeId: 'n1', effectKey: 'points/flow', effectFunc: 'flow', inheritsStateSize: true, uniforms: { stateSize: 64, stateSize_n0: 64 } },
        ],
        textures: new Map([
            [Symbol('nonStringTex'), { width: { param: 'stateSize_n0' }, height: { param: 'stateSize_n0' } }],
            [42, { width: { param: 'stateSize_n0' }, height: { param: 'stateSize_n0' } }],
        ]),
        backendTextures: {},
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: activeDefsMap,
    })
    assert.equal(missingGlobalResult.ok, false)
    assert.ok(missingGlobalResult.problems.some(p => p.includes("expected stateSize texture 'global_state' missing")), missingGlobalResult.problems.join('\n'))

    // 2. Symbol / null-proto / throwing diagnostic fields + inherited ep.id / dp.id / dp.effectFunc
    const inheritedEmitter = Object.assign(Object.create({ id: 'LEAKED_EP_ID' }), {
        nodeId: Symbol('emitNode'),
        effectKey: nullProto,
        effectFunc: 'pointsEmit',
        inheritsStateSize: true,
        uniforms: { stateSize: nullProto },
    })
    const inheritedDownstream = Object.assign(Object.create({ id: 'LEAKED_DP_ID', effectFunc: 'LEAKED_FUNC' }), {
        nodeId: throwingObj,
        effectKey: 'points.flow',
        inheritsStateSize: Symbol('notBool'),
        uniforms: { stateSize: throwingObj },
    })
    const symResult = auditInheritedParticleStateSize({
        passes: [inheritedEmitter, inheritedDownstream],
        textures: {},
        backendTextures: {},
        surfaces: { state_n0: { read: nullProto } },
        frameReadTextures: { state_n0: nullProto },
        expectedEmitters: [{ stateSize: Symbol('expectedSz') }],
        activeDefs: {},
    })
    assert.equal(symResult.ok, false)
    assert.equal(symResult.problems.some(p => p.includes('LEAKED_EP_ID')), false, symResult.problems.join('\n'))
    assert.equal(symResult.problems.some(p => p.includes('LEAKED_DP_ID')), false, symResult.problems.join('\n'))
    assert.equal(symResult.problems.some(p => p.includes('LEAKED_FUNC')), false, symResult.problems.join('\n'))
    assert.ok(symResult.problems.some(p => p.includes('Symbol(emitNode)')), symResult.problems.join('\n'))
    assert.ok(symResult.problems.some(p => p.includes('Symbol(notBool)')), symResult.problems.join('\n'))
    assert.ok(symResult.problems.some(p => p.includes('Symbol(expectedSz)')), symResult.problems.join('\n'))
})

test('legacy-statesize-ref guards cyclic ASTs, NUL DSL inputs, non-string validation DSLs, and function JSON diagnostics', () => {
    const cyclicPlan = { chain: [{ type: 'Call', name: 'render.pointsEmit', kwargs: {} }] }
    cyclicPlan.self = cyclicPlan
    const segs = findParticleEmitterSegments({ plans: [cyclicPlan] })
    assert.equal(segs.length, 1)

    const validDsl = 'search synth, points, render\npointsEmit(stateSize: x64).flow().write(o0)\n'
    assert.throws(
        () => applyLegacy1xReferenceStateSize(`${validDsl}\0`),
        /without NUL bytes/i,
    )

    assert.deepEqual(
        validateLegacy1xReferenceStateSize(null, validDsl),
        ['originalDsl must be a non-empty string without NUL bytes'],
    )
    assert.deepEqual(
        validateLegacy1xReferenceStateSize(`${validDsl}\0`, validDsl),
        ['originalDsl must be a non-empty string without NUL bytes'],
    )
    assert.deepEqual(
        validateLegacy1xReferenceStateSize(validDsl, null),
        ['candidateRefDsl must be a non-empty string without NUL bytes'],
    )
    assert.deepEqual(
        validateLegacy1xReferenceStateSize(validDsl, `${validDsl}\0`),
        ['candidateRefDsl must be a non-empty string without NUL bytes'],
    )

    const fnDiagResult = auditInheritedParticleStateSize({
        passes: [
            { id: 'p0', nodeId: 'n0', effectKey: 'render/pointsEmit', effectFunc: 'pointsEmit', uniforms: { stateSize: 64, stateSize_n0: 64 } },
            { id: 'p1', nodeId: 'n1', effectKey: 'points/flow', effectFunc: 'flow', inheritsStateSize: true, uniforms: { stateSize: 64, stateSize_n0: 64 } },
        ],
        textures: {
            global_state_n0: { width: { param: () => {} }, height: { param: 'stateSize_n0' } },
        },
        backendTextures: { global_state_n0: { width: 64, height: 64 } },
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: {
            'render/pointsEmit': { textures: { global_state: { width: { param: 'stateSize' }, height: { param: 'stateSize' } } } },
            'points/flow': { textures: { global_state: { width: { param: 'stateSize' }, height: { param: 'stateSize' } } } },
        },
    })
    assert.equal(fnDiagResult.ok, false)
    assert.ok(fnDiagResult.problems.some(p => p.includes('width.param=() => {}')), fnDiagResult.problems.join('\n'))
})

test('legacy-statesize-ref rejects non-boolean requireChange and requireInheritsFlag options', () => {
    const validDsl = 'search synth, points, render\npointsEmit(stateSize: x64).flow().write(o0)\n'
    assert.throws(
        () => validateLegacy1xReferenceStateSize(validDsl, validDsl, { requireChange: 'yes' }),
        { name: 'TypeError', message: /requireChange must be a boolean/ },
    )
    const badAudit = auditInheritedParticleStateSize({
        passes: [{ id: 'p0', nodeId: 'n0', effectKey: 'render/pointsEmit', effectFunc: 'pointsEmit', uniforms: { stateSize: 64 } }],
        textures: {},
        backendTextures: {},
        expectedEmitters: [{ stateSize: 64 }],
        activeDefs: {},
        requireInheritsFlag: 'no',
    })
    assert.deepEqual(badAudit, {
        ok: false,
        problems: ['requireInheritsFlag must be a boolean'],
        auditedEmitters: 0,
        auditedPasses: 0,
        auditedTextures: 0,
    })
})

test('composed point motion audits each candidate and partial against its own emitter', () => {
    function graph(names) {
        const uniforms = { stateSize: 64, stateSize_emit: 64 }
        const outputs = { outXYZ: 'global_xyz_emit', outVel: 'global_vel_emit' }
        const passes = [{ id: 'emit_init', nodeId: 'emit', effectFunc: 'pointsEmit', uniforms, outputs }]
        const activeDefs = { pointsEmit: { textures: {} } }
        const textures = {}
        for (const key of ['global_xyz', 'global_vel']) {
            activeDefs.pointsEmit.textures[key] = { width: { param: 'stateSize' }, height: { param: 'stateSize' } }
            textures[key + '_emit'] = { width: { param: 'stateSize_emit' }, height: { param: 'stateSize_emit' } }
        }
        for (const name of names) {
            const nodeId = 'node_' + passes.length
            activeDefs[name] = { textures: {} }
            passes.push({
                id: nodeId + '_agent', nodeId, stateId: 'explicit_' + nodeId,
                effectKey: 'points.' + name, effectFunc: name, uniforms: { ...uniforms },
                inheritsStateSize: true, scopedParams: { particleDepth: 'particleDepth_emit' },
                inputs: { xyzTex: outputs.outXYZ, velTex: outputs.outVel }, outputs: { ...outputs },
            })
        }
        composePointMotion(passes, {}, textures, [])
        const backendTextures = Object.fromEntries(Object.keys(textures).map(k => [k, { width: 64, height: 64 }]))
        return { passes, textures, activeDefs, backendTextures, expectedEmitters: [{ stateSize: 64 }] }
    }
    for (const names of [['life', 'lenia'], ['flow', 'physical', 'lenia', 'lenia']]) {
        const input = graph(names)
        const result = auditInheritedParticleStateSize(input)
        assert.equal(result.ok, true, result.problems.join('; '))
        assert.equal(result.auditedTextures, Object.keys(input.textures).length)
    }
    function reject(change, message) {
        const input = graph(['flow', 'life', 'lenia'])
        change(input)
        const result = auditInheritedParticleStateSize(input)
        assert.equal(result.ok, false)
        assert.match(result.problems.join('; '), message)
    }
    reject(({ backendTextures, passes }) => {
        backendTextures[passes.at(-2).outputs.outXYZ].height = 128
    }, /partial_motionXYZ: GPU allocation 64x128/)
    reject(({ textures }) => { textures.node_1_motionVel.width = { param: 'stateSize_other' } }, /node_1_motionVel: width.param/)
    reject(({ textures }) => { delete textures.node_2_motionXYZ }, /node_2_motionXYZ missing/)
    reject(({ textures }) => { textures.node_99_motionXYZ = textures.global_xyz_emit }, /unexpected stateSize texture 'node_99_motionXYZ'/)
    reject(({ passes }) => { passes.at(-1).inputs.velocityA = 'node_99_motionVel' }, /unmatched inputs .*node_99_motionVel/)
    reject(({ passes }) => { passes[1].inputs.xyzTex = 'global_xyz_other' }, /does not read emitter/)
    reject(({ passes }) => { passes.at(-1).outputs.outVel = 'global_vel_other' }, /resolve its group back/)
    reject(({ passes }) => { passes.pop() }, /has no reduction/)
})
