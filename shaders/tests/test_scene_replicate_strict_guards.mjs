import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { compile } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { SceneTree } from '../src/scene/tree.js'
import { binderSignal } from '../src/scene/signals.js'
import { REPLICATE_MODES, createReplicationPlan } from '../src/scene/replicate.js'
import { SceneInstancingError } from '../src/rendering/mesh-instancing.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const REPLICATE_URL = pathToFileURL(path.join(REPO_ROOT, 'shaders/src/scene/replicate.js')).href
const FIXTURES_DIR = path.join(REPO_ROOT, 'shaders/tests/fixtures/scene-composition')

test('live scatter composes the checked matrix and rejects short views with a forged length', () => {
    const spec = { type: 'scatter', layout: 'points', source: 'field', count: 1, options: { space: 'world' } }
    const desc = { type: 'mesh', parent: 0, meshType: 'box', meshParams: {}, transform: {} }
    const mesh = {}
    const plan = createReplicationPlan({ nodes: [spec, desc] }, [{}, mesh])
    const draw = worldMatrix => plan.expand(0, { samples: new Map([[spec, [{ worldMatrix, ordinal: 0 }]]]) })
    const values = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1]
    const short = new Float32Array(values.slice(0, 12))
    Object.defineProperty(short, 'length', { value: 16 })
    assert.throws(() => draw(short), SceneInstancingError)
    const full = new Float32Array(values)
    Object.defineProperty(full, 'length', { get() { throw new Error('shadow length') } })
    draw(full)
    assert.equal(mesh.instances[0].worldMatrix[12], 2)
    let reads = 0
    Object.defineProperty(values, 12, { get() { return ++reads === 1 ? 2 : 19 } })
    draw(values)
    assert.equal(reads, 1)
    assert.equal(mesh.instances[0].worldMatrix[12], 2)
})

test('replication reads intrinsic vector lengths for live transforms', () => {
    const ir = validReplicateIR()
    const position = new Float32Array([5, 0, 0])
    Object.defineProperty(position, 'length', { get() { throw new Error('shadow length') } })
    const mesh = { position }
    createReplicationPlan(ir, [{ replication: ir.nodes[0] }, mesh]).expand()
    assert.equal(mesh.instances[0].worldMatrix[12], 5)
})

test('replication composes a frame from the vector components it validated', () => {
    const ir = validReplicateIR()
    let positions = 0, translations = 0
    const position = [0, 0, 0]
    const translation = [0, 0, 0]
    Object.defineProperty(position, 0, { get() { return ++positions === 1 ? 2 : 7 } })
    Object.defineProperty(translation, 0, { get() { return ++translations === 1 ? 1 : 9 } })
    const mesh = { position }
    const live = [{ replication: { ...ir.nodes[0], translation } }, mesh]
    const plan = createReplicationPlan(ir, live)
    positions = translations = 0
    plan.expand()
    assert.deepEqual([positions, translations], [1, 1])
    assert.deepEqual(mesh.instances.map(row => row.worldMatrix[12]), [2, 2.5, 3])
    mesh.position = [4, 0, 0]
    live[0].replication.translation = [2, 0, 0]
    plan.expand()
    assert.deepEqual(mesh.instances.map(row => row.worldMatrix[12]), [4, 5, 6])
})

test('replication publishes to the live mesh returned by its original slot', () => {
    const ir = validReplicateIR()
    const mesh = {}
    const live = [{ replication: ir.nodes[0] }, mesh]
    let reads = 0
    Object.defineProperty(live, 1, { get() { return ++reads === 1 ? mesh : undefined } })
    createReplicationPlan(ir, live).expand()
    assert.equal(reads, 1)
    assert.equal(mesh.instances.length, 3)
})

test('replication reads a shared repeat descriptor once across descendants', () => {
    const ir = validReplicateIR()
    let types = 0, counts = 0
    Object.defineProperties(ir.nodes[0], {
        type: { get() { types++; return 'replicate' } },
        copies: { get() { counts++; return 3 } },
    })
    ir.nodes.push({ ...ir.nodes[1], id: 'second' })
    ir.nodes[0].children.push(2)
    assert.equal(createReplicationPlan(ir).budget.totalInstances, 6)
    assert.deepEqual([types, counts], [1, 1])
})

test('replication never re-reads a material from the same fallback table', () => {
    const ir = validReplicateIR({}, { material: 'paint' })
    let reads = 0, surfaces = 0
    const paint = { get albedoSurface() { surfaces++; return undefined } }
    ir.materials = { get paint() { reads++; return paint } }
    createReplicationPlan(ir)
    assert.deepEqual([reads, surfaces], [1, 1])
})

test('replication uses one node snapshot for ancestry, mesh collection and view budgets', () => {
    let slots = 0, types = 0, reflections = 0
    const mesh = {
        get type() { types++; return 'mesh' },
        get planarReflection() { reflections++; return true },
        meshType: 'box', meshParams: {}, transform: {},
    }
    const nodes = [mesh]
    Object.defineProperty(nodes, 0, { get() { slots++; return mesh } })
    createReplicationPlan({ nodes })
    assert.deepEqual([slots, types, reflections], [1, 1, 1])
})

test('replication excludes nodes appended by an original slot getter', () => {
    const mesh = { type: 'mesh', meshType: 'box', meshParams: {}, transform: {} }
    const nodes = [mesh]
    Object.defineProperty(nodes, 0, { get() {
        nodes.push({ type: 'replicate' })
        return mesh
    } })
    assert.doesNotThrow(() => createReplicationPlan({ nodes }))
})

test('replication counts only lights present before shadow getters run', () => {
    let extra = 0
    const lights = [{ get shadow() {
        lights.push({ get shadow() { extra++; return true } })
        return true
    } }]
    createReplicationPlan({ nodes: [], lights })
    assert.equal(extra, 0)
})

test('replication snapshots the node list and shared scatter count before generating placements', () => {
    let reads = 0, counts = 0
    const mesh = { type: 'mesh', parent: 0, meshType: 'box', meshParams: {}, transform: {} }
    const scatter = { type: 'scatter', layout: 'box', get count() { return ++counts === 1 ? 2 : 1 }, options: {} }
    createReplicationPlan({ get nodes() { reads++; return [scatter, mesh, { ...mesh }] } })
    assert.deepEqual([reads, counts], [1, 1])
})

test('replication rejects material values that overflow float32', () => {
    const iter = { type: 'iterate', binder: 'i', count: 1 }
    const mesh = { type: 'mesh', parent: 0, meshType: 'box', meshParams: {}, material: 'lamp', transform: {} }
    const materials = { lamp: { baseColor: [binderSignal('i', 'index'), 0, 1], emission: 1e39 } }
    const live = [{ iteration: iter }, {}]
    assert.throws(() => createReplicationPlan({ nodes: [iter, mesh], materials }, live).expand(), /finite/)
})

test('replication keeps absent and explicit undefined instance records distinct', () => {
    const iter = { type: 'iterate', binder: 'i', count: 1 }
    const mesh = { type: 'mesh', parent: 0, meshType: 'box', meshParams: {}, transform: {} }
    for (const present of [false, true]) {
        const live = Object.create({ instances: ['inherited'], get meshParams() { throw new Error('inherited params') } })
        if (present) live.instances = undefined
        const plan = createReplicationPlan({ nodes: [iter, mesh] }, [{ iteration: iter }, live])
        const restore = plan.keepRecords()
        plan.expand()
        restore()
        assert.equal(Object.hasOwn(live, 'instances'), present)
        assert.deepEqual(live.instances, present ? undefined : ['inherited'])
    }
})

test('scene mesh dimensions allow signed and flat boxes and reject malformed sizes and subminimum primitive dimensions', () => {
    const scene = args => compileScene(compile(`search synth\nscene(mesh(${args})).write(o0)\nrender(o0)`))
    for (const args of [
        '"box", size: [1, 1]',
        `"cone", height: 0.${'0'.repeat(45)}1`,
        '"capsule", radius: 0.0000001',
        '"grid", width: 0.0000001',
        '"icosphere", radius: 0.0000001',
    ]) {
        assert.throws(() => scene(args), /(?:size|height|radius|width) must be/, args)
    }
    for (const size of ['-1, 1, 1', '-1, -1, 1', '1, 0, 1', '0, 0, 0', '1, 1, 0.0000001', '1, 0.000001, 1']) {
        assert.doesNotThrow(() => scene(`"box", size: [${size}]`))
    }
    assert.doesNotThrow(() => scene('"cone", height: 0.000001'))
})

test('bound material signals never defer static world transform validation', () => {
    const time = { type: 'SceneSignal', op: 'time', args: [] }
    const emission = { type: 'SceneSignal', op: '+', args: [binderSignal('i', 'index'), time] }
    const plan = scale => createReplicationPlan({
        materials: { lamp: { emission } },
        nodes: [
            { type: 'iterate', count: 2, binder: 'i' },
            { type: 'group', parent: 0, transform: { scale: [scale, 1, 1] } },
            { type: 'mesh', parent: 1, meshType: 'box', meshParams: {}, material: 'lamp', transform: { scale: [scale, 1, 1] } },
        ],
    })
    assert.equal(plan(2).budget.totalInstances, 2)
    for (const scale of [1e25, 1e-22]) {
        assert.throws(() => plan(scale), error => error instanceof SceneInstancingError && error.code === 'ERR_SCENE_INSTANCE_TRANSFORM')
    }
})

function validReplicateIR(overrides = {}, meshOverrides = {}) {
    return {
        settings: {},
        materials: {},
        nodes: [
            {
                id: 'rep',
                type: 'replicate',
                parent: null,
                copies: 3,
                mode: 'lerp',
                curve: 'linear',
                origin: [0, 0, 0],
                translation: [1, 0, 0],
                rotation: [0, 0, 0],
                orientation: [0, 0, 0],
                scale: [1, 1, 1],
                children: [1],
                ...overrides,
            },
            {
                id: 'box',
                type: 'mesh',
                parent: 0,
                meshType: 'box',
                meshParams: {},
                transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
                children: [],
                ...meshOverrides,
            },
        ],
    }
}

test('createReplicationPlan rejects malformed ir, ir.nodes, and nodes upfront', () => {
    assert.throws(() => createReplicationPlan(null), /ir|object/i)
    assert.throws(() => createReplicationPlan([]), /ir|object/i)
    assert.throws(() => createReplicationPlan({}), /nodes|array/i)
    assert.throws(() => createReplicationPlan({ nodes: 'bad' }), /nodes|array/i)
    assert.throws(() => createReplicationPlan({ nodes: [null] }), /node|object/i)
    assert.throws(() => createReplicationPlan(validReplicateIR(), 'bad-nodes'), /nodes|array/i)
    assert.throws(
        () => createReplicationPlan(validReplicateIR(), [{}, { meshParams: {} }]),
        /replication|object/i
    )
})

test('createReplicationPlan rejects parent cycles and out-of-bounds parent indices', () => {
    // Out-of-bounds and non-integer parent references
    assert.throws(
        () => createReplicationPlan(validReplicateIR({}, { parent: 99 })),
        RangeError
    )
    assert.throws(
        () => createReplicationPlan(validReplicateIR({}, { parent: -1 })),
        RangeError
    )
    assert.throws(
        () => createReplicationPlan(validReplicateIR({}, { parent: '0' })),
        RangeError
    )

    // Cycle check in bounded subprocess so unfixed infinite loop fails fast instead of hanging
    const cycleScript = `
      import { createReplicationPlan } from ${JSON.stringify(REPLICATE_URL)};
      const ir = {
        settings: {},
        materials: {},
        nodes: [
          { id: 'r', type: 'replicate', parent: 1, copies: 2, mode: 'lerp', curve: 'linear',
            origin: [0,0,0], translation: [1,0,0], rotation: [0,0,0], orientation: [0,0,0], scale: [1,1,1] },
          { id: 'm', type: 'mesh', parent: 0, meshType: 'box', meshParams: {},
            transform: { position: [0,0,0], rotation: [0,0,0], scale: [1,1,1] } },
        ],
      };
      try {
        createReplicationPlan(ir);
        process.exit(2);
      } catch (err) {
        if (err instanceof RangeError && /cycle/i.test(err.message)) process.exit(0);
        console.error(err);
        process.exit(3);
      }
    `
    const probe = spawnSync(process.execPath, ['--input-type=module', '-e', cycleScript], {
        encoding: 'utf8',
        timeout: 1500,
    })
    assert.equal(probe.signal, null, `cycle detection must not hang (signal=${probe.signal})`)
    assert.equal(probe.status, 0, `expected cycle RangeError (status=${probe.status}): ${probe.stderr}`)
})

test('createReplicationPlan rejects prototype-polluted curves, invalid mode/copies/vectors, and formats Symbol nodeId', () => {
    assert.throws(() => createReplicationPlan(validReplicateIR({ curve: 'toString' })), /curve/i)
    assert.throws(() => createReplicationPlan(validReplicateIR({ curve: 'unknownCurve' })), /curve/i)
    assert.throws(() => createReplicationPlan(validReplicateIR({ mode: 'bogus' })), /mode/i)
    assert.throws(() => createReplicationPlan(validReplicateIR({ copies: 0 })), /copies/i)
    assert.throws(() => createReplicationPlan(validReplicateIR({ copies: 1.5 })), /copies/i)
    assert.throws(() => createReplicationPlan(validReplicateIR({ copies: Number.NaN })), /copies/i)
    assert.throws(() => createReplicationPlan(validReplicateIR({ translation: null })), /translation/i)
    assert.throws(() => createReplicationPlan(validReplicateIR({ scale: [1, 1] })), /scale/i)

    assert.throws(
        () => createReplicationPlan(validReplicateIR({ scale: [0, 1, 1] }, { id: Symbol('symMesh') })),
        (err) => err instanceof SceneInstancingError && err.message.includes('Symbol(symMesh)')
    )
})

test('createReplicationPlan shares REPLICATE_MODES (lerp/step) and compiles repository replicate fixtures', () => {
    assert.deepEqual(REPLICATE_MODES, ['lerp', 'step'])
    for (const fixture of ['replicate-line.dsl', 'replicate-ring.dsl', 'replicate-nested.dsl']) {
        const source = fs.readFileSync(path.join(FIXTURES_DIR, fixture), 'utf8')
        const compiled = compile(source)
        assert.deepEqual(compiled.diagnostics, [], `${fixture} must parse cleanly`)
        const ir = compileScene(compiled)
        const tree = SceneTree.fromIR(ir)
        assert.equal(tree.hasReplicateNodes, true, `${fixture} must produce a replication plan`)
        const expanded = tree.expandReplicatedInstances()
        assert.ok(expanded.size > 0, `${fixture} must expand at least one mesh`)
    }
})

test('replicated loaded meshes use only their own identity and generation for batch counts', () => {
    const mesh = (meshRef, meshParams) => ({ type: 'mesh', parent: 0, meshType: 'loaded', meshRef, meshParams, transform: {} })
    const batches = (...meshes) => createReplicationPlan({
        nodes: [{ type: 'iterate', binder: 'i', count: 2 }, ...meshes]
    }).budget.batchKeyCount

    const inherited = Object.create({ meshId: 'mesh0', generation: 1 })
    assert.equal(batches(mesh('mesh0', inherited), mesh('mesh1', inherited)), 2)
    assert.equal(batches(mesh('mesh0', inherited), mesh('mesh0', {})), 1)
    assert.equal(batches(mesh('mesh0', { meshId: 'mesh0', generation: 1 }),
        mesh('mesh0', { meshId: 'mesh0', generation: 2 })), 2)
})

test('createReplicationPlan formats unformattable iterate() fields, handles null loaded meshParams, and guards ir.materials with Object.hasOwn', () => {
    const nullProto = Object.create(null)
    assert.throws(
        () => createReplicationPlan({
            nodes: [
                { type: 'iterate', binder: nullProto, count: 1 },
                { type: 'mesh', parent: 0, meshType: 'box', meshParams: {}, transform: {} }
            ]
        }),
        /iterate\(\) binder must be a non-empty string, got \[object Object\]/
    )
    assert.throws(
        () => createReplicationPlan({
            nodes: [
                { type: 'iterate', binder: 'i', count: nullProto },
                { type: 'mesh', parent: 0, meshType: 'box', meshParams: {}, transform: {} }
            ]
        }),
        (err) => err instanceof RangeError && err.message.includes('iterate() count must be a positive safe integer, got [object Object]')
    )
    const loadedPlan = createReplicationPlan({
        nodes: [
            { type: 'iterate', binder: 'i', count: 1 },
            { type: 'mesh', parent: 0, meshType: 'loaded', meshRef: 'meshA', meshParams: null, transform: {} }
        ]
    })
    assert.equal(loadedPlan.budget.totalInstances, 1)

    const protoMaterials = Object.create({ mat: { albedoSurface: 'leaked_surface' } })
    const protoPlan = createReplicationPlan({
        materials: protoMaterials,
        nodes: [
            { type: 'iterate', binder: 'i', count: 1 },
            { type: 'mesh', parent: 0, meshType: 'box', material: 'mat', meshParams: {}, transform: {} }
        ]
    })
    assert.equal(protoPlan.budget.totalInstances, 1)
})

test('echo copies the original repeat vector without consulting its iterator', () => {
    const ir = validReplicateIR()
    const [repeat, desc] = ir.nodes
    const echo = { type: 'echo', copies: 2, options: {}, children: [1] }
    repeat.parent = 0
    repeat.children = [2]
    desc.parent = 1
    repeat.translation[Symbol.iterator] = () => { throw new Error('repeat iterator') }
    const mesh = {}
    const plan = createReplicationPlan({ nodes: [echo, repeat, desc] }, [{}, { replication: repeat }, mesh])
    plan.expand()
    assert.equal(mesh.instances.length, 6)
    assert.deepEqual(mesh.instances.map(row => row.worldMatrix[12]), [0, 0.5, 1, 0, 0.5, 1])
})

test('replication snapshots own instance records and independent index paths', () => {
    const ir = validReplicateIR()
    const mesh = {}
    const plan = createReplicationPlan(ir, [{ replication: ir.nodes[0] }, mesh])
    const length = Array.prototype.length
    const original = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    try {
        Object.defineProperty(Array.prototype, '0', {
            configurable: true,
            set() { throw new Error('inherited expansion slot') }
        })
        plan.expand()
    } finally {
        if (original) Object.defineProperty(Array.prototype, '0', original)
        else delete Array.prototype[0]
        Array.prototype.length = length
    }
    assert.deepEqual(mesh.instances.map(row => row.indexPath), [[0], [1], [2]])
})

test('replication constructs and restores frames without inherited array operations', () => {
    const ir = validReplicateIR()
    const mesh = {}
    const fail = () => { throw new Error('inherited replication operation') }
    const proto = Array.prototype
    const keys = ['map', 'some', 'slice', 'reduce', 'unshift', 'findIndex', Symbol.iterator, '0']
    const original = keys.map(key => Object.getOwnPropertyDescriptor(proto, key))
    const length = proto.length
    try {
        for (let i = 0; i < keys.length; i++) {
            Object.defineProperty(proto, keys[i], keys[i] === '0'
                ? { configurable: true, get: fail, set: fail }
                : { configurable: true, value: fail })
        }
        const plan = createReplicationPlan(ir, [{ replication: ir.nodes[0] }, mesh])
        plan.expand()
        const restore = plan.keepRecords()
        ir.nodes[0].translation[0] = 9
        plan.expand()
        restore()
    } finally {
        for (let i = 0; i < keys.length; i++) {
            if (original[i]) Object.defineProperty(proto, keys[i], original[i])
            else delete proto[keys[i]]
        }
        proto.length = length
    }
    assert.deepEqual(mesh.instances.map(row => row.indexPath), [[0], [1], [2]])
    assert.deepEqual(mesh.instances.map(row => row.worldMatrix[12]), [0, 0.5, 1])
})

test('replication reports the instance path without inherited array joins', () => {
    const ir = validReplicateIR({ translation: [NaN, 0, 0] })
    const join = Array.prototype.join
    let error
    try {
        Array.prototype.join = () => { throw new Error('inherited join') }
        createReplicationPlan(ir)
    } catch (caught) {
        error = caught
    } finally {
        Array.prototype.join = join
    }
    assert.equal(error?.code, 'ERR_SCENE_INSTANCE_TRANSFORM')
    assert.match(error.message, /'box'\[0\] translation/)
})
