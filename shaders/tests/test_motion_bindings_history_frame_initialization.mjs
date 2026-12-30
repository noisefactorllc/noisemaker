import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { STEPS_PER_SECOND } from '../src/runtime/simulation-clock.js'

// Run module initialization in a fresh realm so the host and its loader
// never see the inherited hooks.
function initialize(file, hooks, check) {
    const source = readFileSync(new URL('../src/' + file + '.js', import.meta.url), 'utf8')
    const body = source.replace(/^import .*$/gm, '').replace(/^export /gm, '')
    return runInNewContext(`
        const fail = () => { throw new Error('inherited hook') }
        ${hooks}
        ${body}
        ${check}
    `, { TextEncoder, STEPS_PER_SECOND })
}

for (const [file, name, expected] of [
    ['runtime/point-motion', 'solvers', ['points.flow', 'points.physical', 'points.flock', 'points.life',
        'points.hydraulic', 'points.physarum', 'points.lenia']],
    ['scene/binding-specs', 'UNSAFE_CHANNEL_KEYS', ['__proto__', 'constructor', 'prototype']],
    ['renderer/edit-history', 'routes', ['controls', 'dsl', 'nodes', 'host', 'mcp']]
]) {
    test(file + ' initializes all keys without the inherited array iterator', () => {
        const actual = initialize(file, 'Array.prototype[Symbol.iterator] = fail', name)
        assert.deepEqual([...actual], expected)
    })
}

for (const key of ['Symbol.iterator', '0']) {
    test('frame slots ignore inherited ' + key + ' on the allocation descriptor', () => {
        const slots = initialize('runtime/frame-export', `
            Object.defineProperty(Object.prototype, ${key}, { get: fail, set: fail })
        `, `
            const adapter = { createSlot() {}, begin() {}, poll() {}, read() {}, destroySlot() {} }
            new FrameExportQueue(adapter, { slots: 2 })._slots
        `)
        assert.equal(slots.length, 2)
        assert.notEqual(slots[0], slots[1])
        for (let i = 0; i < slots.length; i++) {
            assert.ok(Object.hasOwn(slots, i))
            assert.equal(slots[i].pending, false)
        }
    })
}
