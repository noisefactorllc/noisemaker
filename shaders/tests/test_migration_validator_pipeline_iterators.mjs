import assert from 'node:assert/strict'
import test from 'node:test'

import { migrate, migrateCamera } from '../src/lang/migration.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import { Pipeline } from '../src/runtime/pipeline.js'

function withPoisonedProto(targets, fn) {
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

test('migration.js migrateCamera and migrate survive Set/Map/Array iterator and view pollution', () => {
    const program = [
        'search synth, points, render',
        'let a = osc(type: sine, min: 0, max: 1)',
        'let b = a',
        'renderLandscape3d(rotX: b, rotY: 30).write(o0)',
    ].join('\n')

    const iteratorTargets = [
        { proto: Set.prototype, key: Symbol.iterator, label: 'Set[Symbol.iterator]' },
        { proto: Map.prototype, key: Symbol.iterator, label: 'Map[Symbol.iterator]' },
        { proto: Array.prototype, key: Symbol.iterator, label: 'Array[Symbol.iterator]' },
        { proto: Set.prototype, key: 'values', label: 'Set.values' },
        { proto: Map.prototype, key: 'values', label: 'Map.values' },
        { proto: Map.prototype, key: 'entries', label: 'Map.entries' },
        { proto: Map.prototype, key: 'keys', label: 'Map.keys' },
    ]

    const res = withPoisonedProto(iteratorTargets, () => migrateCamera(program))
    assert.equal(typeof res.source, 'string')
    assert.ok(Array.isArray(res.report))

    const partProgram = [
        'search synth, filter',
        'let x = 1',
        'part p {',
        '  noise(scale: x).write(o0)',
        '}',
        'use(p)',
    ].join('\n')
    const fullRes = withPoisonedProto(iteratorTargets, () => migrate(partProgram))
    assert.equal(typeof fullRes.source, 'string')

    const enumProgram = 'search synth\nosc2d(oscType: oscType.sine).write(o0)'
    const enumRes = withPoisonedProto(iteratorTargets, () => migrate(enumProgram))
    assert.equal(enumRes.source.includes('oscType: sine'), true)
    assert.equal(enumRes.source.includes('oscType.sine'), false)
})

test('effect-validator.js module load and validateEffectDefinition survive Set/Array/String iterator and Set.add pollution', async () => {
    const freshMod = await withPoisonedProto([
        { proto: Set.prototype, key: Symbol.iterator, label: 'Set[Symbol.iterator]' },
        { proto: Map.prototype, key: Symbol.iterator, label: 'Map[Symbol.iterator]' },
        { proto: Array.prototype, key: Symbol.iterator, label: 'Array[Symbol.iterator]' },
    ], () => import('../src/runtime/effect-validator.js?iterator-guard-probe=1'))
    assert.equal(typeof freshMod.validateEffectDefinition, 'function')

    const def = {
        name: 'Probe',
        func: 'probe',
        globals: {
            mode: {
                type: 'int',
                default: 0,
                choices: { a: 0, b: 1 },
                displayOrder: ['Group:', 'a', 'b'],
            },
            amount: { type: 'float', default: 0.5 },
        },
        uniformLayouts: {
            main: [
                { name: 'mode', slot: 0, components: 'x' },
                { name: 'amount', slot: 0, components: 'y' },
            ],
        },
        passes: [
            { name: 'p0', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } },
        ],
        shaders: {
            main: { glsl: 'void main() {}' },
        },
    }

    const errors = withPoisonedProto([
        { proto: Set.prototype, key: Symbol.iterator, label: 'Set[Symbol.iterator]' },
        { proto: Array.prototype, key: Symbol.iterator, label: 'Array[Symbol.iterator]' },
        { proto: String.prototype, key: Symbol.iterator, label: 'String[Symbol.iterator]' },
        { proto: Set.prototype, key: 'add', label: 'Set.add' },
    ], () => validateEffectDefinition(def))
    assert.deepEqual(errors, [])
})

test('pipeline.js collectGraphTextureIds and createSurfaces survive Set/Map/Array iterator and values/keys/add pollution', () => {
    const pipeline = Object.create(Pipeline.prototype)
    pipeline._renameStateTextureIds = new Set(['renamed_tex'])
    pipeline.graph = {
        textures: new Map([['graph_tex', { width: 64, height: 64 }]]),
        passes: [
            { name: 'p0', inputs: { inputTex: 'global_o0' }, outputs: { fragColor: 'global_o0' } },
        ],
    }
    pipeline.surfaces = new Map([
        ['o0', { read: 'global_o0_read', write: 'global_o0_write' }],
    ])

    const ids = withPoisonedProto([
        { proto: Set.prototype, key: Symbol.iterator, label: 'Set[Symbol.iterator]' },
        { proto: Map.prototype, key: Symbol.iterator, label: 'Map[Symbol.iterator]' },
        { proto: Array.prototype, key: Symbol.iterator, label: 'Array[Symbol.iterator]' },
        { proto: Set.prototype, key: 'values', label: 'Set.values' },
        { proto: Map.prototype, key: 'keys', label: 'Map.keys' },
        { proto: Set.prototype, key: 'add', label: 'Set.add' },
    ], () => pipeline.collectGraphTextureIds())
    assert.equal(ids.has('renamed_tex'), true)
    assert.equal(ids.has('graph_tex'), true)
    assert.equal(ids.has('global_o0_read'), true)
    assert.equal(ids.has('global_o0_write'), true)

    const created = []
    const surfPipeline = Object.create(Pipeline.prototype)
    surfPipeline.width = 64
    surfPipeline.height = 64
    surfPipeline.surfaces = new Map()
    surfPipeline.graph = {
        textures: new Map(),
        passes: [
            { name: 'p0', inputs: { inputTex: 'global_o0' }, outputs: { fragColor: 'global_o0' } },
        ],
    }
    surfPipeline.backend = {
        textures: new Map(),
        createTexture(id) { created[created.length] = id },
    }
    surfPipeline.resolveGraphTextureSizeFunctions = () => {}
    surfPipeline.clampGraphVolumeSizes = () => {}
    surfPipeline.applyMrtFormatBudget = () => {}
    surfPipeline.collectDefaultUniforms = () => ({})
    surfPipeline.analyzeSimulation = () => ({ graph: surfPipeline.graph })
    surfPipeline.clock = { reset() {} }

    withPoisonedProto([
        { proto: Set.prototype, key: Symbol.iterator, label: 'Set[Symbol.iterator]' },
        { proto: Map.prototype, key: Symbol.iterator, label: 'Map[Symbol.iterator]' },
        { proto: Array.prototype, key: Symbol.iterator, label: 'Array[Symbol.iterator]' },
        { proto: Set.prototype, key: 'values', label: 'Set.values' },
        { proto: Map.prototype, key: 'keys', label: 'Map.keys' },
        { proto: Set.prototype, key: 'add', label: 'Set.add' },
        { proto: Map.prototype, key: 'set', label: 'Map.set' },
    ], () => surfPipeline.createSurfaces())
    assert.equal(surfPipeline._feedbackSurfaces.has('o0'), true)
    assert.ok(surfPipeline.surfaces.has('o0'))
    assert.ok(surfPipeline.surfaces.has('mesh0'))
    assert.ok(created.length > 0)
})
