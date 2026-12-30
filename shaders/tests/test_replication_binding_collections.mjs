import assert from 'node:assert/strict'
import test from 'node:test'
import { StillSurfaces } from '../src/rendering/still-surfaces.js'
import { collectBindings } from '../src/scene/bindings.js'
import { evaluateSignal, statefulNodes } from '../src/scene/signals.js'
import { createReplicationPlan } from '../src/scene/replicate.js'
import { validateEvaluatedSceneBindings } from '../src/scene/binding-specs.js'

function without(Type, key, run) {
    const original = Object.getOwnPropertyDescriptor(Type.prototype, key)
    const fail = () => { throw new Error(Type.name + ' ' + String(key)) }
    try {
        Object.defineProperty(Type.prototype, key, original.get
            ? { ...original, get: fail }
            : { ...original, value: fail })
        return run()
    } finally {
        Object.defineProperty(Type.prototype, key, original)
    }
}

function checkFog() {
    let reads = 0
    const target = { mode: 'linear', get near() { reads++; return 2 }, far: 10 }
    const binding = { target, channel: 'near', kind: 'fog' }
    validateEvaluatedSceneBindings({ fog: target }, [binding, binding])
    return reads
}

for (const [Type, names] of [
    [Set, ['add', 'has', 'values', Symbol.iterator]],
    [Map, ['has', 'get', 'set']]
]) {
    for (const name of names) {
        test('fog validation snapshots near once without ' + Type.name + ' ' + String(name), () => {
            assert.equal(without(Type, name, checkFog), 1)
        })
    }
}

test('parent scale checks do not iterate the transform field array', () => {
    const target = { _scale: [1, 1, 1], children: [{}] }
    const binding = { target, channel: 'scale', index: 0 }
    without(Array, Symbol.iterator, () => validateEvaluatedSceneBindings({}, [binding]))
    target.parent = target
    assert.throws(() => without(Set, 'has', () => validateEvaluatedSceneBindings({}, [binding])), /parent cycle/)
})

function setup() {
    const iter = { type: 'iterate', binder: 'i', count: 1 }
    const desc = { type: 'mesh', parent: 0, meshType: 'box', meshParams: {}, transform: {} }
    const mesh = {}
    const plan = createReplicationPlan({ nodes: [iter, desc] }, [{ iteration: iter }, mesh])
    return { plan, mesh }
}

for (const [Type, names] of [
    [Map, [Symbol.iterator, 'entries', 'get']],
    [Set, ['add', 'clear', 'size']]
]) {
    for (const name of names) {
        test('replication publishes records without ' + Type.name + ' ' + String(name), () => {
            const { plan, mesh } = setup()
            const records = without(Type, name, () => plan.expand())
            assert.equal(records.get(mesh), mesh.instances)
            assert.deepEqual(mesh.instances[0].indexPath, [0])
        })
    }
}

test('empty replication still identifies an unused declaration', () => {
    const nodes = [{ type: 'replicate' }]
    assert.throws(() => without(Set, 'values', () => createReplicationPlan({ nodes })), /requires a mesh descendant/)
})

test('scene bindings preserve channel order when set helpers change', () => {
    const time = { type: 'SceneSignal', op: 'time', args: [] }
    for (const name of ['add', 'has', 'delete']) {
        const root = { threshold: time, _position: [time, 0, 0] }
        const result = without(Set, name, () => collectBindings({ root }))
        assert.deepEqual(result.map(binding => binding.channel), ['position', 'threshold'])
    }
})

test('stateful signal dependencies are visited before their consumers without inherited map hooks', () => {
    const a = { type: 'SceneSignal', op: 'stateful', args: ['a', 'select', 0, [1]] }
    const b = { type: 'SceneSignal', op: 'stateful', args: ['b', 'select', 0, [a]] }
    for (const name of ['set', 'forEach']) {
        assert.deepEqual(without(Map, name, () => statefulNodes([b, a])), [a, b])
    }
})

test('scene time uses the cached phase even when map lookups change', () => {
    const time = { type: 'SceneSignal', op: 'time', args: [] }
    for (const name of ['has', 'get', 'set']) {
        const cache = new Map()
        const values = without(Map, name, () => [
            evaluateSignal(time, 0.25, cache), evaluateSignal(time, 0.75, cache)
        ])
        assert.deepEqual(values, [0.25, 0.25])
    }
})

test('still surface versions change only for changed uniforms without inherited collection hooks', () => {
    const probe = () => {
        const uniforms = { scale: 1 }
        const pass = { id: 'p', program: 'fill', inputs: {}, outputs: { color: 'global_o1' }, uniforms }
        const graph = { programs: { fill: { glsl: 'uniform float scale;' } }, passes: [pass] }
        const globalUniforms = { resolution: [64, 64], fullResolution: [64, 64], tileOffset: [0, 0], renderScale: 1 }
        const surfaces = new StillSurfaces({ graph, globalUniforms, width: 64, height: 64, frameIndex: 1, sceneStartIndex: () => 1 })
        const initial = surfaces.version('o1')
        const same = surfaces.version('o1')
        uniforms.scale = 2
        return [initial, same, surfaces.version('o1')]
    }
    function check([initial, same, changed]) {
        assert.ok(initial > 0)
        assert.equal(same, initial)
        assert.equal(changed, initial + 1)
    }
    for (const name of ['get', 'set', 'has', 'clear', 'values']) {
        check(without(Map, name, probe))
    }
    for (const name of ['has', 'add', 'values']) {
        check(without(Set, name, probe))
    }
})
