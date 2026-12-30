import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { formatValue, unparse, unparseCall, unparseChain } from '../src/lang/unparser.js'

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

test('unparser.js: rejects cross-realm ArrayBuffer views as compiled programs, options, overrides, plans, and AST nodes', () => {
    const foreignView = vm.runInNewContext(`
        const a = new Float32Array(2);
        a.plans = [];
        a.render = 'o0';
        a.searchNamespaces = ['synth'];
        a.name = 'noise';
        a.kwargs = { scale: 2 };
        a.args = [];
        a.type = 'Ident';
        a.customFormatter = () => 'HIJACKED';
        a;
    `)
    assert.equal(unparse(foreignView), '')
    assert.equal(formatValue(42, null, foreignView), '42')
    assert.equal(unparse({ plans: [foreignView], render: 'o0' }, foreignView, foreignView), '\nrender(o0)')
})

test('unparser.js: rejects Infinity / 0x100000000 / NaN / -1 hostile Proxy arrays without probing index 0', () => {
    for (const badLen of [Infinity, 0x100000000, Number.NaN, -1]) {
        assert.equal(unparse({ plans: makeHostileArray(badLen), render: 'o0' }), '\nrender(o0)')
        assert.equal(unparse({ plans: [{ chain: makeHostileArray(badLen) }], render: 'o0' }), '\nrender(o0)')
        assert.equal(unparseChain(makeHostileArray(badLen)), '')
        assert.equal(unparseCall({ name: 'noise', args: makeHostileArray(badLen), kwargs: {} }), 'noise()')
    }
})

test('unparser.js: survives Array.prototype method/iterator/setter pollution across formatValue, unparseCall, and unparse', () => {
    let fmtNum
    let fmtColor
    let fmtTypedColor
    let fmtOsc
    let fmtStr
    let callText
    let programText
    const typedRgb = new Float32Array([1, 0, 0.5])
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('Array.prototype.push poisoned') },
        map() { throw new Error('Array.prototype.map poisoned') },
        filter() { throw new Error('Array.prototype.filter poisoned') },
        slice() { throw new Error('Array.prototype.slice poisoned') },
        join() { throw new Error('Array.prototype.join poisoned') },
        every() { throw new Error('Array.prototype.every poisoned') },
        some() { throw new Error('Array.prototype.some poisoned') },
        find() { throw new Error('Array.prototype.find poisoned') },
        includes() { throw new Error('Array.prototype.includes poisoned') },
        indexOf() { throw new Error('Array.prototype.indexOf poisoned') },
        forEach() { throw new Error('Array.prototype.forEach poisoned') },
        sort() { throw new Error('Array.prototype.sort poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 999 } },
    }, () => {
        fmtNum = formatValue(1e-7)
        fmtColor = formatValue([1, 0, 0.5, 1], { type: 'color' })
        fmtTypedColor = formatValue(typedRgb, { type: 'color' })
        fmtOsc = formatValue({ type: 'Oscillator', oscType: 0, min: 0.1, max: 0.9 })
        fmtStr = formatValue('hello world', { type: 'string' })
        callText = unparseCall({ name: 'noise', kwargs: { scale: 2, seed: 3 }, args: [] })
        programText = unparse({
            searchNamespaces: ['synth'],
            plans: [{
                chain: [
                    { builtin: true, op: '_read', temp: 0, args: { tex: { name: 'o1' } } },
                    { builtin: true, op: '_write', temp: 1, args: { tex: { name: 'o0' } } },
                ],
                write: 'o0',
            }],
            render: 'o0',
        })
    })
    assert.equal(fmtNum, '0.0000001')
    assert.equal(fmtColor, '#ff0080ff')
    assert.equal(fmtTypedColor, '#ff0080')
    assert.equal(fmtOsc, 'osc(type: sine, min: 0.1, max: 0.9)')
    assert.equal(fmtStr, '"hello world"')
    assert.equal(callText, 'noise(scale: 2, seed: 3)')
    assert.ok(programText.includes('search synth'))
    assert.ok(programText.includes('read(o1)'))
    assert.ok(programText.includes('render(o0)'))
})
