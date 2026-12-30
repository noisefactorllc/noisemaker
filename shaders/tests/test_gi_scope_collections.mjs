import assert from 'node:assert/strict'
import test from 'node:test'
import { countCopies, countGlowing } from '../src/scene/gi.js'

for (const count of [countCopies, countGlowing]) {
    for (const method of ['get', 'set']) {
        test(`${count.name} reads a shared scope once per evaluation after replacing WeakMap ${method}`, () => {
            let reads = 0
            let copies = 3
            const group = {
                type: 'replicate',
                children: [1, 2],
                get copies() { reads++; return copies }
            }
            const mesh = () => ({ type: 'mesh', meshType: 'box', material: 'light' })
            const scene = { nodes: [group, mesh(), mesh()], materials: { light: { emission: 1 } } }
            const evaluate = () => {
                const original = Object.getOwnPropertyDescriptor(WeakMap.prototype, method)
                try {
                    Object.defineProperty(WeakMap.prototype, method, {
                        ...original, value() { throw new Error('unexpected WeakMap ' + method) }
                    })
                    return count(scene, type => type === 'box')
                } finally {
                    Object.defineProperty(WeakMap.prototype, method, original)
                }
            }
            assert.equal(evaluate(), 6)
            assert.equal(reads, 1)
            copies = 4
            assert.equal(evaluate(), 8)
            assert.equal(reads, 2)
        })
    }
}
