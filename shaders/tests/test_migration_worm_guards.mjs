import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
    drawKeyEffectName,
    drawKeyParamName,
    drawKeySplitParamName,
    isMergeOrRenameOrigin,
    isValidDrawOrigin,
    isValidSplitOrigin,
    revisionOf,
} from '../src/lang/migration-entries.js'
import { traceWorms } from '../src/cpu/wormTracer.js'

test('migration-entries.js caches array length and snapshots entries once per call', () => {
    // 1. entryList must cache initial array length so a getter pushing onto entries cannot extend iteration.
    const growing = [{ revision: 3, kind: 'renameEffect', from: 'synth.old', to: 'synth.new' }]
    const first = growing[0]
    let firstReads = 0
    Object.defineProperty(growing, 0, {
        enumerable: true,
        configurable: true,
        get() {
            firstReads++
            if (growing.length < 4) {
                growing.push({ revision: 99, kind: 'renameEffect', from: 'synth.extra', to: 'synth.old' })
            }
            return first
        },
    })
    assert.equal(revisionOf(growing), 3)
    assert.equal(firstReads, 1)

    // 2. Multi-step drawKeyEffectName / drawKeyParamName / drawKeySplitParamName / isValidDrawOrigin read each entry once.
    const rawEntries = [
        { revision: 12, kind: 'renameEffect', from: 'synth.a', to: 'synth.b' },
        { revision: 12, kind: 'renameEffect', from: 'synth.b', to: 'synth.c' },
        { revision: 12, kind: 'renameParam', op: 'synth.b', from: 'oldP', to: 'midP' },
        { revision: 12, kind: 'renameParam', op: 'synth.c', from: 'midP', to: 'newP' },
        { revision: 12, kind: 'splitParam', fromOp: 'synth.a', toOp: 'synth.d', fromParam: 'oldP', toParam: 'splitP' },
    ]
    const makeSingleReadEntries = () => {
        const reads = new Array(rawEntries.length).fill(0)
        const arr = new Array(rawEntries.length)
        for (let i = 0; i < rawEntries.length; i++) {
            const entry = rawEntries[i]
            Object.defineProperty(arr, i, {
                enumerable: true,
                configurable: true,
                get() {
                    reads[i]++
                    return reads[i] === 1 ? entry : null
                },
            })
        }
        return { arr, reads }
    }

    {
        const { arr, reads } = makeSingleReadEntries()
        assert.equal(drawKeyEffectName('synth.c', arr), 'synth.a')
        assert.deepEqual(reads, new Array(rawEntries.length).fill(1))
    }
    {
        const { arr, reads } = makeSingleReadEntries()
        assert.equal(drawKeyParamName('synth.c', 'newP', arr), 'oldP')
        assert.deepEqual(reads, new Array(rawEntries.length).fill(1))
    }
    {
        const { arr, reads } = makeSingleReadEntries()
        assert.equal(isValidDrawOrigin('synth.a', 'synth.d', arr), true)
        assert.deepEqual(reads, new Array(rawEntries.length).fill(1))
    }
    {
        const { arr, reads } = makeSingleReadEntries()
        assert.equal(isValidSplitOrigin('synth.a', 'synth.d', arr), true)
        assert.deepEqual(reads, new Array(rawEntries.length).fill(1))
    }
    {
        const { arr, reads } = makeSingleReadEntries()
        assert.equal(isMergeOrRenameOrigin('synth.a', 'synth.c', arr), true)
        assert.deepEqual(reads, new Array(rawEntries.length).fill(1))
    }
    {
        const { arr, reads } = makeSingleReadEntries()
        assert.equal(drawKeySplitParamName('synth.a', 'synth.d', 'splitP', arr), 'oldP')
        assert.deepEqual(reads, new Array(rawEntries.length).fill(1))
    }
})

test('wormTracer.js validates required ctx drawing methods before allocating or mutating ctx', async () => {
    const baseOpts = {
        width: 16,
        height: 16,
        seed: 1,
        density: 0.25,
        kink: 1,
        stride: 1,
        strideDeviation: 0,
        duration: 1,
        behavior: 'obedient',
        flowFreq: 2,
        lineWidth: 2,
    }
    const methods = ['beginPath', 'moveTo', 'lineTo', 'stroke']
    for (const missing of methods) {
        let colorCalls = 0
        const ctx = {
            canvas: {},
            lineCap: 'butt',
            lineJoin: 'miter',
            lineWidth: 9,
            beginPath() {},
            moveTo() {},
            lineTo() {},
            stroke() {},
        }
        delete ctx[missing]
        await assert.rejects(
            () => traceWorms(ctx, {
                ...baseOpts,
                colorFn: () => {
                    colorCalls++
                    return { r: 1, g: 2, b: 3, a: 1 }
                },
            }),
            (err) => err instanceof TypeError && /beginPath/.test(err.message)
        )
        assert.equal(colorCalls, 0, `colorFn must not run when ctx.${missing} is missing`)
        assert.equal(ctx.lineCap, 'butt', `ctx.lineCap must not mutate when ctx.${missing} is missing`)
        assert.equal(ctx.lineJoin, 'miter', `ctx.lineJoin must not mutate when ctx.${missing} is missing`)
        assert.equal(ctx.lineWidth, 9, `ctx.lineWidth must not mutate when ctx.${missing} is missing`)
    }

    // Prototype-inherited canvas methods (like real CanvasRenderingContext2D.prototype) must still work.
    let strokes = 0
    class MockContext2D {
        constructor() {
            this.canvas = {}
        }
        beginPath() {}
        moveTo() {}
        lineTo() {}
        stroke() {
            strokes++
        }
    }
    await traceWorms(new MockContext2D(), {
        ...baseOpts,
        colorFn: () => ({ r: 10, g: 20, b: 30, a: 1 }),
    })
    assert.ok(strokes > 0)

    // Required ctx drawing methods are read once upfront and bound to ctx.
    const methodReads = { beginPath: 0, moveTo: 0, lineTo: 0, stroke: 0 }
    let boundStrokes = 0
    const getterCtx = { canvas: {} }
    for (const name of methods) {
        Object.defineProperty(getterCtx, name, {
            enumerable: true,
            configurable: true,
            get() {
                methodReads[name]++
                if (methodReads[name] > 1) return undefined
                return function () {
                    assert.equal(this, getterCtx)
                    if (name === 'stroke') boundStrokes++
                }
            },
        })
    }
    await traceWorms(getterCtx, {
        ...baseOpts,
        colorFn: () => ({ r: 10, g: 20, b: 30, a: 1 }),
    })
    assert.deepEqual(methodReads, { beginPath: 1, moveTo: 1, lineTo: 1, stroke: 1 })
    assert.ok(boundStrokes > 0)

    // Callable ctx methods with a shadowed .call property must still draw via Reflect.apply.
    let shadowedStrokes = 0
    const shadowedCtx = {
        canvas: {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {
            assert.equal(this, shadowedCtx)
            shadowedStrokes++
        },
    }
    for (const name of methods) {
        Object.defineProperty(shadowedCtx[name], 'call', { value: null, configurable: true })
    }
    await traceWorms(shadowedCtx, {
        ...baseOpts,
        width: 2,
        height: 2,
        density: 1,
        duration: 1,
        colorFn: () => ({ r: 1, g: 2, b: 3, a: 1 }),
    })
    assert.equal(shadowedStrokes, 2)
})
