import test from 'node:test'
import assert from 'node:assert/strict'
import {
    fnv1a32,
    joinKey,
    randColorFrom,
    randIntFrom,
} from '../src/lang/draws.js'
import {
    containsRandom,
    resolveRandom,
    sourceCallsRandom,
} from '../src/lang/randomize.js'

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

test('draws.js: survives Array.prototype and Uint8Array.prototype method/iterator pollution', () => {
    const expectedHash = fnv1a32('abc')
    const expectedInt = randIntFrom(7, 10, 2)
    const expectedColor = randColorFrom(42, { h: 0.25, s: 0.5, v: 0.75 })
    const expectedKey = joinKey('a', '', null, 'b', undefined, 'c')

    let gotHash
    let gotInt
    let gotColor
    let gotKey
    withPrototypePollutionSync(Uint8Array.prototype, {
        [Symbol.iterator]() { throw new Error('Uint8Array Symbol.iterator poisoned') },
    }, () => {
        withPrototypePollutionSync(Array.prototype, {
            filter() { throw new Error('Array.prototype.filter poisoned') },
            map() { throw new Error('Array.prototype.map poisoned') },
            join() { throw new Error('Array.prototype.join poisoned') },
            [Symbol.iterator]() { throw new Error('Array Symbol.iterator poisoned') },
        }, () => {
            gotHash = fnv1a32('abc')
            gotInt = randIntFrom(7, 10, 2)
            gotColor = randColorFrom(42, { h: 0.25, s: 0.5, v: 0.75 })
            gotKey = joinKey('a', '', null, 'b', undefined, 'c')
        })
    })
    assert.equal(gotHash, expectedHash)
    assert.equal(gotInt, expectedInt)
    assert.equal(gotColor, expectedColor)
    assert.equal(gotKey, expectedKey)
})

test('randomize.js: rejects Infinity-length Proxy arrays without probing index 0', () => {
    assert.equal(containsRandom(makeHostileArray(Infinity)), false)
    assert.equal(containsRandom({ type: 'ArrayLiteral', elements: makeHostileArray(Infinity) }), false)
    assert.equal(containsRandom({ type: 'Call', name: 'vec3', args: makeHostileArray(Infinity) }), false)

    const resolvedArr = resolveRandom({ type: 'ArrayLiteral', elements: makeHostileArray(Infinity) }, { seed: 1, key: 'k' })
    assert.deepEqual(resolvedArr.elements, [])

    const resolvedCall = resolveRandom({ type: 'Call', name: 'vec2', args: makeHostileArray(Infinity) }, { seed: 1, key: 'k' })
    assert.deepEqual(resolvedCall.args, [])

    const resolvedPath = resolveRandom({ type: 'Random', fn: 'rand', args: [] }, { seed: 1, key: 'k' }, makeHostileArray(Infinity))
    assert.equal(resolvedPath.type, 'Number')

    assert.throws(
        () => resolveRandom(
            { type: 'Random', fn: 'pick', args: makeHostileArray(Infinity) },
            { seed: 1, key: 'k' }
        ),
        (err) => !/unbounded loop/.test(err.message)
    )

    assert.throws(
        () => resolveRandom(
            {
                type: 'Random',
                fn: 'pick',
                args: [{ type: 'Random', fn: 'choices', args: [{ type: 'Ident', name: 'fx' }, { type: 'Ident', name: 'p' }] }],
            },
            { seed: 1, key: 'k', choicesFor: () => makeHostileArray(Infinity) }
        ),
        (err) => !/unbounded loop/.test(err.message)
    )
})

test('randomize.js: survives Array.prototype method/iterator/setter pollution across containsRandom, sourceCallsRandom, and resolveRandom', () => {
    let hasRand
    let callsRand
    let resolvedBin
    let resolvedVec
    let resolvedPick
    let resolvedObj
    withPrototypePollutionSync(Array.prototype, {
        some() { throw new Error('Array.prototype.some poisoned') },
        filter() { throw new Error('Array.prototype.filter poisoned') },
        map() { throw new Error('Array.prototype.map poisoned') },
        includes() { throw new Error('Array.prototype.includes poisoned') },
        join() { throw new Error('Array.prototype.join poisoned') },
        [Symbol.iterator]() { throw new Error('Array Symbol.iterator poisoned') },
    }, () => {
        callsRand = sourceCallsRandom('(x) => (rand(0, 1) + x)')
    })

    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('Array.prototype.push poisoned') },
        pop() { throw new Error('Array.prototype.pop poisoned') },
        some() { throw new Error('Array.prototype.some poisoned') },
        filter() { throw new Error('Array.prototype.filter poisoned') },
        map() { throw new Error('Array.prototype.map poisoned') },
        includes() { throw new Error('Array.prototype.includes poisoned') },
        join() { throw new Error('Array.prototype.join poisoned') },
        [Symbol.iterator]() { throw new Error('Array Symbol.iterator poisoned') },
        0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 'poison' } },
    }, () => {
        const randNode = { type: 'Random', fn: 'rand', args: [{ type: 'Number', value: 0 }, { type: 'Number', value: 10 }] }
        const binNode = { type: 'Binary', op: '+', left: randNode, right: { type: 'Number', value: 1 } }
        const objNode = { type: 'Object', properties: { a: randNode } }
        const vecNode = { type: 'Call', name: 'vec2', args: [randNode], kwargs: { y: randNode } }
        const pickNode = { type: 'Random', fn: 'pick', args: [{ type: 'Number', value: 3 }, { type: 'Number', value: 7 }] }
        hasRand = containsRandom(objNode) && containsRandom(vecNode)
        resolvedBin = resolveRandom(binNode, { seed: 42, key: 'k' })
        resolvedVec = resolveRandom(vecNode, { seed: 42, key: 'k' })
        resolvedPick = resolveRandom(pickNode, { seed: 42, key: 'k' })
        resolvedObj = resolveRandom(objNode, { seed: 42, key: 'k' })
    })
    assert.equal(hasRand, true)
    assert.equal(callsRand, true)
    assert.equal(resolvedBin.type, 'Number')
    assert.equal(resolvedVec.args[0].type, 'Number')
    assert.equal(resolvedVec.kwargs.y.type, 'Number')
    assert.ok(resolvedPick.value === 3 || resolvedPick.value === 7)
    assert.equal(resolvedObj.properties.a.type, 'Number')
})
