import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {
    decodesInDisplayP3,
    displayP3ToSrgb,
    exportDisplayP3,
    invert3,
    presentDisplayP3,
    rgba8UploadBytes,
} from '../src/runtime/display-p3-conversion.js'
import {
    compileGraph,
    swapGraph,
} from '../src/runtime/compiler.js'

function withPrototypePollutionSync(proto, descriptors, fn) {
    const keys = Reflect.ownKeys(descriptors)
    const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(proto, key)])
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        const desc = descriptors[key]
        const isPropDesc = desc && typeof desc === 'object' && !ArrayBuffer.isView(desc) &&
            (Object.hasOwn(desc, 'get') || Object.hasOwn(desc, 'set') || Object.hasOwn(desc, 'value'))
        Object.defineProperty(proto, key, isPropDesc
            ? { configurable: true, ...desc }
            : { value: desc, writable: true, enumerable: false, configurable: true })
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const entry = saved[i]
            const key = entry[0]
            const prev = entry[1]
            if (prev === undefined) {
                delete proto[key]
            } else {
                Object.defineProperty(proto, key, prev)
            }
        }
    }
}

function makeHostileArray(lengthValue) {
    return new Proxy([], {
        get(target, prop, receiver) {
            if (prop === 'length') return lengthValue
            if (prop === '0') throw new Error(`unbounded loop accessed index 0 on length=${String(lengthValue)}`)
            return Reflect.get(target, prop, receiver)
        },
        getOwnPropertyDescriptor(target, prop) {
            if (prop === '0') throw new Error(`unbounded loop probed index 0 on length=${String(lengthValue)}`)
            return Reflect.getOwnPropertyDescriptor(target, prop)
        },
        has(target, prop) {
            if (prop === '0') throw new Error(`unbounded loop checked index 0 on length=${String(lengthValue)}`)
            return Reflect.has(target, prop)
        },
    })
}

test('display-p3-conversion.js: rejects cross-realm ArrayBuffer views as options/context2d and ignores Object.prototype canvas/colorSpace', () => {
    const foreignView = vm.runInNewContext(`
        const a = new Float32Array(2);
        a.clampToSrgb = false;
        a.alphaMode = "opaque";
        a.canvas = null;
        a.getContextAttributes = () => ({ colorSpace: "srgb" });
        a;
    `)
    const defaultPresent = presentDisplayP3([1.5, 0, 0, 1])
    assert.deepEqual(presentDisplayP3([1.5, 0, 0, 1], foreignView), defaultPresent)

    const defaultExport = exportDisplayP3([0.5, 0, 0, 0.5])
    assert.deepEqual(exportDisplayP3([0.5, 0, 0, 0.5], foreignView), defaultExport)

    const canvas = {}
    foreignView.canvas = canvas
    assert.equal(decodesInDisplayP3(canvas, foreignView), true)

    withPrototypePollutionSync(Object.prototype, {
        canvas,
        getContextAttributes: () => ({ colorSpace: 'srgb' }),
        colorSpace: 'display-p3',
    }, () => {
        assert.equal(decodesInDisplayP3(canvas, {}), true)
        assert.equal(decodesInDisplayP3(canvas, { canvas, getContextAttributes: () => ({}) }), false)
    })
})

test('display-p3-conversion.js: survives Array.prototype method/iterator/setter pollution and detached TypedArray/unformattable dims', () => {
    const detached = new Float32Array([1, 1, 1, 1])
    detached.buffer.transfer()
    assert.throws(() => presentDisplayP3(detached), TypeError)

    const unformattable = Object.create(null)
    Object.defineProperty(unformattable, Symbol.toStringTag, {
        get() { throw new Error('toxic toStringTag') },
    })
    assert.throws(() => rgba8UploadBytes(new Uint8Array(16), unformattable, 2, false), RangeError)

    let inv
    let pres
    let exp
    let back
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('Array.prototype.push poisoned') },
        map() { throw new Error('Array.prototype.map poisoned') },
        every() { throw new Error('Array.prototype.every poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 999 } },
    }, () => {
        inv = invert3([[1, 0, 0], [0, 2, 0], [0, 0, 4]])
        pres = presentDisplayP3([0.5, 0.25, 0.1, 1])
        exp = exportDisplayP3([0.5, 0.25, 0.1, 0.5], { alphaMode: 'straight' })
        back = displayP3ToSrgb([0.5, 0.25, 0.1])
    })
    assert.equal(inv[1][1], 0.5)
    assert.equal(pres.length, 4)
    assert.equal(exp.length, 4)
    assert.equal(back.length, 3)
})

test('compiler.js: guards over-32-bit Proxy lengths in formatError, Object.prototype pollution in swapGraph/formatError, and Array.prototype pollution', () => {
    const logged = []
    const origError = console.error
    console.error = (...args) => {
        let line = ''
        for (let i = 0; i < args.length; i++) {
            if (i > 0) line += ' '
            line += String(args[i])
        }
        Object.defineProperty(logged, logged.length, {
            value: line,
            writable: true,
            enumerable: true,
            configurable: true,
        })
    }
    try {
        let swapRes
        withPrototypePollutionSync(Object.prototype, {
            runPendingLifecycleInits() { throw new Error('Object.prototype.runPendingLifecycleInits poisoned') },
            code: 'ERR_SHADER_COMPILE',
            detail: 'Object.prototype.detail poisoned',
        }, () => {
            const stubPipeline = {
                graph: null,
                createSurfaces() {},
                collectDefaultUniforms() { return {} },
                recreateTextures() {},
                initAsyncEffects() {},
            }
            swapRes = swapGraph(stubPipeline, {})
        })
        assert.equal(swapRes, true)

        let swapUnderArrayPollute
        withPrototypePollutionSync(Array.prototype, {
            push() { throw new Error('Array.prototype.push poisoned') },
            join() { throw new Error('Array.prototype.join poisoned') },
            [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
            0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 'poison' } },
        }, () => {
            const errPipeline = {
                runPendingLifecycleInits() {
                    throw { code: 'ERR_EXPANSION_FAILED', errors: [{ message: 'bad pass' }] }
                },
            }
            swapUnderArrayPollute = swapGraph(errPipeline, {})
        })
        assert.equal(swapUnderArrayPollute, false)

        const hugeDiags = makeHostileArray(0x100000000)
        const pipeline = {
            runPendingLifecycleInits() {
                throw { code: 'ERR_COMPILATION_FAILED', diagnostics: hugeDiags }
            },
        }
        assert.equal(swapGraph(pipeline, {}), false)
        assert.ok(logged.length >= 1)
        assert.doesNotMatch(logged[logged.length - 1], /unbounded loop/)
    } finally {
        console.error = origError
    }

    assert.throws(() => compileGraph(123), TypeError)
})
