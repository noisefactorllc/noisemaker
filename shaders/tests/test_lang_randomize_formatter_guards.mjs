import assert from 'node:assert/strict'
import test from 'node:test'

import { containsRandom, resolveRandom } from '../src/lang/randomize.js'
import { formatDslError, isDslSyntaxError } from '../src/lang/error-formatter.js'

test('containsRandom reads Call.type once and skips kwargs/args on non-vector calls', () => {
    let vecTypeReads = 0
    const vecCall = {
        get type() {
            vecTypeReads += 1
            return vecTypeReads === 1 ? 'Call' : 'Other'
        },
        name: 'vec2',
        args: [{ type: 'Random', fn: 'rand', args: [] }],
    }
    assert.equal(containsRandom(vecCall), true)
    assert.equal(vecTypeReads, 1)

    let nonVecKwargsReads = 0
    let nonVecArgsReads = 0
    const nonVecCall = {
        type: 'Call',
        name: 'noise',
        get args() {
            nonVecArgsReads += 1
            return [{ type: 'Random', fn: 'rand', args: [] }]
        },
        get kwargs() {
            nonVecKwargsReads += 1
            return { x: { type: 'Random', fn: 'rand', args: [] } }
        },
    }
    assert.equal(containsRandom(nonVecCall), false)
    assert.equal(nonVecArgsReads, 0)
    assert.equal(nonVecKwargsReads, 0)
})

test('resolveRandom snapshots choices entries, Random fn/kwargs/seed, and pick child type/fn once', () => {
    let choice0Reads = 0
    const choiceList = ['sine']
    Object.defineProperty(choiceList, 0, {
        enumerable: true,
        configurable: true,
        get() {
            choice0Reads += 1
            return choice0Reads === 1 ? 'sine' : 'mutated'
        },
    })
    const pickChoices = {
        type: 'Random',
        fn: 'pick',
        args: [{ type: 'Random', fn: 'choices', args: [{ type: 'Ident', name: 'osc' }, { type: 'Ident', name: 'kind' }] }],
    }
    const chosen = resolveRandom(pickChoices, { seed: 7, key: 'k', choicesFor: () => choiceList })
    assert.equal(chosen.type, 'Ident')
    assert.equal(chosen.name, 'sine')
    assert.equal(choice0Reads, 1)

    let fnReads = 0
    let kwargsReads = 0
    let seedReads = 0
    const kwargs = {
        min: { type: 'Number', value: 1 },
        max: { type: 'Number', value: 2 },
        get seed() {
            seedReads += 1
            return seedReads === 1 ? { type: 'Number', value: 42 } : { type: 'Number', value: -1 }
        },
    }
    const randNode = {
        type: 'Random',
        get fn() {
            fnReads += 1
            return fnReads === 1 ? 'rand' : 'unknown'
        },
        args: [],
        get kwargs() {
            kwargsReads += 1
            return kwargsReads === 1 ? kwargs : { bad: 1 }
        },
    }
    const resolvedRand = resolveRandom(randNode, { seed: 1, key: 'k' })
    assert.equal(resolvedRand.type, 'Number')
    assert.equal(fnReads, 1)
    assert.equal(kwargsReads, 1)
    assert.equal(seedReads, 1)

    // Non-enumerable own seed on kwargs must still be honored and read once.
    let nonEnumSeedReads = 0
    const nonEnumKwargs = {}
    Object.defineProperty(nonEnumKwargs, 'seed', {
        enumerable: false,
        configurable: true,
        get() {
            nonEnumSeedReads += 1
            return nonEnumSeedReads === 1 ? { type: 'Number', value: 99 } : null
        },
    })
    const expectedSeeded = resolveRandom(
        { type: 'Random', fn: 'rand', args: [], kwargs: { seed: { type: 'Number', value: 99 } } },
        { seed: 1, key: 'a' }
    )
    const actualSeeded = resolveRandom(
        { type: 'Random', fn: 'rand', args: [], kwargs: nonEnumKwargs },
        { seed: 555, key: 'different' }
    )
    assert.equal(actualSeeded.value, expectedSeeded.value)
    assert.equal(nonEnumSeedReads, 1)

    let innerTypeReads = 0
    let innerFnReads = 0
    const innerRand = {
        get type() {
            innerTypeReads += 1
            return innerTypeReads === 1 ? 'Random' : 'Other'
        },
        get fn() {
            innerFnReads += 1
            return innerFnReads === 1 ? 'rand' : 'choices'
        },
        args: [],
    }
    const pickNode = {
        type: 'Random',
        fn: 'pick',
        args: [innerRand],
    }
    const picked = resolveRandom(pickNode, { seed: 11, key: 'p' })
    assert.equal(picked.type, 'Number')
    assert.equal(innerTypeReads, 1)
    assert.equal(innerFnReads, 1)
})

test('resolveRandom clones ArrayLiteral, Object, vector Call, and automation nodes without re-reading fields', () => {
    let arrTypeReads = 0
    let arrElemsReads = 0
    let arrPosReads = 0
    const arrNode = {
        get type() {
            arrTypeReads += 1
            return arrTypeReads === 1 ? 'ArrayLiteral' : 'Other'
        },
        get elements() {
            arrElemsReads += 1
            return arrElemsReads === 1 ? [{ type: 'Random', fn: 'rand', args: [] }] : null
        },
        get position() {
            arrPosReads += 1
            return arrPosReads === 1 ? { line: 1, col: 1 } : null
        },
    }
    const resolvedArr = resolveRandom(arrNode, { seed: 3, key: 'arr' })
    assert.equal(resolvedArr.type, 'ArrayLiteral')
    assert.equal(resolvedArr.elements[0].type, 'Number')
    assert.deepEqual(resolvedArr.position, { line: 1, col: 1 })
    assert.equal(Object.prototype.propertyIsEnumerable.call(resolvedArr, 'position'), false)
    assert.equal(arrTypeReads, 1)
    assert.equal(arrElemsReads, 1)
    assert.equal(arrPosReads, 1)

    let objTypeReads = 0
    let objPropsReads = 0
    const objNode = {
        get type() {
            objTypeReads += 1
            return objTypeReads === 1 ? 'Object' : 'Other'
        },
        get properties() {
            objPropsReads += 1
            return objPropsReads === 1 ? { a: { type: 'Random', fn: 'rand', args: [] } } : null
        },
    }
    const resolvedObj = resolveRandom(objNode, { seed: 4, key: 'obj' })
    assert.equal(resolvedObj.type, 'Object')
    assert.equal(resolvedObj.properties.a.type, 'Number')
    assert.equal(objTypeReads, 1)
    assert.equal(objPropsReads, 1)

    let callTypeReads = 0
    let callNameReads = 0
    let callArgsReads = 0
    let callKwargsReads = 0
    const callNode = {
        get type() {
            callTypeReads += 1
            return callTypeReads === 1 ? 'Call' : 'Other'
        },
        get name() {
            callNameReads += 1
            return callNameReads === 1 ? 'vec2' : 'noise'
        },
        get args() {
            callArgsReads += 1
            return callArgsReads === 1 ? [{ type: 'Random', fn: 'rand', args: [] }] : null
        },
        get kwargs() {
            callKwargsReads += 1
            return callKwargsReads === 1 ? { y: { type: 'Random', fn: 'rand', args: [] } } : null
        },
    }
    const resolvedCall = resolveRandom(callNode, { seed: 5, key: 'call' })
    assert.equal(resolvedCall.type, 'Call')
    assert.equal(resolvedCall.name, 'vec2')
    assert.equal(resolvedCall.args[0].type, 'Number')
    assert.equal(resolvedCall.kwargs.y.type, 'Number')
    assert.equal(callTypeReads, 1)
    assert.equal(callNameReads, 1)
    assert.equal(callArgsReads, 1)
    assert.equal(callKwargsReads, 1)

    let oscTypeReads = 0
    let oscSpeedReads = 0
    const oscNode = {
        get type() {
            oscTypeReads += 1
            return oscTypeReads === 1 ? 'Oscillator' : 'Other'
        },
        get speed() {
            oscSpeedReads += 1
            return oscSpeedReads === 1 ? { type: 'Random', fn: 'rand', args: [] } : null
        },
    }
    const resolvedOsc = resolveRandom(oscNode, { seed: 6, key: 'osc' })
    assert.equal(resolvedOsc.type, 'Oscillator')
    assert.equal(resolvedOsc.speed.type, 'Number')
    assert.equal(oscTypeReads, 1)
    assert.equal(oscSpeedReads, 1)
})

test('error-formatter uses own diagnostic.location.column without reading a throwing col getter', () => {
    let colReads = 0
    const location = {
        line: 2,
        column: 5,
        get col() {
            colReads += 1
            throw new Error('unexpected col read')
        },
    }
    const err = Object.assign(new SyntaxError('Bad token'), { diagnostic: { location } })
    assert.equal(isDslSyntaxError(err), true)
    assert.match(formatDslError('a\nbcde', err, { contextLines: 0 }), /--> line 2, column 5/)
    assert.equal(colReads, 0)
})
