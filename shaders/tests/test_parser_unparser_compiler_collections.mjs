import assert from 'node:assert/strict'
import test from 'node:test'

import { lex } from '../src/lang/lexer.js'
import { parse } from '../src/lang/parser.js'
import { unparse } from '../src/lang/unparser.js'
import { swapGraph } from '../src/runtime/compiler.js'

function withPoisonedCollectionProtos(fn) {
    const targets = [
        { proto: Map.prototype, key: Symbol.iterator, label: 'Map[Symbol.iterator]' },
        { proto: Map.prototype, key: 'get', label: 'Map.get' },
        { proto: Map.prototype, key: 'set', label: 'Map.set' },
        { proto: Map.prototype, key: 'has', label: 'Map.has' },
        { proto: Map.prototype, key: 'delete', label: 'Map.delete' },
        { proto: Map.prototype, key: 'clear', label: 'Map.clear' },
        { proto: Map.prototype, key: 'keys', label: 'Map.keys' },
        { proto: Map.prototype, key: 'values', label: 'Map.values' },
        { proto: Map.prototype, key: 'entries', label: 'Map.entries' },
        { proto: Set.prototype, key: Symbol.iterator, label: 'Set[Symbol.iterator]' },
        { proto: Set.prototype, key: 'add', label: 'Set.add' },
        { proto: Set.prototype, key: 'has', label: 'Set.has' },
        { proto: Set.prototype, key: 'delete', label: 'Set.delete' },
        { proto: Set.prototype, key: 'values', label: 'Set.values' },
        { proto: WeakMap.prototype, key: 'get', label: 'WeakMap.get' },
        { proto: WeakMap.prototype, key: 'set', label: 'WeakMap.set' },
        { proto: Array.prototype, key: Symbol.iterator, label: 'Array[Symbol.iterator]' },
    ]
    const saved = []
    for (let i = 0; i < targets.length; i++) {
        const entry = targets[i]
        const prev = Object.getOwnPropertyDescriptor(entry.proto, entry.key)
        saved[saved.length] = { proto: entry.proto, key: entry.key, prev }
        Object.defineProperty(entry.proto, entry.key, {
            __proto__: null,
            configurable: true,
            writable: true,
            value() {
                throw new Error(`unexpected prototype call: ${entry.label}`)
            },
        })
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const item = saved[i]
            if (item.prev) {
                Object.defineProperty(item.proto, item.key, Object.assign(Object.create(null), item.prev))
            } else {
                delete item.proto[item.key]
            }
        }
    }
}

test('parser.js parse survives Map/Set/WeakMap/Array prototype pollution', () => {
    const tokens = lex([
        'search synth, filter',
        'let freq = osc(type: sine, min: 0, max: 1)',
        'noise(scale: freq).write(o0)',
        'render(o0)',
    ].join('\n'))

    const ast = withPoisonedCollectionProtos(() => parse(tokens))
    assert.equal(ast.type, 'Program')
    assert.equal(ast.plans.length, 1)
})

test('unparser.js unparse survives Map/Set/WeakMap/Array prototype pollution', () => {
    const compiled = {
        searchNamespaces: ['synth', 'filter'],
        vars: [
            { name: 'x', expr: { type: 'Number', value: 2 }, planIndex: 0 },
        ],
        plans: [
            {
                chain: [
                    { op: 'noise', args: { scale: 2 }, temp: 0 },
                ],
                write: { tex: 'o0' },
            },
        ],
        render: 'o0',
    }

    const out = withPoisonedCollectionProtos(() => unparse(compiled))
    assert.equal(typeof out, 'string')
    assert.equal(out.includes('noise'), true)
    assert.equal(out.includes('let x = 2'), true)
})

test('compiler.js swapGraph survives Map/Set/WeakMap/Array prototype pollution', async () => {
    const backendTextures = new Map([
        ['old_tex', { width: 8, height: 8, handle: { id: 1 } }],
    ])
    const fbos = new Map([
        ['old_tex', { id: 'fbo1' }],
    ])
    const mrtAttachments = new Map([
        ['old_tex', ['att0']],
    ])
    const prevIds = new Set(['old_tex'])
    const mapSet = Map.prototype.set
    const mapDelete = Map.prototype.delete
    const pipeline = {
        graph: { passes: [], textures: new Map() },
        backend: {
            textures: backendTextures,
            fbos,
            mrtAttachments,
            createTexture(id) {
                mapSet.call(backendTextures, id, { width: 8, height: 8, handle: { id: 2 } })
            },
            destroyTexture(id) {
                mapDelete.call(backendTextures, id)
            },
        },
        surfaces: new Map(),
        collectGraphTextureIds: () => prevIds,
        createSurfaces() {},
        collectDefaultUniforms: () => ({}),
        recreateTextures() {
            this.backend.destroyTexture('old_tex')
        },
        initAsyncEffects() {},
        compilePrograms: async () => {},
        allocateTextures() {},
        syncLifecycleEffects() {},
        pruneReplacedResources() {},
    }
    const nextGraph = {
        passes: [],
        textures: new Map([['old_tex', { width: 16, height: 16 }]]),
    }

    await withPoisonedCollectionProtos(() => swapGraph(pipeline, nextGraph))
    assert.equal(pipeline.graph, nextGraph)
})
