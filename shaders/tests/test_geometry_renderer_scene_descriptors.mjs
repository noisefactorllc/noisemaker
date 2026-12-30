import assert from 'node:assert/strict'
import test from 'node:test'
import { createSphere } from '../src/geometry/primitives.js'
import { validateSamplingRadius } from '../src/portable/tiling-spec.js'
import { crossLayout } from '../src/renderer/cubeExport.js'
import { EditHistory } from '../src/renderer/edit-history.js'
import { classifySoftwareRendering } from '../src/renderer/software-rendering.js'
import { ViewContext } from '../src/renderer/view-context.js'
import { mapFieldToInstances } from '../src/scene/instance-sample.js'
import { SceneNode } from '../src/scene/node.js'
import { scatterWeighted } from '../src/scene/scatter-weighted.js'

function withInheritedAccessor(key, run) {
    const prior = Object.getOwnPropertyDescriptor(Object.prototype, key)
    try {
        Object.defineProperty(Object.prototype, key, {
            __proto__: null, configurable: true, value() { throw new Error('inherited accessor') }
        })
        return run()
    } finally {
        delete Object.prototype[key]
        if (prior) Object.defineProperty(Object.prototype, key, prior)
    }
}

test('sphere geometry keeps position and index data', () => {
    const sphere = () => createSphere({ segments: 4 })
    assert.deepEqual(withInheritedAccessor('get', sphere), sphere())
})

test('sampling radius reports the original diagnostic', () => {
    const errors = withInheritedAccessor('set', () => validateSamplingRadius(-1))
    assert.equal(errors[0].code, 'invalid-value')
    assert.equal(errors[0].path, 'samplingRadius')
})

test('cube export snapshots each face with its own data property', () => {
    const faces = Array.from({ length: 6 }, () => ({ width: 1, height: 1, data: new Uint8Array(4) }))
    const out = withInheritedAccessor('get', () => crossLayout(faces))
    assert.deepEqual([out.width, out.height], [4, 3])
})

test('edit history reads back the committed source', async () => {
    const history = new EditHistory({ currentDsl: 'a', compile(dsl) {
        this.currentDsl = dsl
        return {}
    } })
    await history.commit('b', 'dsl')
    assert.equal(withInheritedAccessor('get', () => history.entries)[0].after, 'b')
})

test('software fallback preserves the unavailable reason', () => {
    const result = withInheritedAccessor('set', () => classifySoftwareRendering())
    assert.deepEqual(result.reasons, ['WebGL2 is unavailable'])
})

test('view copy restores missing position slots', () => {
    const src = new ViewContext(), dst = new ViewContext()
    delete dst.position[0]
    withInheritedAccessor('get', () => dst.copyFrom(src))
    assert.deepEqual(dst.position, src.position)
})

const field = { width: 1, height: 1, channels: 1, data: new Float32Array([1]) }

test('instance mapping retains source fields', () => {
    const item = { ordinal: 7, uv: [0.25, 0.5], position: [1, 2, 3] }
    const result = withInheritedAccessor('set', () => mapFieldToInstances([item], field, { opacity: { channel: 'r' } }))
    assert.equal(result[0].ordinal, 7)
    assert.equal(result[0].opacity, 1)
})

test('child links remain bidirectional', () => {
    const root = new SceneNode(), child = new SceneNode()
    withInheritedAccessor('get', () => root.addChild(child))
    assert.equal(root.children[0], child)
    assert.equal(child.parent, root)
})

test('weighted scatter keeps the selected cell', () => {
    const result = withInheritedAccessor('set', () => scatterWeighted({ source: field, count: 1 }))
    assert.equal(result[0].cell, 0)
})

test('zero mass diagnostics preserve the original cause', () => {
    const diagnostics = []
    const source = { ...field, data: new Float32Array([0]) }
    const result = withInheritedAccessor('get', () => scatterWeighted({ source, count: 1, diagnostics }))
    assert.deepEqual(result, [])
    assert.equal(diagnostics[0].code, 'zero-mass')
})
