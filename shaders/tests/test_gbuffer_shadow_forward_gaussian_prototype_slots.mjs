import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { GBufferConfig, geometryTargets } from '../src/rendering/gbuffer.js'
import { ShadowRenderer } from '../src/rendering/shadow-renderer.js'
import { buildForwardMeshShaders } from '../src/rendering/forward-shaders.js'

const TEST_DIR = fileURLToPath(new URL('.', import.meta.url))

function withArrayPrototypePollution(keys, fn) {
    const saved = []
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        saved[i] = [key, Object.getOwnPropertyDescriptor(Array.prototype, key)]
    }
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        const isIndex = typeof key === 'string' && /^\d+$/.test(key)
        Object.defineProperty(Array.prototype, key, isIndex
            ? {
                __proto__: null,
                configurable: true,
                get() { throw new Error(`poisoned Array.prototype[${key}] get`) },
                set() { throw new Error(`poisoned Array.prototype[${key}] set`) },
            }
            : {
                __proto__: null,
                configurable: true,
                writable: true,
                value() { throw new Error(`poisoned Array.prototype.${String(key)}`) },
            })
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const key = saved[i][0]
            const desc = saved[i][1]
            if (desc) Object.defineProperty(Array.prototype, key, Object.assign(Object.create(null), desc))
            else delete Array.prototype[key]
        }
    }
}

test('gbuffer.js loads SSAO kernels and runs geometryTargets without Array.prototype map/join/iterator', () => {
    const source = `
        import '../src/rendering/gbuffer.js'
        const origMap = Array.prototype.map
        const origJoin = Array.prototype.join
        const origIter = Array.prototype[Symbol.iterator]
        try {
            Array.prototype.map = () => { throw new Error('poisoned map') }
            Array.prototype.join = () => { throw new Error('poisoned join') }
            Array.prototype[Symbol.iterator] = () => { throw new Error('poisoned iterator') }
            const mod = await import('../src/rendering/gbuffer.js?fresh')
            const cfg = new mod.GBufferConfig(64, 64)
            const glsl = cfg.getSSAOShader('glsl')
            const wgsl = cfg.getSSAOShader('wgsl')
            const t1 = mod.geometryTargets(true, false)
            const t2 = mod.geometryTargets(false, true)
            console.log(JSON.stringify({ glslOk: glsl.includes('vec3(0.2024, 0.1417, 0.1932)'), wgslOk: wgsl.includes('vec3f(0.2024, 0.1417, 0.1932)'), t1: t1.length, t2: t2.length }))
        } finally {
            Array.prototype.map = origMap
            Array.prototype.join = origJoin
            Array.prototype[Symbol.iterator] = origIter
        }
    `
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', source], {
        cwd: TEST_DIR,
        encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    const parsed = JSON.parse(result.stdout.trim())
    assert.deepEqual(parsed, { glslOk: true, wgslOk: true, t1: 3, t2: 1 })

    let targets
    withArrayPrototypePollution(['map', 'join', Symbol.iterator, '0', '1', '2'], () => {
        targets = geometryTargets(true, false)
    })
    assert.equal(targets.length, 3)
    assert.equal(targets[0].cullMode, 'back')
    assert.equal(targets[2].cullMode, 'none')
})

test('gaussian-shaders.js loads all shader passes without Array.prototype map/join/iterator', () => {
    const source = `
        import '../src/rendering/gaussian-shaders.js'
        const origMap = Array.prototype.map
        const origJoin = Array.prototype.join
        const origIter = Array.prototype[Symbol.iterator]
        try {
            Array.prototype.map = () => { throw new Error('poisoned map') }
            Array.prototype.join = () => { throw new Error('poisoned join') }
            Array.prototype[Symbol.iterator] = () => { throw new Error('poisoned iterator') }
            const mod = await import('../src/rendering/gaussian-shaders.js?fresh')
            const keys = Object.keys(mod.gaussianPasses)
            console.log(JSON.stringify({
                count: keys.length,
                glslOk: mod.gaussianPasses.project.glsl.includes('uniform sampler2D positions;'),
                wgslOk: mod.gaussianPasses.visible.wgsl.includes('@group(0) @binding(4) var opaqueDepth: texture_2d<f32>;'),
            }))
        } finally {
            Array.prototype.map = origMap
            Array.prototype.join = origJoin
            Array.prototype[Symbol.iterator] = origIter
        }
    `
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', source], {
        cwd: TEST_DIR,
        encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout.trim()), { count: 7, glslOk: true, wgslOk: true })
})

test('forward-shaders.js buildForwardMeshShaders survives Array.prototype map/join/iterator/setter pollution', () => {
    let resultAlpha
    let resultAdd
    withArrayPrototypePollution(['map', 'join', 'push', Symbol.iterator, '0', '1', '2'], () => {
        resultAlpha = buildForwardMeshShaders({ instanced: false, hasSurface: true, hasFog: true, blendMode: 'alpha' })
        resultAdd = buildForwardMeshShaders({ instanced: true, hasSurface: false, hasFog: true, blendMode: 'add' })
    })
    assert.match(resultAlpha.glsl.fragment, /uniform mat4 u_viewMatrix;/)
    assert.match(resultAlpha.glsl.fragment, /uniform float u_fogDensity;/)
    assert.match(resultAlpha.wgsl.fragment, /u_fogMode: f32,/)
    assert.match(resultAlpha.wgsl.fragment, /u_opacity: f32,/)
    assert.deepEqual(resultAdd.blend, ['ONE', 'ONE'])
    assert.match(resultAdd.glsl.fragment, /uniform float u_opacity;/)
})

test('shadow-renderer.js loads SLOTS and executes constructor, plan, batch accept, and release without Array/Map/Set/Object pollution', () => {
    const loadScript = `
        import '../src/rendering/shadow-renderer.js'
        const origFrom = Array.from
        const origMap = Array.prototype.map
        const origIter = Array.prototype[Symbol.iterator]
        try {
            Array.from = () => { throw new Error('poisoned Array.from') }
            Array.prototype.map = () => { throw new Error('poisoned map') }
            Array.prototype[Symbol.iterator] = () => { throw new Error('poisoned iterator') }
            const mod = await import('../src/rendering/shadow-renderer.js?fresh')
            console.log(typeof mod.ShadowRenderer)
        } finally {
            Array.from = origFrom
            Array.prototype.map = origMap
            Array.prototype[Symbol.iterator] = origIter
        }
    `
    const loaded = spawnSync(process.execPath, ['--input-type=module', '--eval', loadScript], {
        cwd: TEST_DIR,
        encoding: 'utf8',
    })
    assert.equal(loaded.status, 0, loaded.stderr)
    assert.equal(loaded.stdout.trim(), 'function')

    const programs = new Map()
    const released = []
    const backend = {
        programs,
        destroyTexture() {},
        releaseProgram(prog) {
            Object.defineProperty(released, released.length, {
                __proto__: null,
                value: prog,
                writable: true,
                enumerable: true,
                configurable: true,
            })
        },
    }
    const config = new GBufferConfig(64, 64)
    const batch = { specs: new Map(), accept: [] }

    let sr
    withArrayPrototypePollution(['map', 'forEach', 'push', '0', '1', '2'], () => {
        sr = new ShadowRenderer(backend, 'glsl')
    })

    const origObjGet = Object.getOwnPropertyDescriptor(Object.prototype, 'get')
    const origObjSet = Object.getOwnPropertyDescriptor(Object.prototype, 'set')
    const origMapKeys = Object.getOwnPropertyDescriptor(Map.prototype, 'keys')
    const origMapValues = Object.getOwnPropertyDescriptor(Map.prototype, 'values')
    const origMapEntries = Object.getOwnPropertyDescriptor(Map.prototype, 'entries')
    const origMapForEach = Object.getOwnPropertyDescriptor(Map.prototype, 'forEach')
    const origSetValues = Object.getOwnPropertyDescriptor(Set.prototype, 'values')
    let specSize = 0
    let lightingId = null

    try {
        Object.defineProperty(Object.prototype, 'get', { __proto__: null, configurable: true, value() { return 'poison' } })
        Object.defineProperty(Object.prototype, 'set', { __proto__: null, configurable: true, value() {} })
        Map.prototype.keys = () => { throw new Error('poisoned Map.prototype.keys') }
        Map.prototype.values = () => { throw new Error('poisoned Map.prototype.values') }
        Map.prototype.entries = () => { throw new Error('poisoned Map.prototype.entries') }
        Map.prototype.forEach = () => { throw new Error('poisoned Map.prototype.forEach') }
        Set.prototype.values = () => { throw new Error('poisoned Set.prototype.values') }

        withArrayPrototypePollution(['map', 'forEach', 'push', Symbol.iterator, '0', '1', '2'], () => {
            sr.plan(config, { lightCount: 1, meshes: true, copies: false, volumes: false, nodes: [] }, batch)
            specSize = batch.specs.size
            for (let i = 0; i < batch.accept.length; i++) batch.accept[i]()
            lightingId = sr.lightingProgram
            if (lightingId) programs.set(lightingId, { id: lightingId })
        })
        withArrayPrototypePollution(['map', 'forEach', 'push', '0', '1', '2'], () => {
            sr.release(id => {
                Object.defineProperty(released, released.length, {
                    __proto__: null,
                    value: id,
                    writable: true,
                    enumerable: true,
                    configurable: true,
                })
            })
        })
    } finally {
        if (origObjGet) Object.defineProperty(Object.prototype, 'get', Object.assign(Object.create(null), origObjGet))
        else delete Object.prototype.get
        if (origObjSet) Object.defineProperty(Object.prototype, 'set', Object.assign(Object.create(null), origObjSet))
        else delete Object.prototype.set
        if (origMapKeys) Object.defineProperty(Map.prototype, 'keys', origMapKeys)
        if (origMapValues) Object.defineProperty(Map.prototype, 'values', origMapValues)
        if (origMapEntries) Object.defineProperty(Map.prototype, 'entries', origMapEntries)
        if (origMapForEach) Object.defineProperty(Map.prototype, 'forEach', origMapForEach)
        if (origSetValues) Object.defineProperty(Set.prototype, 'values', origSetValues)
    }

    assert.ok(specSize >= 3)
    assert.ok(typeof lightingId === 'string' && lightingId.startsWith('scene_shadow_lighting@'))
    assert.ok(released.length >= 1)
})
