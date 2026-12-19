import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { Clock } from '../src/scene/clock.js'
import { resolveTile, ViewContext } from '../src/renderer/view-context.js'
import { traceWorms } from '../src/cpu/wormTracer.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function withArrayPrototypePollution(index, value, fn) {
    Object.defineProperty(Array.prototype, index, {
        value,
        configurable: true,
        writable: true,
    })
    try {
        return fn()
    } finally {
        delete Array.prototype[index]
    }
}

test('scene/clock.js keeps Clock JSDoc attached directly above export class Clock', () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, 'shaders/src/scene/clock.js'), 'utf8')
    assert.match(
        source,
        /\* `frame`\. Loop position belongs to the canvas \(`_loopDuration`\), not here\.\n \*\/\nexport class Clock \{/
    )

    const clock = new Clock()
    clock.tick(1000)
    clock.tick(1500)
    assert.equal(clock.frame, 2)
    assert.equal(clock.delta, 0.5)
    assert.equal(clock.elapsed, 0.5)
})

test('view-context.js rejects sparse tile/copyFrom vectors, DataView/BigInt buffers, and array options', () => {
    withArrayPrototypePollution('1', 64, () => {
        const sparseOffset = [0]
        sparseOffset.length = 2
        assert.equal(resolveTile({ offset: sparseOffset, fullResolution: [128, 128] }, 64, 64), null)

        const sparseFull = [128]
        sparseFull.length = 2
        assert.equal(resolveTile({ offset: [0, 0], fullResolution: sparseFull }, 64, 64), null)
    })

    const target = new ViewContext().latch(16, 16)
    const source = new ViewContext().latch(16, 16)
    const badBigIntView = { ...source, viewMatrix: new BigInt64Array(16) }
    assert.throws(() => target.copyFrom(badBigIntView), /requires a ViewContext/)
    const badBigUintView = { ...source, viewMatrix: new BigUint64Array(16) }
    assert.throws(() => target.copyFrom(badBigUintView), /requires a ViewContext/)
    const badDataView = { ...source, viewMatrix: Object.assign(new DataView(new ArrayBuffer(64)), { length: 16 }) }
    assert.throws(() => target.copyFrom(badDataView), /requires a ViewContext/)
    assert.throws(() => target.copyFrom(Object.assign([], source)), /requires a ViewContext/)

    withArrayPrototypePollution('1', 0, () => {
        const sparsePos = [0, , 5]
        const badSparseView = { ...source, position: sparsePos }
        assert.throws(() => target.copyFrom(badSparseView), /requires a ViewContext/)
    })

    const arrayOpts = Object.assign([], { backend: 'invalid-backend' })
    const outClip = [0, 0, 0, 0]
    target.viewToClip(outClip, [0, 0, -2], arrayOpts)
    assert.ok(outClip.every(Number.isFinite), 'array options must fall back to default backend')

    const outWorld = [0, 0, 0]
    target.pixelToWorld(outWorld, 8, 8, 0.5, arrayOpts)
    assert.ok(outWorld.every(Number.isFinite), 'array options must fall back to default backend')
})

test('wormTracer.js rejects array ctx and requires own opts and colorFn return properties', async () => {
    const strokes = []
    const makeCtx = () => ({
        canvas: {},
        lineCap: '',
        lineJoin: '',
        lineWidth: 0,
        strokeStyle: '',
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() { strokes.push(this.strokeStyle) },
    })

    const baseOpts = {
        width: 8,
        height: 8,
        seed: 1,
        density: 0.1,
        kink: 1,
        stride: 1,
        strideDeviation: 0,
        duration: 2,
        behavior: 'obedient',
        flowFreq: 2,
        lineWidth: 1,
        colorFn: () => ({ r: 255, g: 0, b: 0, a: 1 }),
    }

    await assert.rejects(
        () => traceWorms(Object.assign([], makeCtx()), baseOpts),
        /ctx must be a non-null 2D canvas context object/
    )

    await assert.rejects(
        () => traceWorms(makeCtx(), Object.create(baseOpts)),
        /colorFn must be a function/
    )

    await assert.rejects(
        () => traceWorms(makeCtx(), Object.assign([], baseOpts)),
        /colorFn must be a function/
    )

    strokes.length = 0
    await traceWorms(makeCtx(), {
        ...baseOpts,
        colorFn: () => Object.create({ r: 200, g: 100, b: 50, a: 0.5 }),
    })
    assert.ok(strokes.length > 0)
    assert.ok(strokes.every((s) => s.startsWith('rgba(0, 0, 0,')), `expected default rgba(0, 0, 0, ...), got ${strokes[0]}`)
    assert.ok(strokes.includes('rgba(0, 0, 0, 1)'), `expected peak default alpha 1, got ${strokes.join('; ')}`)

    strokes.length = 0
    await traceWorms(makeCtx(), {
        ...baseOpts,
        colorFn: () => Object.assign([], { r: 200, g: 100, b: 50, a: 0.5 }),
    })
    assert.ok(strokes.length > 0)
    assert.ok(strokes.every((s) => s.startsWith('rgba(0, 0, 0,')), `expected default rgba(0, 0, 0, ...), got ${strokes[0]}`)
    assert.ok(strokes.includes('rgba(0, 0, 0, 1)'), `expected peak default alpha 1, got ${strokes.join('; ')}`)
})
