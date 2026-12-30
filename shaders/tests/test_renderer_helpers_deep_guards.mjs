import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {
    createPointView,
    unchargedBytes,
} from '../src/renderer/point-view.js'
import {
    classifySoftwareRendering,
    resolveSoftwareRendering,
} from '../src/renderer/software-rendering.js'
import {
    EditHistory,
} from '../src/renderer/edit-history.js'

function withPrototypePollutionSync(proto, descriptors, fn) {
    const keys = Reflect.ownKeys(descriptors)
    const saved = []
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        saved[i] = [key, Object.getOwnPropertyDescriptor(proto, key)]
    }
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

async function withPrototypePollutionAsync(proto, descriptors, fn) {
    const keys = Reflect.ownKeys(descriptors)
    const saved = []
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        saved[i] = [key, Object.getOwnPropertyDescriptor(proto, key)]
    }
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
        return await fn()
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

test('point-view.js: bounds hostile Proxy arrays in createPointView/unchargedBytes and survives Array.prototype pollution', () => {
    const resource = {
        id: 'r0',
        ownerStep: 0,
        disposed: false,
        consumers: makeHostileArray(Infinity),
    }
    const pipeline = {
        getPointResource: () => resource,
        graph: { passes: [], textures: new Map(), stepStateKeys: {} },
        backend: { textures: new Map() },
    }
    assert.throws(() => createPointView(pipeline, resource), RangeError)
    assert.equal(unchargedBytes(pipeline, { entries: () => makeHostileArray(Infinity) }), 0)

    const validResource = {
        id: 'r1',
        ownerStep: 0,
        disposed: false,
        consumers: [{ op: 'render.pointsBillboardRender', step: 1 }],
        budget: {
            assertCanAdmit() {},
            transaction(_r, h) { return h.commit(h.allocate()) },
            updateHandle() {},
            releaseOwner() {},
        },
        _views: new Set(),
    }
    const validPipeline = {
        getPointResource: () => validResource,
        graph: {
            passes: [],
            textures: new Map(),
            stepStateKeys: {
                1: { shared: { p: { group: 'particles', ownerStep: 0, role: 'reader', resourceRole: 'read' } } },
            },
        },
        backend: { textures: new Map() },
    }
    let view
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('push poisoned') },
        filter() { throw new Error('filter poisoned') },
        some() { throw new Error('some poisoned') },
        reduce() { throw new Error('reduce poisoned') },
        every() { throw new Error('every poisoned') },
        map() { throw new Error('map poisoned') },
        at() { throw new Error('at poisoned') },
        0: { set() { throw new Error('0 setter poisoned') }, get() { return 999 } },
    }, () => {
        view = createPointView(validPipeline, validResource)
    })
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('push poisoned') },
        reduce() { throw new Error('reduce poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('0 setter poisoned') }, get() { return 999 } },
    }, () => {
        assert.equal(unchargedBytes(validPipeline, { entries: () => [] }), 0)
    })
    view.dispose()
})

test('software-rendering.js: bounds hostile Proxy arrays in resolveSoftwareRendering and survives Array.prototype pollution', () => {
    const origWarn = console.warn
    const warnings = []
    console.warn = (...args) => {
        Object.defineProperty(warnings, warnings.length, {
            value: String(args[0]),
            writable: true,
            enumerable: true,
            configurable: true,
        })
    }
    try {
        for (const badLen of [Infinity, 0x100000000, Number.NaN, -1]) {
            let probed = false
            const hostile = new Proxy([], {
                get(target, prop, receiver) {
                    if (prop === 'length') return badLen
                    if (prop === '0') { probed = true; throw new Error('probed') }
                    return Reflect.get(target, prop, receiver)
                },
                getOwnPropertyDescriptor(target, prop) {
                    if (prop === '0') { probed = true; throw new Error('probed') }
                    return Reflect.getOwnPropertyDescriptor(target, prop)
                },
            })
            const res = resolveSoftwareRendering(hostile)
            assert.equal(res.mode, 'off')
            assert.equal(probed, false)
        }
        let report
        withPrototypePollutionSync(Array.prototype, {
            push() { throw new Error('push poisoned') },
            find() { throw new Error('find poisoned') },
            [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
            0: { set() { throw new Error('0 setter poisoned') }, get() { return 999 } },
        }, () => {
            report = classifySoftwareRendering({ webgl2: true, caveatPassed: false, renderer: 'Google SwiftShader' })
            resolveSoftwareRendering(['bad'])
        })
        assert.equal(report.software, true)
        assert.equal(report.reasons.length, 1)
    } finally {
        console.warn = origWarn
    }
})

test('edit-history.js: rejects cross-realm ArrayBuffer views, bounds hostile replay Proxy arrays, and survives Array.prototype pollution', async () => {
    const foreignRenderer = vm.runInNewContext(`
        const v = new Float32Array(2);
        v.currentDsl = 'a';
        v.compile = () => ({});
        v;
    `)
    assert.throws(() => new EditHistory(foreignRenderer), TypeError)

    const renderer = {
        currentDsl: 'search synth\nrender(o0)',
        async compile(dsl) {
            this.currentDsl = dsl
            return {}
        },
    }
    const hist = new EditHistory(renderer)
    for (const badLen of [Infinity, 0x100000000, Number.NaN, -1]) {
        await assert.rejects(() => hist.replay(makeHostileArray(badLen)), RangeError)
    }
    const foreignEntry = vm.runInNewContext(`
        const v = new Uint8Array(4);
        v.revision = 1;
        v.route = 'dsl';
        v.before = 'search synth\\nrender(o0)';
        v.after = 'search synth\\nsolid().write(o0)\\nrender(o0)';
        v;
    `)
    await assert.rejects(() => hist.replay([foreignEntry]), /Invalid edit history chain/)

    let entriesLen = -1
    let cursorAfterUndo = -1
    let replayCursor = -1
    let replayLen = -1
    const h = withPrototypePollutionSync(Array.prototype, {
        every() { throw new Error('every poisoned') },
        0: { set() { throw new Error('0 setter poisoned') } },
    }, () => new EditHistory(renderer, { maxEntries: 2, maxBytes: 4096 }))
    await withPrototypePollutionAsync(Array.prototype, {
        push() { throw new Error('push poisoned') },
        every() { throw new Error('every poisoned') },
        map() { throw new Error('map poisoned') },
        splice() { throw new Error('splice poisoned') },
        shift() { throw new Error('shift poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
    }, async () => {
        await h.commit('search synth\nnoise().write(o0)\nrender(o0)', 'dsl')
        await h.commit('search synth\nsolid().write(o0)\nrender(o0)', 'dsl')
        await h.commit('search synth\ncells().write(o0)\nrender(o0)', 'dsl')
        entriesLen = h.entries.length
        await h.undo()
        cursorAfterUndo = h.cursor
        const freshRenderer = {
            currentDsl: 'a',
            async compile(dsl) {
                this.currentDsl = dsl
                return {}
            },
        }
        const replayed = new EditHistory(freshRenderer)
        replayCursor = await replayed.replay([
            { revision: 1, route: 'dsl', before: 'a', after: 'b' },
            { revision: 2, route: 'dsl', before: 'b', after: 'c' },
        ])
        replayLen = replayed.entries.length
    })
    const ownEntries = withPrototypePollutionSync(Array.prototype, {
        map() { throw new Error('map poisoned') },
        0: { set() { throw new Error('0 setter poisoned') } },
    }, () => h.entries)
    assert.equal(ownEntries.length, 2)
    assert.equal(entriesLen, 2)
    assert.equal(cursorAfterUndo, 1)
    assert.equal(replayCursor, 2)
    assert.equal(replayLen, 2)
})
