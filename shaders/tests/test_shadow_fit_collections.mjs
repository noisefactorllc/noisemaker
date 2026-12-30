import assert from 'node:assert/strict'
import test from 'node:test'
import { CasterBoxes, ShadowView } from '../src/rendering/shadow-fit.js'
import { mat4 } from '../src/scene/linalg.js'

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

const bounds = () => ({ middle: [0, 0, 0], half: [1, 1, 1] })

for (const key of ['has', 'add']) {
    test(`caster collection terminates on cyclic parents after replacing Set ${key}`, () => {
        const node = { meshType: 'box', getWorldMatrix: () => mat4.create() }
        node.parent = node
        const boxes = new CasterBoxes()
        without(Set, key, () => boxes.collect([node], [], bounds))
        assert.equal(boxes.count, 1)
        assert.equal(boxes.owners[0], node)
        assert.equal(boxes.reach(0, 1, 0, 0), 1)
    })
}

for (const key of ['add', 'clear']) {
    test(`shadow fitting updates excluded meshes across frames after replacing Set ${key}`, () => {
        const floor = { meshType: 'plane', getWorldMatrix: () => mat4.create() }
        const world = mat4.create()
        world[13] = 4
        const sphere = { meshType: 'sphere', getWorldMatrix: () => world }
        const boxes = new CasterBoxes()
        const view = new ShadowView()
        const fit = () => view.fit([0, -1, 0], boxes)
        boxes.collect([floor, sphere], [], bounds)
        assert.equal(without(Set, key, fit), true)
        assert.equal(view.idle.size, 1)
        assert.equal(view.idle.has(floor), true)
        boxes.collect([sphere], [], bounds)
        assert.equal(without(Set, key, fit), true)
        assert.equal(view.idle.size, 0)
    })
}
