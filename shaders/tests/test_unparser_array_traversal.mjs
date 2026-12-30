import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { formatValue, unparse, unparseCall } from '../src/lang/unparser.js'

function withoutSlot(key, run) {
    const previous = Object.getOwnPropertyDescriptor(Array.prototype, key)
    try {
        Object.defineProperty(Array.prototype, key, {
            configurable: true,
            get() { throw new Error('unexpected inherited read') },
            set() { throw new Error('unexpected inherited write') }
        })
        return run()
    } finally {
        if (previous) Object.defineProperty(Array.prototype, key, previous)
        else delete Array.prototype[key]
    }
}

for (const method of ['map', 'iterator']) {
    test('scene keyword ranks load without array ' + method, () => {
        // Isolate the loader from the test runner while the prototype is changed.
        const source = `
            import '../src/lang/unparser.js'
            const key = ${method === 'iterator' ? 'Symbol.iterator' : "'map'"}
            const original = Array.prototype[key]
            let api
            try {
                Array.prototype[key] = () => { throw new Error('unexpected array method') }
                api = await import('../src/lang/unparser.js?fresh')
            } finally {
                Array.prototype[key] = original
            }
            const num = value => ({ type: 'Number', value })
            const kwargs = { radius: num(3), intensity: num(2), mode: num(1) }
            const gi = { type: 'Call', name: 'gi', args: [], kwargs }
            const _ast = { type: 'Call', name: 'scene', args: [gi] }
            const step = { scene: true, op: '_scene.scene', args: { _ast } }
            console.log(api.unparse({ plans: [{ chain: [step] }] }))
        `
        const result = spawnSync(process.execPath, ['--input-type=module', '--eval', source], {
            cwd: fileURLToPath(new URL('.', import.meta.url)), encoding: 'utf8'
        })
        assert.equal(result.status, 0, result.stderr)
        assert.match(result.stdout, /gi\(mode: 1, intensity: 2, radius: 3\)/)
    })
}

test('integer mantissas never use a prototype fraction', () => {
    assert.equal(withoutSlot('1', () => formatValue(1e-7)), '0.0000001')
})

test('short colors fill missing channels with zero', () => {
    const call = { name: 'shade', args: [{ type: 'Color', value: [0.5] }] }
    assert.equal(withoutSlot('2', () => unparseCall(call)), 'shade(#800000)')
})

test('missing let arguments keep their position without reading inherited names', () => {
    const missing = Object.assign(Object.create({ name: 'hidden' }), { type: 'Ident' })
    const call = { name: 'noise', args: [{ type: 'Number', value: 0 }, missing, { type: 'Boolean', value: false }] }
    assert.equal(withoutSlot('1', () => unparseCall(call, { letArguments: true })), 'noise(0, , false)')
})

test('visible lets accept arrays and sets and reject invalid own options', () => {
    const program = { searchNamespaces: ['synth'], plans: [] }
    for (const visibleLets of [undefined, null, ['name'], new Set(['name'])]) {
        assert.equal(unparse(program, {}, { visibleLets }), 'search synth\n')
    }
    assert.equal(unparse(program, {}, Object.create({ visibleLets: 123 })), 'search synth\n')
    assert.throws(() => unparse(program, {}, { visibleLets: 123 }), TypeError)
})

test('an absent elif source uses the compiled condition', () => {
    const source = { condition: { type: 'Number', value: 1 }, elif: [] }
    const plans = [{ type: 'Branch', source, elif: [{ cond: 2 }] }]
    assert.equal(withoutSlot('0', () => unparse({ plans })), 'if (1) {\n} elif (2) {\n}')
})

test('scene calls preserve their arguments when descriptor fields are inherited', () => {
    const fov = { type: 'Number', value: 45 }
    const camera = { type: 'Call', name: 'camera', args: [], kwargs: { fov } }
    const _ast = { type: 'Call', name: 'scene', args: [camera] }
    const step = { scene: true, op: '_scene.scene', args: { _ast } }
    const program = { plans: [{ chain: [step] }] }
    const expected = unparse(program)
    assert.match(expected, /camera\(fov: 45\)/)
    const old = Object.getOwnPropertyDescriptor(Object.prototype, 'get')
    let text
    try {
        Object.defineProperty(Object.prototype, 'get', {
            __proto__: null, configurable: true, value() { throw new Error('inherited descriptor getter') }
        })
        text = unparse(program)
    } finally {
        if (old) Object.defineProperty(Object.prototype, 'get', { __proto__: null, ...old })
        else delete Object.prototype.get
    }
    assert.equal(text, expected)
})
