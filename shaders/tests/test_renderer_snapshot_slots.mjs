import assert from 'node:assert/strict'
import test from 'node:test'
import { crossLayout, faceFileNames } from '../src/renderer/cubeExport.js'
import { createGaussianEditor } from '../src/renderer/gaussian-editor.js'
import { ViewContext } from '../src/renderer/view-context.js'

function withGuardedSlots(run) {
    const first = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    const second = Object.getOwnPropertyDescriptor(Array.prototype, '1')
    const trap = { configurable: true, set() { throw new Error('inherited slot') } }
    try {
        Object.defineProperty(Array.prototype, '0', trap)
        Object.defineProperty(Array.prototype, '1', trap)
        return run()
    } finally {
        if (first) Object.defineProperty(Array.prototype, '0', first)
        else delete Array.prototype[0]
        if (second) Object.defineProperty(Array.prototype, '1', second)
        else delete Array.prototype[1]
    }
}

test('cube faces keep their bytes when initial array slots have inherited setters', () => {
    const faces = Array.from({ length: 6 }, (_, i) => ({
        width: 1, height: 1, data: Uint8Array.of(i, i + 1, i + 2, 255)
    }))
    const expected = crossLayout(faces)
    assert.deepEqual(withGuardedSlots(() => crossLayout(faces)), expected)
})

test('a Gaussian move snapshots its position before handing it to history', () => {
    const resource = {
        id: 'points', kind: 'gaussians', disposed: false,
        attributes: { scale: {}, rotation: {} }, _views: new Set()
    }
    const renderer = {
        pipeline: {}, sceneTree: { root: {}, getById: () => ({}) },
        currentDsl: 'search synth\nscene(group(id: "focus", pos: [0, 0, 0])).write(o0)\nrender(o0)\n',
        getPointResource: () => resource
    }
    const editor = createGaussianEditor(renderer, resource, { objectId: 1, birthId: 1 }, 'focus')
    editor.history.commit = source => source
    const position = [1, 2, 3]
    const expected = editor.moveCenter(position)
    assert.notEqual(expected, renderer.currentDsl)
    assert.equal(withGuardedSlots(() => editor.moveCenter(position)), expected)
})

test('copyFrom snapshots plain camera vectors and copies typed matrices', () => {
    const view = new ViewContext().latch(512, 256)
    const target = new ViewContext()
    withGuardedSlots(() => target.copyFrom(view))
    assert.deepEqual(target.position, view.position)
    assert.deepEqual(target.viewMatrix, view.viewMatrix)
    assert.notEqual(target.position, view.position)
    assert.notEqual(target.viewMatrix, view.viewMatrix)
})

test('writing globals fills new arrays and reuses existing sparse arrays in place', () => {
    const view = new ViewContext().latch(320, 240)
    const position = new Array(3)
    const globals = { viewPosition: position }
    withGuardedSlots(() => view.writeGlobals(globals, 'webgl2'))
    assert.equal(globals.viewPosition, position)
    assert.deepEqual(position, view.position)
    const matrix = globals.viewMatrix
    assert.deepEqual(matrix, Array.from(view.viewMatrix))
    delete matrix[1]
    withGuardedSlots(() => view.writeGlobals(globals, 'webgpu'))
    assert.equal(globals.viewMatrix, matrix)
    assert.deepEqual(matrix, Array.from(view.viewMatrix))
})

test('precomputed camera bases follow face order without an inherited map', async () => {
    const map = Array.prototype.map
    let camera
    try {
        Array.prototype.map = function (fn) {
            if (fn.name === 'faceBasisMat3') throw new Error('inherited cube face map')
            return Reflect.apply(map, this, arguments)
        }
        camera = await import('../src/renderer/cubeCamera.js?guarded-bases')
    } finally {
        Array.prototype.map = map
    }
    assert.equal(camera.CUBE_FACE_BASES.length, camera.CUBE_FACES.length)
    for (let face = 0; face < camera.CUBE_FACES.length; face++) {
        assert.deepEqual(camera.CUBE_FACE_BASES[face], camera.faceBasisMat3(face))
    }
})

test('cube export returns fresh names without inherited map or slot writes', () => {
    const map = Array.prototype.map
    let names
    try {
        Array.prototype.map = () => { throw new Error('inherited file name map') }
        names = withGuardedSlots(faceFileNames)
    } finally {
        Array.prototype.map = map
    }
    assert.deepEqual(names, ['px.png', 'nx.png', 'py.png', 'ny.png', 'pz.png', 'nz.png'])
    names[0] = 'changed'
    assert.equal(faceFileNames()[0], 'px.png')
})
