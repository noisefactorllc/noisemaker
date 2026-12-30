import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { GiRenderer, guideSize } from '../src/rendering/gi-renderer.js'
import { KeptMeans, programReads, StillSurfaces } from '../src/rendering/still-surfaces.js'
import { CameraNode } from '../src/scene/camera.js'

function withPrototypePollutionSync(proto, descriptors, fn) {
    const keys = Reflect.ownKeys(descriptors)
    const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(proto, key)])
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
        }
    })
}

function makeCyclicProtoObject() {
    const holder = {}
    const proxy = new Proxy(holder, {
        getPrototypeOf() { return proxy }
    })
    return proxy
}

test('still-surfaces: rejects cross-realm ArrayBuffer views as records, Infinity Proxy lengths, and cyclic/cross-realm Object.prototype', () => {
    const foreignFloat = vm.runInNewContext('const a = new Float32Array(2); a.wgsl = "@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }"; a')
    assert.equal(programReads(foreignFloat), null)

    const wgslWithStruct = 'struct U { a: f32 }; @group(0) @binding(0) var<uniform> u: U; @fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(u.a); }'
    assert.equal(programReads({ wgsl: wgslWithStruct, uniformLayout: makeHostileArray(Infinity) }), null)
    assert.equal(programReads({ wgsl: wgslWithStruct, uniformLayout: { type: 'byte', layout: makeHostileArray(Infinity) } }), null)

    const foreignViewLayout = vm.runInNewContext('const d = new DataView(new ArrayBuffer(8)); d.a = { slot: 0 }; d')
    assert.equal(programReads({ wgsl: wgslWithStruct, uniformLayout: foreignViewLayout }), null)

    const infPassesPipeline = {
        frameIndex: 1,
        hasSimulation: false,
        width: 16,
        height: 16,
        globalUniforms: { resolution: [16, 16], fullResolution: [16, 16], tileOffset: [0, 0], renderScale: 1 },
        sceneStartIndex: () => 1,
        graph: { passes: makeHostileArray(Infinity), programs: {} }
    }
    assert.equal(new StillSurfaces(infPassesPipeline).version('o0'), 0)

    const infUniformPipeline = {
        frameIndex: 1,
        hasSimulation: false,
        width: 16,
        height: 16,
        globalUniforms: { resolution: [16, 16], fullResolution: [16, 16], tileOffset: [0, 0], renderScale: 1 },
        sceneStartIndex: () => 1,
        graph: {
            passes: [{ id: 'p0', program: 'solid', outputs: { color: 'global_o0' }, uniforms: { u_v: makeHostileArray(Infinity) } }],
            programs: { solid: { glsl: 'uniform vec4 u_v; void main() {}' } }
        }
    }
    assert.equal(new StillSurfaces(infUniformPipeline).version('o0'), 0)

    const foreignCtx = vm.createContext({})
    const foreignPipe = vm.runInContext('Object.prototype.hasSimulation = true; Object.prototype.frameIndex = 777; ({ graph: null })', foreignCtx)
    const stillForeign = new StillSurfaces(foreignPipe)
    assert.equal(stillForeign.frame, undefined)

    const cyclicStill = new StillSurfaces(makeCyclicProtoObject())
    assert.equal(cyclicStill.version('o0'), 0)
})

test('still-surfaces: survives Array.prototype pollution and reads TypedArray uvScale/uvOffset via intrinsic at', () => {
    const prog = { glsl: 'uniform float u_a; void main() {}' }
    const pipe = {
        frameIndex: 1,
        hasSimulation: false,
        width: 16,
        height: 16,
        globalUniforms: { resolution: [16, 16], fullResolution: [16, 16], tileOffset: [0, 0], renderScale: 1 },
        sceneStartIndex: () => 1,
        graph: {
            passes: [{ id: 'p0', program: 'solid', outputs: { color: 'global_o0' }, uniforms: { u_a: 0.5 } }],
            programs: { solid: prog }
        }
    }
    const still = new StillSurfaces(pipe)
    const means = new KeptMeans(still)
    const uvScale = new Float32Array([1, 1])
    const uvOffset = new Float32Array([0, 0])

    let reads
    let v1
    let dueResult
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('Array.prototype.push poisoned') },
        includes() { throw new Error('Array.prototype.includes poisoned') },
        slice() { throw new Error('Array.prototype.slice poisoned') },
        forEach() { throw new Error('Array.prototype.forEach poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 999 } }
    }, () => {
        reads = programReads(prog)
        v1 = still.version('o0')
        dueResult = means.due(0, 'o0', uvScale, uvOffset, { globalUniforms: { u_extendedColor: 0 } })
    })
    assert.ok(reads && reads.has('u_a'))
    assert.ok(v1 > 0)
    assert.equal(dueResult, true)
})

test('gi-renderer: rejects cross-realm ArrayBuffer views, cyclic/cross-realm Object.prototype, and Array.prototype pollution', () => {
    const created = []
    const destroyed = []
    const executed = []
    const backend = {
        textures: new Map(),
        createTexture(id, spec) {
            this.textures.set(id, spec)
            Object.defineProperty(created, created.length, { value: id, enumerable: true, writable: true, configurable: true })
        },
        destroyTexture(id) {
            this.textures.delete(id)
            Object.defineProperty(destroyed, destroyed.length, { value: id, enumerable: true, writable: true, configurable: true })
        },
        uploadDataTexture() {},
        executePass(pass) {
            Object.defineProperty(executed, executed.length, { value: pass.id, enumerable: true, writable: true, configurable: true })
        }
    }
    const gi = new GiRenderer(backend, 'glsl', 'screen')
    const camera = new CameraNode({ id: 'cam' })

    const foreignGi = vm.runInNewContext('const a = new Float32Array(2); a.intensity = 9; a.radius = 5; a')
    const foreignScene = vm.runInNewContext('const d = new DataView(new ArrayBuffer(8)); d.lightCount = 4; d')
    let selectedLightCount = null
    const origSelect = gi._lighting.select.bind(gi._lighting)
    gi._lighting.select = (lc) => { selectedLightCount = lc; return origSelect(lc) }
    gi.prepare(foreignGi, [], [], camera, 64, 64, false, foreignScene)
    assert.equal(gi._intensity, undefined)
    assert.equal(selectedLightCount, undefined)

    const foreignCtx = vm.createContext({})
    const foreignPlainGi = vm.runInContext('Object.prototype.intensity = 42; Object.prototype.radius = 12; ({})', foreignCtx)
    const foreignPlainScene = vm.runInContext('Object.prototype.lightCount = 7; ({})', foreignCtx)
    gi.prepare(foreignPlainGi, [], [], camera, 64, 64, false, foreignPlainScene)
    assert.equal(gi._intensity, undefined)
    assert.equal(selectedLightCount, undefined)

    gi.prepare(makeCyclicProtoObject(), [], [], camera, 64, 64, false, makeCyclicProtoObject())
    assert.equal(gi._intensity, undefined)

    const sparseOut = new Array(2)
    let sz
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('Array.prototype.push poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 999 } },
        1: { set() { throw new Error('Array.prototype[1] setter poisoned') }, get() { return 999 } }
    }, () => {
        sz = guideSize(64, 64, sparseOut)
        gi.cube = true
        gi.allocate()
        gi.keep(0, {})
        gi.release(() => {})
    })
    assert.ok(sz[0] > 0 && sz[1] > 0)

    gi.emitters.textures = makeHostileArray(Infinity)
    gi.emitters.textureCount = 2
    gi.drawMeans({})
    const beforeExec = executed.length
    withPrototypePollutionSync(Object.prototype, {
        surface: 'o0',
        uvScale: [1, 1],
        uvOffset: [0, 0]
    }, () => {
        gi.emitters.textures = [{}]
        gi.emitters.textureCount = 1
        gi.drawMeans({})
    })
    assert.equal(executed.length, beforeExec)
})
