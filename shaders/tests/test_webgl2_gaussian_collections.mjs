import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { readFileSync } from 'node:fs'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'
import { encodeGaussianPly, GAUSSIAN_PLY_PROPERTIES } from '../src/runtime/gaussian-ply.js'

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

test('PLY property names initialize without the default array iterator', () => {
    const source = readFileSync(new URL('../src/runtime/gaussian-ply.js', import.meta.url), 'utf8')
    const body = source.replace(/^import \{[^}]*\} from .*$/gm, '').replace(/^export /gm, '')
    const count = runInNewContext(`
        Array.prototype[Symbol.iterator] = () => { throw new Error('array iteration') }
        ${body}
        PROPERTY_SET.size
    `, { TextEncoder, TextDecoder })
    assert.equal(count, GAUSSIAN_PLY_PROPERTIES.length)
})

for (const name of ['add', 'has', Symbol.iterator]) {
    test('PLY accepts a set of property names without Set ' + String(name), () => {
        const vertex = Object.fromEntries(GAUSSIAN_PLY_PROPERTIES.map(key => [key, key === 'rot_0' ? 1 : 0]))
        const propertyOrder = new Set(GAUSSIAN_PLY_PROPERTIES)
        const expected = encodeGaussianPly([vertex])
        const result = without(Set, name, () => encodeGaussianPly([vertex], { propertyOrder }))
        assert.deepEqual(result, expected)
    })
}

for (const name of ['get', 'has', 'set', 'delete', 'entries', 'values', 'keys', 'clear', 'size', Symbol.iterator]) {
    test('program reuse and cleanup without Map ' + String(name), () => {
        const backend = new WebGL2Backend({})
        const program = { handle: {}, _cacheKey: 'p' }
        const picked = without(Map, name, () => {
            backend.recycleProgram(program)
            if (backend.mrtAttachesTexture('unused', 'color')) throw new Error('unexpected attachment')
            const hit = backend._takeCachedProgram('p')
            backend.destroy()
            return hit
        })
        assert.equal(picked, program)
        assert.equal(backend._programCache.size, 0)
    })
}

for (const name of ['add', 'has', 'delete', 'clear', 'values', Symbol.iterator]) {
    test('cached framebuffer and build cleanup without Set ' + String(name), () => {
        const backend = new WebGL2Backend({})
        const ids = new Set(['color', 'depth'])
        backend.fbos.set('mrt', {})
        let rejected = false
        backend._linkBatches.add({ reject() { rejected = true } })
        const attached = without(Set, name, () => {
            backend.createMRTFBO('mrt', [], ids)
            backend.cancelBuilds(new Error('cancelled'))
            backend.recycleProgram({ handle: {}, _cacheKey: 'p' })
            return backend.mrtAttachesTexture('mrt', 'depth')
        })
        assert.equal(attached, true)
        assert.equal(rejected, true)
        assert.equal(backend._linkBatches.size, 0)
    })
}
