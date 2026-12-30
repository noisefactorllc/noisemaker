import assert from 'node:assert/strict'
import test from 'node:test'
import { expand } from '../src/runtime/expander.js'
import { computeProgramOverlap } from '../src/runtime/tiling.js'
import { withEffectsMap } from '../src/runtime/registry.js'

function without(Type, key, run) {
    const original = Object.getOwnPropertyDescriptor(Type.prototype, key)
    const fail = function (value) {
        // Plan validation tracks objects. The expander looks up surface names.
        if (Type === Set && key === 'has' && typeof value !== 'string') return original.value.call(this, value)
        throw new Error(Type.name + ' ' + String(key))
    }
    try {
        Object.defineProperty(Type.prototype, key, original.get
            ? { ...original, get: fail }
            : { ...original, value: fail })
        return run()
    } finally {
        Object.defineProperty(Type.prototype, key, original)
    }
}

function copyGraph() {
    const read = { builtin: true, op: '_read', temp: 0, args: { tex: { kind: 'output', name: 'o1' } } }
    const write = { builtin: true, op: '_write', temp: 1, from: 0, args: { tex: { kind: 'output', name: 'o2' } } }
    return expand({ plans: [{ chain: [read, write], write: 'o2' }] })
}

for (const [Type, names] of [[Map, ['set', 'has', 'get', Symbol.iterator]], [Set, ['has', Symbol.iterator]]]) {
    for (const name of names) {
        test('output copy expands without ' + Type.name + ' ' + String(name), () => {
            const graph = without(Type, name, copyGraph)
            assert.deepEqual(graph.errors, [])
            assert.deepEqual(graph.passes.map(p => p.outputs.color), ['global_o2'])
        })
    }
}

test('pass construction does not consult the inherited map size getter', () => {
    const effect = {
        name: 'stable', namespace: 'synth', tiling: 'exact',
        passes: [{ program: 'main', inputs: {}, outputs: { color: 'outputTex' } }],
        globals: {}, textures: {}, programs: { main: {} }
    }
    const step = { op: 'synth.stable', args: {}, temp: 0 }
    const input = { plans: [{ chain: [step], write: 'o0' }], render: 'o0' }
    const graph = withEffectsMap(new Map([['synth.stable', effect]]), () =>
        without(Map, 'size', () => expand(input)))
    assert.deepEqual(graph.errors, [])
    assert.ok(graph.passes.length)
})

test('tiling keeps the unassigned tail radius without consulting the inherited map size', () => {
    const input = { plans: [{ chain: [{ temp: 0, op: 'demo' }] }] }
    const run = () => computeProgramOverlap(input, { getEffect: () => ({
        tiling: 'overlap', samplingRadius: 4, passes: [], textures: {}
    }) })
    const expected = run()
    assert.equal(expected.overlap, 4)
    assert.deepEqual(without(Map, 'size', run), expected)
})
