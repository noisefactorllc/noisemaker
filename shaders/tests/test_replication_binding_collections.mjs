import assert from 'node:assert/strict'
import test from 'node:test'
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
