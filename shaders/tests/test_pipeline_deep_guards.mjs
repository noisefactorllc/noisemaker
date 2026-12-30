import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {
    Pipeline,
    graphPrograms,
    assertCubemapSupported,
    sceneHistoryWriters,
} from '../src/runtime/pipeline.js'

function withPrototypePollutionSync(proto, descriptors, fn) {
    const keys = Reflect.ownKeys(descriptors)
    const saved = []
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        saved[i] = [key, Object.getOwnPropertyDescriptor(proto, key)]
    }
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        const desc = descriptors[key]
        const isPropDesc = desc && typeof desc === 'object' && !ArrayBuffer.isView(desc) &&
            (Object.hasOwn(desc, 'get') || Object.hasOwn(desc, 'set') || Object.hasOwn(desc, 'value'))
        Object.defineProperty(proto, key, isPropDesc
            ? { configurable: true, ...desc }
            : { value: desc, writable: true, enumerable: false, configurable: true })
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const entry = saved[i]
            const key = entry[0]
            const prev = entry[1]
            if (prev === undefined) {
                delete proto[key]
            } else {
                Object.defineProperty(proto, key, prev)
            }
        }
    }
}

function makeHostileArray(lengthValue) {
    return new Proxy([], {
        get(target, prop, receiver) {
            if (prop === 'length') return lengthValue
            if (prop === '0') throw new Error(`unbounded loop accessed index 0 on length=${String(lengthValue)}`)
            return Reflect.get(target, prop, receiver)
        },
        getOwnPropertyDescriptor(target, prop) {
            if (prop === '0') throw new Error(`unbounded loop probed index 0 on length=${String(lengthValue)}`)
            return Reflect.getOwnPropertyDescriptor(target, prop)
        },
        has(target, prop) {
            if (prop === '0') throw new Error(`unbounded loop checked index 0 on length=${String(lengthValue)}`)
            return Reflect.has(target, prop)
        },
    })
}

test('pipeline.js: rejects cross-realm ArrayBuffer views in plain-record, constructor options, and resolveDimension options', () => {
    const foreignOpts = vm.runInNewContext(`
        const v = new Float32Array(2);
        v.texturePooling = true;
        v.min = 32;
        v;
    `)
    const p = new Pipeline({ passes: [], textures: new Map() }, null, foreignOpts)
    assert.equal(p.texturePooling, false)
    assert.equal(p.resolveDimension(8, 256, {}, foreignOpts), 8)

    const foreignDraw = vm.runInNewContext(`
        const v = new Float32Array(2);
        v.ir = { environment: { previousFrame: true, surface: 'o0' } };
        v;
    `)
    assert.equal(sceneHistoryWriters([foreignDraw], []), null)
    assert.doesNotThrow(() => assertCubemapSupported({ sceneDraws: [foreignDraw, foreignDraw] }))
})

test('pipeline.js: bounds external array lengths in sceneHistoryWriters, assertCubemapSupported, isAutomationConfig, _withRotationRadians, collectDefaultUniforms, getAudioInputRequirements, and textureUsageCovers', () => {
    const p = new Pipeline({ passes: [], textures: new Map() }, { resolveUsage: () => 1 }, {})
    for (const badLen of [Infinity, 0x100000000, Number.NaN, -1]) {
        const hostile = makeHostileArray(badLen)
        assert.equal(sceneHistoryWriters(hostile, []), null)
        assert.doesNotThrow(() => assertCubemapSupported({ sceneDraws: hostile }))
        assert.equal(p.isAutomationConfig(hostile), false)
        const pass = { uniforms: { rotation: hostile } }
        assert.equal(p._withRotationRadians(pass), pass)
        p.graph = { passes: hostile, textures: new Map() }
        assert.deepEqual(Object.keys(p.collectDefaultUniforms()), [])
        assert.deepEqual(p.getAudioInputRequirements(), { needsLegacy: false, needsLegacyRaw: false, selected: [] })
        assert.equal(p.textureUsageCovers({ usage: 1 }, hostile), true)
    }
})

test('pipeline.js: survives Array.prototype pollution across sceneHistoryWriters, getAudioInputRequirements, refreshMipTargets, analyzeSimulation, buildTexturePoolingPlan, releaseRegroupedTextures, and getResourcePlan', () => {
    const draws = [{ ir: { environment: { previousFrame: true, surface: 'o0' } } }]
    const passes = [
        { id: 'p0', inputs: {}, outputs: { color: 'global_o0' }, uniforms: { amp: { type: 'Audio', band: 1, id: 'mic1', name: 'Mic', channel: 1 } } },
        { id: 'p1', inputs: { src: 't0' }, outputs: { color: 't1' } },
        { id: 'p2', inputs: { src: 't1' }, outputs: { color: 't0' } },
    ]
    const textures = new Map([
        ['global_o0', { width: 16, height: 16, format: 'rgba8unorm', mipmaps: true }],
        ['t0', { width: 16, height: 16, format: 'rgba8unorm', mipmaps: true }],
        ['t1', { width: 16, height: 16, format: 'rgba8unorm' }],
        ['pA', { width: 16, height: 16, format: 'rgba8unorm' }],
        ['pB', { width: 16, height: 16, format: 'rgba8unorm' }],
    ])
    const allocations = new Map([['pA', 'phys_0'], ['pB', 'phys_0']])
    const backendRec = { width: 16, height: 16, format: 'rgba8unorm' }
    const destroyed = []
    const backend = {
        textures: new Map([
            ['pA', backendRec],
            ['pB', backendRec],
            ['t0', { width: 16, height: 16, format: 'rgba8unorm' }],
        ]),
        destroyTexture(id) {
            Object.defineProperty(destroyed, destroyed.length, {
                value: id,
                writable: true,
                enumerable: true,
                configurable: true,
            })
            this.textures.delete(id)
        },
    }
    const graph = {
        passes: [
            { id: 'a', inputs: {}, outputs: { color: 'pA' } },
            { id: 'b', inputs: { src: 'pA' }, outputs: { color: 'pB' } },
        ],
        textures,
        allocations,
    }
    const p = new Pipeline(graph, backend, { texturePooling: true })
    p.surfaces = new Map([['o0', { read: 'o0_r', write: 'o0_w' }]])
    p._mipTargets = []
    const prevAliases = new Map([['pA', 'pA'], ['pB', 'pA']])
    const nextAliases = new Map([['pA', 'pA']])
    const emptyTextures = new Map()

    let history
    let audioReqs
    let aliases
    let plan
    let sim
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('push poisoned') },
        map() { throw new Error('map poisoned') },
        filter() { throw new Error('filter poisoned') },
        some() { throw new Error('some poisoned') },
        every() { throw new Error('every poisoned') },
        includes() { throw new Error('includes poisoned') },
        find() { throw new Error('find poisoned') },
        findIndex() { throw new Error('findIndex poisoned') },
        sort() { throw new Error('sort poisoned') },
        join() { throw new Error('join poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('0 setter poisoned') }, get() { return 999 } },
    }, () => {
        history = sceneHistoryWriters(draws, passes)
        p.refreshMipTargets()
        aliases = p.buildTexturePoolingPlan()
        plan = p.getResourcePlan()
        p.releaseRegroupedTextures(prevAliases, nextAliases)
        p.graph = { passes, textures: emptyTextures }
        audioReqs = p.getAudioInputRequirements()
        sim = p.analyzeSimulation()
    })
    assert.equal(history.get('o0').remaining, 1)
    assert.deepEqual(p._mipTargets, ['o0_r', 'o0_w', 't0'])
    assert.equal(aliases.get('pA'), 'pA')
    assert.equal(aliases.get('pB'), 'pA')
    assert.equal(plan.sharedTextures.length, 1)
    assert.equal(audioReqs.selected.length, 1)
    assert.equal(sim.stepPasses.size, 2)
})

function withFrameSlotGuards(fn) {
    const length = Array.prototype.length
    const slot = { set() { throw new Error('inherited frame slot') }, get() { throw new Error('read empty frame slot') } }
    try {
        return withPrototypePollutionSync(Array.prototype, { 0: slot, 1: slot }, fn)
    } finally {
        Array.prototype.length = length
    }
}

test('frame state records and clears read and write keys under inherited slot setters', () => {
    const p = new Pipeline({ passes: [], textures: new Map() }, { textures: new Map([['a', 1], ['b', 2]]) })
    p.surfaces = new Map([['o0', { read: 'a', write: 'c' }], ['o1', { read: 'b', write: 'd' }]])
    const first = withFrameSlotGuards(() => p.getFrameState())
    assert.deepEqual([first.surfaces.o0, first.surfaces.o1, first.writeSurfaces.o1], [1, 2, 'd'])
    p.surfaces.clear()
    const next = p.getFrameState()
    assert.equal(next.surfaces.o1, undefined)
    assert.equal(next.writeSurfaces.o0, undefined)
})

test('cubemap readback owns each result even on a reused face list', async () => {
    const p = new Pipeline({ passes: [], textures: new Map() }, { readPixels: () => ++reads })
    let reads = 0
    p.width = p.height = 1
    p.surfaces.set('o0', { read: 'output' })
    p.setUniform = () => {}
    p.renderPaced = () => null
    const proto = Object.create(Array.prototype)
    const slot = { set() { throw new Error('inherited cube slot') } }
    Object.defineProperties(proto, { 0: slot, 1: slot })
    const faces = Object.setPrototypeOf(new Array(6), proto)
    p._cubeFaces = faces
    assert.equal(await p.renderCubemap({ size: 1 }), faces)
    assert.deepEqual([...faces], [1, 2, 3, 4, 5, 6])
})

test('draw sequence captures boundaries before a frame opens despite inherited slots', async () => {
    const draws = [{ passIndex: 0 }, { passIndex: 1 }]
    const p = new Pipeline({ passes: [{}, {}], textures: new Map(), sceneDraws: draws }, null)
    const opened = new Error('opened')
    p._prepareSceneHistory = () => null
    p._openFrame = () => { throw opened }
    await assert.rejects(withFrameSlotGuards(() => p.renderSceneSequence(0, draws, () => {})), opened)
})

test('upload snapshots defer new work and ignore overridden map iterators', () => {
    const seen = []
    const next = { canvas: {}, nodeId: 'next' }
    const p = new Pipeline({ passes: [], textures: new Map() }, {
        updateTextureFromSource(id) {
            seen.push(id)
            p._pendingAsyncUploads.set('later', next)
        },
    })
    p._pendingAsyncUploads.set('first', { canvas: {}, nodeId: 'a' })
    p._pendingAsyncUploads.set('second', { canvas: {}, nodeId: 'b' })
    p._pendingAsyncUploads.entries = () => { throw new Error('unexpected entries') }
    p._flushPendingAsyncUploads()
    assert.deepEqual(seen, ['first', 'second'])
    assert.equal(p._pendingAsyncUploads.size, 1)
    assert.equal(p._pendingAsyncUploads.get('later'), next)
})

test('scene pass lookup ignores holes and inherited array operations', () => {
    const passes = new Array(2)
    passes[1] = { inputs: { source: 'scene_color' }, nodeId: 'n', stateId: 'stable' }
    Object.setPrototypeOf(passes, Object.create(Array.prototype, {
        0: { get() { throw new Error('inherited pass') } },
    }))
    const pipeline = Object.create(Pipeline.prototype)
    pipeline.graph = { passes }
    const fail = () => { throw new Error('inherited pass lookup') }
    const result = withPrototypePollutionSync(Array.prototype, {
        findIndex: fail, includes: fail, find: fail, some: fail,
    }, () => [pipeline.sceneStartIndex(), pipeline.isCurrentKey('scene_color'), pipeline.stateIdOf('n')])
    assert.deepEqual(result, [1, true, 'stable'])
})

test('program replacement preserves build order without inherited array methods', async () => {
    const previous = { previous: true }
    const next = { next: true }
    const pipeline = Object.create(Pipeline.prototype)
    let retired
    const programs = new Map([['sample', previous], ['scene_view', {}]])
    pipeline.backend = {
        programs,
        buildProgram: () => next,
        releaseProgram(program) { retired = program },
    }
    const fail = () => { throw new Error('inherited build operation') }
    const specs = [['sample', {}]]
    specs[Symbol.iterator] = fail
    const pending = withPrototypePollutionSync(Array.prototype, { map: fail },
        () => pipeline.preparePrograms(specs))
    const staged = await pending
    const installed = withPrototypePollutionSync(Array.prototype, { map: fail, entries: fail, filter: fail }, () => {
        staged.install(true)
        return graphPrograms(programs)
    })
    assert.deepEqual([...installed.keys()], ['sample'])
    assert.equal(installed.get('sample'), next)
    assert.equal(retired, previous)
})

test('frame uniforms write own slots and skip inherited tile coordinates', () => {
    const pipeline = Object.create(Pipeline.prototype)
    const slots = () => Object.setPrototypeOf(new Array(2), Object.create(Array.prototype, {
        0: { get() { throw new Error('inherited coordinate') }, set() { throw new Error('inherited write') } },
    }))
    const globals = { resolution: slots(), tileOffset: slots(), fullResolution: slots() }
    Object.assign(pipeline, {
        globalUniforms: globals, width: 32, height: 16, externalState: {},
        viewContext: { held: true }, writeViewGlobals() {},
        _tileOffset: slots(), _fullResolution: slots(),
    })
    pipeline._tileOffset[1] = 3
    pipeline._fullResolution[1] = 64
    pipeline.updateGlobalUniforms(0, 0)
    assert.deepEqual([...globals.resolution], [32, 16])
    assert.deepEqual([...globals.tileOffset], [0, 3])
    assert.deepEqual([...globals.fullResolution], [32, 64])
    assert.equal(globals.aspect, 0.5)
})
