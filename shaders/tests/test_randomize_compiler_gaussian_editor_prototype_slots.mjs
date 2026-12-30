import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { containsRandom, resolveRandom, sourceCallsRandom } from '../src/lang/randomize.js'
import { createGaussianEditor } from '../src/renderer/gaussian-editor.js'
import { compileGraph, swapGraph } from '../src/runtime/compiler.js'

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

function withObjectPrototypeGetPollution(fn) {
    const prev = Object.getOwnPropertyDescriptor(Object.prototype, 'get')
    Object.defineProperty(Object.prototype, 'get', {
        __proto__: null,
        configurable: true,
        writable: true,
        value() { return undefined },
    })
    try {
        return fn()
    } finally {
        if (prev) Object.defineProperty(Object.prototype, 'get', Object.assign(Object.create(null), prev))
        else delete Object.prototype.get
    }
}

test('randomize.js loads RANDOM_FUNCTIONS without Array.prototype[Symbol.iterator]', () => {
    const script = `
        import '../src/lang/randomize.js'
        const orig = Array.prototype[Symbol.iterator]
        try {
            Array.prototype[Symbol.iterator] = () => { throw new Error('poisoned iterator') }
            const mod = await import('../src/lang/randomize.js?fresh')
            console.log(mod.RANDOM_FUNCTIONS.has('rand'), mod.RANDOM_FUNCTIONS.size)
        } finally {
            Array.prototype[Symbol.iterator] = orig
        }
    `
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: TEST_DIR,
        encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), 'true 6')
})

test('randomize.js survives Object.prototype.get descriptor pollution and Array.prototype pollution', () => {
    const expr = {
        type: 'ArrayLiteral',
        elements: [
            { type: 'Random', fn: 'rand', args: [{ type: 'Number', value: 0 }, { type: 'Number', value: 1 }] },
            {
                type: 'Object',
                properties: {
                    k: { type: 'Random', fn: 'pick', args: [{ type: 'Number', value: 10 }, { type: 'Number', value: 20 }] },
                },
            },
        ],
    }

    let hasRand = false
    let callsRand = false
    let resolved
    withObjectPrototypeGetPollution(() => {
        withArrayPrototypePollution([Symbol.iterator, 'push', 'pop', 'map', 'filter', 'includes', '0', '1'], () => {
            hasRand = containsRandom(expr)
            callsRand = sourceCallsRandom('rand(0, 1)')
            resolved = resolveRandom(expr, { seed: 42, key: 'root' })
        })
    })

    assert.equal(hasRand, true)
    assert.equal(callsRand, true)
    assert.equal(resolved.type, 'ArrayLiteral')
    assert.equal(resolved.elements.length, 2)
    assert.equal(typeof resolved.elements[0].value, 'number')
})

test('compiler.js swapGraph and compileGraph error formatting survive Object.prototype.get descriptor pollution', () => {
    const textures = new Map([['tex_a', { id: 'tex_a' }]])
    const fbos = new Map([['tex_a', { fbo: 1 }]])
    const destroyed = []
    const backend = {
        textures,
        fbos,
        destroyTexture(id) {
            Object.defineProperty(destroyed, destroyed.length, {
                __proto__: null, value: id, writable: true, enumerable: true, configurable: true,
            })
            textures.delete(id)
            fbos.delete(id)
        },
    }
    const oldGraph = { id: 'old', stepStateKeys: {}, textures: new Map() }
    const newGraph = { id: 'new', stepStateKeys: {}, textures: new Map() }
    const pipeline = {
        graph: oldGraph,
        backend,
        collectGraphTextureIds() { return new Set().add('tex_a') },
        createSurfaces() { backend.destroyTexture('tex_a') },
        collectDefaultUniforms() { return {} },
        recreateTextures() {},
        initAsyncEffects() {},
    }

    let swapped = false
    let errText = ''
    withObjectPrototypeGetPollution(() => {
        withArrayPrototypePollution([Symbol.iterator, 'push', 'pop', 'sort', 'join', 'includes', 'map', 'filter', '0', '1'], () => {
            swapped = swapGraph(pipeline, newGraph)
            try {
                compileGraph('invalid syntax (((')
            } catch (err) {
                errText = err?.code || String(err)
            }
        })
    })

    assert.equal(swapped, true)
    assert.equal(pipeline.graph, newGraph)
    assert.ok(destroyed.length >= 1)
    assert.ok(errText.length > 0)
})

test('gaussian-editor.js createGaussianEditor and centerSource survive Array.prototype flatMap/filter/every/findIndex pollution', async () => {
    const dsl = `search synth, filter
scene(group(id: "g1", pos: [1, 2, 3])).write(o0)
render(o0)
`
    const node = { id: 'g1', position: [1, 2, 3] }
    const pipeline = {
        backend: {},
        graph: { id: 'g', source: dsl, compiledAt: 1, sceneIR: { nodes: [] } },
    }
    const resource = {
        id: 'res_1',
        kind: 'gaussians',
        attributes: { scale: true, rotation: true },
        disposed: false,
        _backend: pipeline.backend,
        _views: new Set(),
        count: 1,
        stride: 16,
        format: 'rgba32f',
        budget: { reserve() {}, release() {}, bytes: 0 },
        async moveCenterByIdentity() {},
    }
    let committedDsl = null
    const renderer = {
        currentDsl: dsl,
        pipeline,
        sceneTree: {
            root: { id: 'root' },
            getById(id) { return id === 'g1' ? node : null },
        },
        getPointResource(id) { return id === 'res_1' ? resource : null },
        async compile(nextDsl) {
            committedDsl = nextDsl
            renderer.currentDsl = nextDsl
        },
    }

    let editor
    withArrayPrototypePollution(['flatMap', 'filter', 'every', 'findIndex', 'map', 'push', 'pop', '0', '1'], () => {
        editor = createGaussianEditor(renderer, resource, { objectId: 1, birthId: 1 }, 'g1')
    })

    assert.equal(typeof editor.moveCenter, 'function')
    await editor.moveCenter([4, 5, 6])
    assert.ok(committedDsl.includes('[4, 5, 6]'))
})
