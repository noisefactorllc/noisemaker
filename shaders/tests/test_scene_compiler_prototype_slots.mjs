import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
    compileProgramCamera,
    compileProgramCameraCall,
    compileScene,
    compileScenes,
} from '../src/rendering/scene-compiler.js'

const TEST_DIR = fileURLToPath(new URL('.', import.meta.url))

function withPrototypePollution(proto, descriptors, fn) {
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

function makeSceneProgram(sceneAst, extra = {}) {
    return {
        plans: [{
            chain: [{
                op: '_scene.scene',
                args: { _ast: sceneAst },
            }],
        }],
        ...extra,
    }
}

test('scene-compiler.js: compileProgramCameraCall and compileProgramCamera survive Array.prototype pollution', () => {
    const camCall = {
        type: 'Call',
        name: 'camera',
        args: [],
        kwargs: {
            projection: { type: 'String', value: 'perspective' },
            pos: {
                type: 'ArrayLiteral',
                elements: [
                    { type: 'Number', value: 1 },
                    { type: 'Number', value: 2 },
                    { type: 'Number', value: 5 },
                ],
            },
            target: {
                type: 'ArrayLiteral',
                elements: [
                    { type: 'Number', value: 0 },
                    { type: 'Number', value: 0 },
                    { type: 'Number', value: 0 },
                ],
            },
        },
    }
    const program = makeSceneProgram({
        type: 'Call',
        name: 'scene',
        args: [camCall],
        kwargs: {},
    })
    const direct = withPrototypePollution(Array.prototype, {
        map() { throw new Error('map poisoned') },
        filter() { throw new Error('filter poisoned') },
        some() { throw new Error('some poisoned') },
        every() { throw new Error('every poisoned') },
        includes() { throw new Error('includes poisoned') },
        join() { throw new Error('join poisoned') },
        at() { throw new Error('at poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('0 setter poisoned') } },
    }, () => {
        const c1 = compileProgramCameraCall({ ...camCall, kwargs: { pos: camCall.kwargs.pos, target: camCall.kwargs.target } })
        const c2 = compileProgramCamera(program)
        return { c1, c2 }
    })
    assert.deepEqual(direct.c1.fields.pos, [1, 2, 5])
    assert.equal(direct.c2.source, 'scene')
})

test('scene-compiler.js: compileScene with meshes, materials, lights, fog, and reflector survives Array.prototype pollution', () => {
    const sceneAst = {
        type: 'Call',
        name: 'scene',
        kwargs: {
            ambient: { type: 'Number', value: 0.2 },
            sky: {
                type: 'ArrayLiteral',
                elements: [
                    { type: 'Number', value: 0.3 },
                    { type: 'Number', value: 0.4 },
                    { type: 'Number', value: 0.5 },
                ],
            },
        },
        args: [
            {
                type: 'Call',
                name: 'light',
                args: [],
                kwargs: {
                    type: { type: 'String', value: 'directional' },
                    dir: {
                        type: 'ArrayLiteral',
                        elements: [
                            { type: 'Number', value: 0 },
                            { type: 'Number', value: -1 },
                            { type: 'Number', value: 0 },
                        ],
                    },
                    shadow: { type: 'Boolean', value: true },
                },
            },
            {
                type: 'Call',
                name: 'fog',
                args: [],
                kwargs: {
                    mode: { type: 'String', value: 'linear' },
                    near: { type: 'Number', value: 1 },
                    far: { type: 'Number', value: 20 },
                },
            },
            {
                type: 'Chain',
                chain: [
                    {
                        type: 'Call',
                        name: 'mesh',
                        args: [{ type: 'String', value: 'box' }],
                        kwargs: {
                            size: {
                                type: 'ArrayLiteral',
                                elements: [
                                    { type: 'Number', value: 1 },
                                    { type: 'Number', value: 2 },
                                    { type: 'Number', value: 3 },
                                ],
                            },
                            pos: {
                                type: 'ArrayLiteral',
                                elements: [
                                    { type: 'Number', value: 0 },
                                    { type: 'Number', value: 1 },
                                    { type: 'Number', value: 0 },
                                ],
                            },
                        },
                    },
                    {
                        type: 'Call',
                        name: 'material',
                        args: [{
                            type: 'Chain',
                            chain: [
                                {
                                    type: 'Call',
                                    name: 'solid',
                                    args: [],
                                    kwargs: {
                                        color: {
                                            type: 'ArrayLiteral',
                                            elements: [
                                                { type: 'Number', value: 0.8 },
                                                { type: 'Number', value: 0.2 },
                                                { type: 'Number', value: 0.1 },
                                            ],
                                        },
                                    },
                                },
                                {
                                    type: 'Call',
                                    name: 'pbr',
                                    args: [],
                                    kwargs: {
                                        metallic: { type: 'Number', value: 0.5 },
                                        roughness: { type: 'Number', value: 0.4 },
                                    },
                                },
                            ],
                        }],
                        kwargs: {},
                    },
                ],
            },
        ],
    }
    const ir = withPrototypePollution(Array.prototype, {
        map() { throw new Error('map poisoned') },
        filter() { throw new Error('filter poisoned') },
        some() { throw new Error('some poisoned') },
        every() { throw new Error('every poisoned') },
        includes() { throw new Error('includes poisoned') },
        join() { throw new Error('join poisoned') },
        at() { throw new Error('at poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('0 setter poisoned') } },
    }, () => compileScene(makeSceneProgram(sceneAst)))
    assert.equal(ir.lights.length, 1)
    assert.equal(ir.nodes.length, 1)
    assert.deepEqual(ir.nodes[0].meshParams.size, [1, 2, 3])
    assert.deepEqual(ir.materials.mat_0.baseColor, [0.8, 0.2, 0.1])
})

test('scene-compiler.js: reflector args Proxy length is bounded and error diagnostics survive Array.prototype pollution', () => {
    const hostileArgs = new Proxy([], {
        get(target, prop, receiver) {
            if (prop === 'length') return Infinity
            if (prop === '0') throw new Error('probed index 0')
            return Reflect.get(target, prop, receiver)
        },
        getOwnPropertyDescriptor(target, prop) {
            if (prop === '0') throw new Error('probed index 0')
            return Reflect.getOwnPropertyDescriptor(target, prop)
        },
    })
    const reflectorScene = makeSceneProgram({
        type: 'Call',
        name: 'scene',
        kwargs: {},
        args: [{
            type: 'Chain',
            chain: [
                { type: 'Call', name: 'mesh', args: [{ type: 'String', value: 'plane' }], kwargs: {} },
                { type: 'Call', name: 'reflector', args: hostileArgs, kwargs: {} },
            ],
        }],
    })
    const compiled = compileScenes(reflectorScene)
    assert.equal(compiled[0].ir.nodes[0].planarReflection, true)

    assert.throws(() => withPrototypePollution(Array.prototype, {
        join() { throw new Error('join poisoned') },
        map() { throw new Error('map poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('0 setter poisoned') } },
    }, () => compileScene(makeSceneProgram({
        type: 'Call',
        name: 'scene',
        kwargs: { unknownKey: { type: 'Number', value: 1 } },
        args: [],
    }))), /Unknown keyword 'unknownKey'/)
})

test('scene-compiler.js loads all module-level sets, arrays, and lists without Array.prototype map/filter/join/iterator', () => {
    const script = `
        import '../src/rendering/scene-compiler.js'
        const origIter = Array.prototype[Symbol.iterator]
        const origMap = Array.prototype.map
        const origFilter = Array.prototype.filter
        const origJoin = Array.prototype.join
        const origFromEntries = Object.fromEntries
        try {
            Array.prototype[Symbol.iterator] = () => { throw new Error('poisoned iterator') }
            Array.prototype.map = () => { throw new Error('poisoned map') }
            Array.prototype.filter = () => { throw new Error('poisoned filter') }
            Array.prototype.join = () => { throw new Error('poisoned join') }
            Object.fromEntries = () => { throw new Error('poisoned fromEntries') }
            const mod = await import('../src/rendering/scene-compiler.js?fresh')
            console.log(typeof mod.compileScene)
        } finally {
            Array.prototype[Symbol.iterator] = origIter
            Array.prototype.map = origMap
            Array.prototype.filter = origFilter
            Array.prototype.join = origJoin
            Object.fromEntries = origFromEntries
        }
    `
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: TEST_DIR,
        encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), 'function')
})

test('scene-compiler.js compileScene survives Object.prototype.get descriptor pollution', () => {
    const sceneAst = {
        type: 'Call',
        name: 'scene',
        kwargs: {},
        args: [
            {
                type: 'Call',
                name: 'light',
                args: [],
                kwargs: {
                    type: { type: 'String', value: 'directional' },
                    intensity: { type: 'Number', value: 1.5 },
                },
            },
            {
                type: 'Call',
                name: 'fog',
                args: [],
                kwargs: {
                    mode: { type: 'String', value: 'linear' },
                    near: { type: 'Number', value: 1 },
                    far: { type: 'Number', value: 10 },
                },
            },
            {
                type: 'Call',
                name: 'mesh',
                args: [{ type: 'String', value: 'box' }],
                kwargs: {},
            },
        ],
    }
    const prevGet = Object.getOwnPropertyDescriptor(Object.prototype, 'get')
    let nodeCount = 0
    let lightCount = 0
    try {
        Object.defineProperty(Object.prototype, 'get', {
            __proto__: null,
            configurable: true,
            writable: true,
            value() { return undefined },
        })
        const ir = compileScene(makeSceneProgram(sceneAst))
        nodeCount = ir.nodes.length
        lightCount = ir.lights.length
    } finally {
        if (prevGet) Object.defineProperty(Object.prototype, 'get', Object.assign(Object.create(null), prevGet))
        else delete Object.prototype.get
    }
    assert.equal(nodeCount, 1)
    assert.equal(lightCount, 1)
})
