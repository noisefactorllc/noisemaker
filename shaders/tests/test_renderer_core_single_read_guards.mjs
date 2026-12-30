import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

import {
    CanvasRenderer,
    getPrimarySurfaceParam,
    hasExplicitTexParam,
    is3dGenerator,
    is3dProcessor,
    isStarterEffect,
    needsInputTex3d,
} from '../src/renderer/canvas.js'
import { directionToFaceUV } from '../src/renderer/cubeCamera.js'
import { classifySoftwareRendering, resolveSoftwareRendering } from '../src/renderer/software-rendering.js'
import { createGaussianEditor, gaussianEdit } from '../src/renderer/gaussian-editor.js'
import { ViewContext, resolveTile } from '../src/renderer/view-context.js'

test('copyFrom rejects invalid array lengths without replacing the last frame', () => {
    const source = new ViewContext().latch(16, 16)
    const target = new ViewContext().latch(8, 8)
    source.position = new Proxy([0, 0, 5], { get(items, key) {
        return key === 'length' ? Infinity : items[key]
    } })
    assert.throws(() => target.copyFrom(source), TypeError)
    assert.equal(target.width, 8)
})

test('view options and tile records ignore foreign buffer views', () => {
    const view = vm.runInNewContext('new DataView(new ArrayBuffer(1))')
    for (const key of ['offset', 'renderScale', 'backend', 'projection']) {
        Object.defineProperty(view, key, { get() { assert.fail('read view ' + key) } })
    }
    assert.equal(resolveTile(view, 32, 32), null)
    const context = new ViewContext().latch(32, 32, view)
    assert.equal(context.renderScale, 1)
    const point = new Float32Array([0, 0, -1])
    assert.deepEqual(context.viewToClip([], point, view), context.viewToClip([], point))
    assert.deepEqual(context.pixelToWorld([], 8, 8, 0.5, view), context.pixelToWorld([], 8, 8, 0.5))
    assert.throws(() => new ViewContext(view), TypeError)
    assert.throws(() => context.writeGlobals(view, 'webgl2'), TypeError)
})

test('software detection ignores probe and report fields on buffer views', () => {
    const report = vm.runInNewContext('new Uint8Array(1)')
    Object.assign(report, { software: true, webgl2: true, renderer: 'SwiftShader' })
    assert.deepEqual(resolveSoftwareRendering('auto', () => report), { mode: 'auto', active: false, report: null })
    assert.deepEqual(classifySoftwareRendering(report), classifySoftwareRendering())
})

test('Gaussian edits reject view identities and view nodes before moving any point', async () => {
    const view = vm.runInNewContext('new DataView(new ArrayBuffer(1))')
    let nodes = [view]
    const identity = { objectId: 1, birthId: 1 }
    const node = { id: 'g1', position: [0, 0, 0] }
    const resource = {
        id: 'res1', kind: 'gaussians', attributes: { scale: {}, rotation: {} },
        budget: { reserve() {}, release() {} },
        moveCenterByIdentity() { assert.fail('invalid node moved a point') },
    }
    const renderer = {
        currentDsl: 'search synth\nscene(group(id: "g1", pos: [0, 0, 0])).write(o0)\nrender(o0)',
        sceneTree: { root: {}, getById: () => node },
        pipeline: { backend: {}, graph: {} },
        getPointResource: () => resource,
        compile(source, options) {
            return options[gaussianEdit]({ source, sceneIR: { nodes } })
        },
    }
    Object.assign(view, identity)
    assert.throws(() => createGaussianEditor(renderer, resource, view, 'g1'), /identity object/)
    const editor = createGaussianEditor(renderer, resource, identity, 'g1')
    Object.assign(view, { type: 'group', id: 'g1', transform: { position: [1, 2, 3] } })
    await assert.rejects(editor.moveCenter([1, 2, 3]), /compiled target group transform/)
    nodes = new Proxy([], { get() { return -1 } })
    await assert.rejects(editor.moveCenter([1, 2, 3]), /valid scene node list/)
    assert.deepEqual(node.position, [0, 0, 0])
})

test('cube directions reject a slot deleted by an earlier getter without reading the prototype', () => {
    const dir = [1, 0, 0]
    const proto = Object.create(Array.prototype)
    Object.defineProperty(proto, 2, { get() { assert.fail('inherited direction') } })
    Object.setPrototypeOf(dir, proto)
    Object.defineProperty(dir, 0, {
        get() {
            delete dir[2]
            return 1
        },
    })
    assert.throws(() => directionToFaceUV(dir), RangeError)
})

test('needsInputTex3d ignores passes appended by an input getter', () => {
    const passes = [{
        get inputs() {
            passes.push({ inputs: { vol: 'inputTex3d' } })
            return {}
        },
    }]
    assert.equal(needsInputTex3d({ instance: { passes } }), false)
})

function gainHarness() {
    const renderer = Object.create(CanvasRenderer.prototype)
    const pass = { uniforms: {} }
    renderer._pipeline = { graph: { passes: [pass] } }
    renderer._uniformBindings = new Map([['gain', [{ passIndex: 0, uniformName: 'gain' }]]])
    renderer._isEffectPass = () => true
    const effect = { instance: { globals: { gain: { type: 'float' } } } }
    return { renderer, pass, effect }
}

test('applyParameterValues checks a wrapped automation node only once', () => {
    const { renderer, pass, effect } = gainHarness()
    renderer.convertParameterForUniform = () => assert.fail('automated value converted')
    let reads = 0
    const gain = { get _ast() { return ++reads === 1 ? { type: 'Oscillator' } : null } }
    renderer.applyParameterValues(effect, { gain })
    assert.equal(reads, 1)
    assert.equal(Object.hasOwn(pass.uniforms, 'gain'), false)
})

test('applyParameterValues ignores automation appended while inspecting a vector', () => {
    const { renderer, pass, effect } = gainHarness()
    renderer.convertParameterForUniform = () => 3
    const gain = [1]
    Object.defineProperty(gain, 0, {
        get() {
            gain.push({ type: 'Oscillator' })
            return 1
        },
    })
    renderer.applyParameterValues(effect, { gain })
    assert.equal(pass.uniforms.gain, 3)
})

test('cubeCamera.directionToFaceUV rejects cross-realm DataView, cross-realm BigInt arrays, and detached Float32Array', () => {
    const crossDataView = vm.runInNewContext('Object.assign(new DataView(new ArrayBuffer(16)), { length: 3, 0: 1, 1: 0, 2: 0 })')
    assert.throws(() => directionToFaceUV(crossDataView), RangeError)

    const crossBigInt = vm.runInNewContext('new BigInt64Array([1n, 0n, 0n])')
    assert.throws(() => directionToFaceUV(crossBigInt), RangeError)

    const ab = new ArrayBuffer(12)
    const detached = new Float32Array(ab)
    detached.set([1, 0, 0])
    structuredClone(ab, { transfer: [ab] })
    assert.throws(() => directionToFaceUV(detached), RangeError)

    const crossFloat32 = vm.runInNewContext('new Float32Array([1, 0, 0])')
    const uv = directionToFaceUV(crossFloat32)
    assert.equal(uv.face, 0)
    assert.equal(uv.u, 0)
    assert.equal(uv.v, 0)
})

function shadowViewProperties(view) {
    for (const name of ['buffer', 'length']) {
        Object.defineProperty(view, name, { get() { throw new Error('read own ' + name) } })
    }
    return view
}

test('cube directions use the intrinsic view length even with shadowed properties', () => {
    const dir = shadowViewProperties(vm.runInNewContext('new Float32Array([1, 0, 0])'))
    assert.deepEqual(directionToFaceUV(dir), directionToFaceUV([1, 0, 0]))
    const buffer = new ArrayBuffer(12, { maxByteLength: 24 })
    const short = shadowViewProperties(new Float32Array(buffer, 0, 3))
    buffer.resize(0)
    assert.throws(() => directionToFaceUV(short), RangeError)
})

test('ViewContext copies valid views with shadowed properties and rejects detached ones atomically', () => {
    const src = new ViewContext().latch(320, 240)
    const dst = new ViewContext()
    const values = new Float32Array([1, 2, 3])
    const buffer = values.buffer
    src.position = shadowViewProperties(values)
    dst.copyFrom(src)
    assert.deepEqual(Array.from(dst.position), [1, 2, 3])
    structuredClone(buffer, { transfer: [buffer] })
    assert.throws(() => dst.copyFrom(src), TypeError)
    assert.deepEqual(Array.from(dst.position), [1, 2, 3])
})

test('ViewContext.copyFrom snapshots vectors once, writeGlobals reads target slots once, and resolveTile avoids Symbol.iterator', () => {
    const src = new ViewContext()
    src.latch(320, 240)
    const dst = new ViewContext()

    let posReads = 0
    const mutatingPos = [0, 0, 5]
    Object.defineProperty(mutatingPos, 0, {
        enumerable: true,
        configurable: true,
        get() {
            posReads += 1
            return posReads === 1 ? 1.5 : Number.NaN
        },
    })
    const fakeView = {
        camera: src.camera,
        width: src.width,
        height: src.height,
        aspect: src.aspect,
        tileRegion: src.tileRegion,
        tile: src.tile,
        renderScale: src.renderScale,
        position: mutatingPos,
        target: src.target,
        up: src.up,
        fov: src.fov,
        orthoHeight: src.orthoHeight,
        near: src.near,
        far: src.far,
        tanHalfFov: src.tanHalfFov,
        viewMatrix: src.viewMatrix,
        _sets: src._sets,
    }
    dst.copyFrom(fakeView)
    assert.equal(posReads, 1)
    assert.equal(dst.position[0], 1.5)

    // writeGlobals reads existing target arrays once
    let vmReads = 0
    const backingVm = new Array(16).fill(0)
    const globals = {}
    Object.defineProperty(globals, 'viewMatrix', {
        enumerable: true,
        configurable: true,
        get() {
            vmReads += 1
            return vmReads === 1 ? backingVm : null
        },
        set() {},
    })
    dst.writeGlobals(globals, 'webgl2')
    assert.equal(vmReads, 1)
    assert.equal(backingVm[15], 1)

    // resolveTile reads indexed elements without calling custom Symbol.iterator
    let iteratorCalled = false
    const offset = [10, 20]
    offset[Symbol.iterator] = () => {
        iteratorCalled = true
        return [][Symbol.iterator]()
    }
    const tile = resolveTile({ offset, fullResolution: [100, 100] }, 50, 50)
    assert.equal(iteratorCalled, false)
    assert.deepEqual(tile, { x: 10, y: 20, width: 50, height: 50, fullWidth: 100, fullHeight: 100 })
})

test('gaussian-editor moveCenter snapshots position once before formatting DSL', async () => {
    const dsl = 'search synth, render\nscene(group(id: "g1", pos: [0, 0, 0])).write(o0)\nrender(o0)'
    let compiledDsl = null
    const node = { id: 'g1', position: [0, 0, 0] }
    const sceneTree = { root: { id: 'root' }, getById: (id) => (id === 'g1' ? node : null) }
    const resource = {
        id: 'res1',
        kind: 'gaussians',
        attributes: { scale: { name: 'scale' }, rotation: { name: 'rotation' } },
        disposed: false,
        budget: { reserve() {}, release() {} },
        async moveCenterByIdentity() {},
    }
    const renderer = {
        currentDsl: dsl,
        sceneTree,
        pipeline: { backend: {}, graph: {} },
        getPointResource: (id) => (id === 'res1' ? resource : null),
        async compile(nextDsl) {
            compiledDsl = nextDsl
            return this.pipeline
        },
    }
    const editor = createGaussianEditor(renderer, resource, { objectId: 1, birthId: 1 }, 'g1')

    let xReads = 0
    const pos = [0, 2, 3]
    Object.defineProperty(pos, 0, {
        enumerable: true,
        configurable: true,
        get() {
            xReads += 1
            return xReads === 1 ? 1.25 : Number.NaN
        },
    })
    await editor.moveCenter(pos)
    assert.equal(xReads, 1)
    assert.match(compiledDsl, /\[1\.25,\s*2,\s*3\]/)
})

test('canvas effect helpers ignore inherited instance properties and read effect fields once', () => {
    const inherited3d = Object.create({
        instance: {
            outputTex3d: true,
            func: 'noise3d',
            starter: false,
            passes: [{ inputs: { a: 'inputTex3d' } }],
        },
    })
    assert.equal(needsInputTex3d(inherited3d), false)
    assert.equal(is3dGenerator(inherited3d), false)
    assert.equal(is3dProcessor(inherited3d), false)
    assert.equal(isStarterEffect(inherited3d), false)

    let texReads = 0
    let instanceReads = 0
    const globals = {
        get tex() {
            texReads += 1
            return { type: 'float' }
        },
        mask: { type: 'surface', default: 'o0' },
    }
    const effect = {
        get instance() {
            instanceReads += 1
            return { globals }
        },
    }
    assert.equal(hasExplicitTexParam(effect), true)
    assert.equal(instanceReads, 1)
    assert.equal(texReads, 1)

    let primaryTexReads = 0
    const globals2 = {
        get tex() {
            primaryTexReads += 1
            return { type: 'float' }
        },
        src: { type: 'surface', default: 'inputTex' },
    }
    assert.equal(getPrimarySurfaceParam({ globals: globals2 }), 'src')
    assert.equal(primaryTexReads, 1)
})
