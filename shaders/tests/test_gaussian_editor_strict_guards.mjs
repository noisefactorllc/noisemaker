import test from 'node:test'
import assert from 'node:assert/strict'
import { CanvasRenderer, compileGraph } from '../src/index.js'
import { createGaussianEditor, createGaussianView } from '../src/renderer/gaussian-editor.js'
import { GpuMemoryBudget } from '../src/runtime/gpu-memory-budget.js'
import { SceneTree } from '../src/scene/tree.js'

const VALID_DSL = 'search synth\nscene(group(id: "focus", pos: [0, 0, 0])).write(o0)\nrender(o0)\n'

function makeRenderableResource() {
    return {
        id: 'res0',
        kind: 'gaussians',
        disposed: false,
        attributes: { scale: {}, rotation: {} },
        _views: new Set(),
    }
}

function makeRenderer(resource, dsl = VALID_DSL) {
    const focusNode = { id: 'focus', position: [0, 0, 0] }
    const sceneTree = {
        root: { id: 'root' },
        getById(id) {
            return id === 'focus' ? focusNode : null
        },
    }
    const pipeline = { backend: {}, graph: {} }
    return {
        pipeline,
        sceneTree,
        currentDsl: dsl,
        getPointResource(id) {
            return id === resource.id ? resource : null
        },
        compile() {
            return Promise.resolve(pipeline)
        },
    }
}

test('Gaussian undo stays on the accepted edit if the point was removed or its slot reused', async () => {
    const resource = makeRenderableResource()
    resource.budget = new GpuMemoryBudget()
    const renderer = Object.create(CanvasRenderer.prototype)
    const graph = compileGraph(VALID_DSL)
    renderer.currentDsl = VALID_DSL
    renderer._sceneTree = SceneTree.fromIR(graph.sceneIR)
    renderer._pipeline = { backend: {}, graph, getPointResource: id => id === resource.id ? resource : null }
    const node = renderer.sceneTree.getById('focus')
    const identity = { objectId: 7, birthId: 9 }
    let live = { ...identity }
    let center
    resource.moveCenterByIdentity = async (key, position) => {
        assert.equal(resource.budget.liveCount, 1)
        if (key.objectId !== live?.objectId || key.birthId !== live.birthId) throw new Error('point is gone')
        center = position.slice()
    }
    const editor = renderer.createGaussianEditor(resource, identity, 'focus')
    const moved = [0.125, -0.0625, -2.25]
    const entry = await editor.moveCenter(moved)
    await editor.history.undo()
    assert.deepEqual(center, [0, 0, 0])
    await editor.history.redo()
    assert.deepEqual(center, moved)
    const scene = graph.sceneIR
    identity.birthId++
    for (live of [null, identity]) {
        center = [9, 8, 7]
        await assert.rejects(editor.history.undo(), /point is gone/)
        assert.deepEqual(center, [9, 8, 7])
        assert.deepEqual([...node.position], moved)
        assert.equal(graph.sceneIR, scene)
        assert.equal(graph.source, entry.after)
        assert.equal(renderer.currentDsl, entry.after)
        assert.equal(editor.history.cursor, 1)
        assert.equal(resource.budget.liveCount, 0)
    }
})

test('createGaussianView rejects null/malformed renderer, resource, and checkBinding upfront', () => {
    const resource = makeRenderableResource()
    const renderer = makeRenderer(resource)

    assert.throws(() => createGaussianView(null, resource), /requires a renderer object/)
    assert.throws(() => createGaussianView([], resource), /requires a renderer object/)
    assert.throws(() => createGaussianView(renderer, null), /requires a resource object/)
    assert.throws(() => createGaussianView(renderer, []), /requires a resource object/)
    assert.throws(() => createGaussianView(renderer, resource, 'not-a-fn'), /checkBinding must be a function/)
})

test('createGaussianEditor rejects malformed renderer, identity, nodeId, currentDsl, and applyNode input upfront', () => {
    const resource = makeRenderableResource()
    const renderer = makeRenderer(resource)
    const identity = { objectId: 1, birthId: 1 }

    assert.throws(() => createGaussianEditor(null, resource, identity, 'focus'), /requires a renderer object/)
    assert.throws(() => createGaussianEditor([], resource, identity, 'focus'), /requires a renderer object/)
    assert.throws(() => createGaussianEditor(renderer, resource, null, 'focus'), /requires an identity object/)
    assert.throws(() => createGaussianEditor(renderer, resource, undefined, 'focus'), /requires an identity object/)
    assert.throws(() => createGaussianEditor(renderer, resource, [], 'focus'), /requires an identity object/)
    assert.throws(() => createGaussianEditor(renderer, resource, identity, null), /non-empty string nodeId/)
    assert.throws(() => createGaussianEditor(renderer, resource, identity, ''), /non-empty string nodeId/)
    assert.throws(() => createGaussianEditor(renderer, resource, identity, 123), /non-empty string nodeId/)

    const badDslRenderer = makeRenderer(resource, null)
    assert.throws(() => createGaussianEditor(badDslRenderer, resource, identity, 'focus'), /string DSL program/)

    const editor = createGaussianEditor(renderer, resource, identity, 'focus')
    assert.throws(() => editor.applyNode(null), /edited scene node object/)
    assert.throws(() => editor.applyNode(undefined), /edited scene node object/)
    assert.throws(() => editor.applyNode([]), /edited scene node object/)
})
