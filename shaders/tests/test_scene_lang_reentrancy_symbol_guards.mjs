import assert from 'node:assert/strict'
import test from 'node:test'

import { RandomCallError, resolveRandom } from '../src/lang/randomize.js'
import { mat4 } from '../src/scene/linalg.js'
import { SceneTree } from '../src/scene/tree.js'

test('mat4.multiply, mat4.transpose, and mat4.invert stay re-entrant under operand getters', () => {
    const id = mat4.create()
    const diag2 = [
        2, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
    ]
    const bReenter = Array.from(id)
    Object.defineProperty(bReenter, 0, {
        enumerable: true,
        configurable: true,
        get() {
            mat4.multiply(mat4.create(), id, id)
            return 1
        },
    })
    const mulOut = mat4.create()
    mat4.multiply(mulOut, diag2, bReenter)
    assert.equal(mulOut[0], 2)

    const tReenter = [
        1, 2, 3, 4,
        5, 6, 7, 8,
        9, 10, 11, 12,
        13, 14, 15, 16,
    ]
    Object.defineProperty(tReenter, 5, {
        enumerable: true,
        configurable: true,
        get() {
            mat4.transpose(mat4.create(), id)
            return 6
        },
    })
    const tOut = mat4.create()
    mat4.transpose(tOut, tReenter)
    assert.equal(tOut[1], 5)
    assert.equal(tOut[5], 6)

    const invReenter = Array.from(diag2)
    Object.defineProperty(invReenter, 5, {
        enumerable: true,
        configurable: true,
        get() {
            mat4.invert(mat4.create(), id)
            return 1
        },
    })
    const invOut = mat4.create()
    assert.ok(mat4.invert(invOut, invReenter) !== null)
    assert.equal(invOut[0], 0.5)
})

test('SceneTree.fromIR environment skips properties deleted by an earlier getter instead of copying inherited values', () => {
    const proto = { intensity: 9 }
    const env = Object.create(proto)
    Object.defineProperty(env, 'first', {
        enumerable: true,
        configurable: true,
        get() {
            delete env.intensity
            return 1
        },
    })
    Object.defineProperty(env, 'intensity', {
        value: 2,
        enumerable: true,
        configurable: true,
        writable: true,
    })

    const tree = SceneTree.fromIR({ environment: env })
    assert.equal(Object.hasOwn(tree.environment, 'intensity'), false)
    assert.equal(tree.environment.intensity, undefined)
    assert.equal(tree.environment.first, 1)

    // Getter flipping own intensity to non-enumerable must also skip copying it (matching Object.entries)
    const hiddenEnv = {}
    Object.defineProperty(hiddenEnv, 'first', {
        enumerable: true,
        configurable: true,
        get() {
            Object.defineProperty(hiddenEnv, 'intensity', { enumerable: false })
            return 1
        },
    })
    Object.defineProperty(hiddenEnv, 'intensity', {
        value: 9,
        enumerable: true,
        configurable: true,
        writable: true,
    })
    const tree2 = SceneTree.fromIR({ environment: hiddenEnv })
    assert.equal(Object.hasOwn(tree2.environment, 'intensity'), false)
    assert.equal(tree2.environment.first, 1)
})

test('randomize preserves enumerable own symbol metadata on cloned vec2 calls and ignores deleted own kwargs', () => {
    const meta = Symbol('meta')
    const hidden = Symbol('hidden')
    const vecCall = {
        type: 'Call',
        name: 'vec2',
        args: [
            { type: 'Random', fn: 'rand', args: [] },
            { type: 'Number', value: 1 },
        ],
        [meta]: 7,
    }
    Object.defineProperty(vecCall, hidden, {
        value: 99,
        enumerable: false,
        configurable: true,
    })
    const resolvedVec = resolveRandom(vecCall, { seed: 7, key: 'k' })
    assert.equal(resolvedVec[meta], 7)
    assert.equal(Object.hasOwn(resolvedVec, hidden), false)

    const proto = { max: { type: 'Number', value: 999 } }
    const kwargs = Object.create(proto)
    Object.defineProperty(kwargs, 'min', {
        enumerable: true,
        configurable: true,
        get() {
            delete kwargs.max
            return { type: 'Number', value: 2 }
        },
    })
    Object.defineProperty(kwargs, 'max', {
        value: { type: 'Number', value: 3 },
        enumerable: true,
        configurable: true,
        writable: true,
    })
    assert.throws(
        () => resolveRandom({ type: 'Random', fn: 'rand', args: [], kwargs }, { seed: 7, key: 'k' }),
        (err) => err instanceof RandomCallError && err.code === 'S012',
    )

    // Getter hiding own max via enumerable: false must also skip binding it (matching Object.entries)
    const hiddenKwargs = {}
    Object.defineProperty(hiddenKwargs, 'min', {
        enumerable: true,
        configurable: true,
        get() {
            Object.defineProperty(hiddenKwargs, 'max', { enumerable: false })
            return { type: 'Number', value: 2 }
        },
    })
    Object.defineProperty(hiddenKwargs, 'max', {
        value: { type: 'Number', value: 999 },
        enumerable: true,
        configurable: true,
        writable: true,
    })
    assert.throws(
        () => resolveRandom({ type: 'Random', fn: 'rand', args: [], kwargs: hiddenKwargs }, { seed: 7, key: 'k' }),
        (err) => err instanceof RandomCallError && err.code === 'S012',
    )
})
