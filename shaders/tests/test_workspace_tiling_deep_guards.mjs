import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {
    checkComposition,
    compositionDigest,
    effectFileMap,
    packWorkspace,
    upgradeWorkspace,
} from '../src/portable/workspace.js'
import {
    inferEffectTilingRestrictions,
    validateSamplingRadius,
    validateTilingDeclaration,
} from '../src/portable/tiling-spec.js'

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
        }
    })
}

function makeValidV1Workspace() {
    return {
        format: 'noisefactor-workspace',
        version: 1,
        id: 'ws_1',
        revision: 0,
        effects: [{
            id: 'fx1',
            files: {
                'definition.json': { encoding: 'utf8', data: JSON.stringify({ func: 'myFx', namespace: 'user' }) },
                'glsl/main.glsl': { encoding: 'utf8', data: 'void main() {}' }
            }
        }],
        assets: {},
        composition: { dsl: 'myFx()', effectIds: ['fx1'] }
    }
}

test('workspace: rejects Infinity-length Proxy arrays in effects/effectIds/media without probing index 0', () => {
    const wsInfEffects = { ...makeValidV1Workspace(), effects: makeHostileArray(Infinity) }
    assert.throws(() => compositionDigest(wsInfEffects), (err) => {
        assert.ok(err instanceof TypeError)
        assert.doesNotMatch(err.message, /unbounded loop/)
        return true
    })

    const wsInfDeps = { ...makeValidV1Workspace(), composition: { dsl: 'myFx()', effectIds: makeHostileArray(Infinity) } }
    assert.throws(() => compositionDigest(wsInfDeps), (err) => {
        assert.ok(err instanceof TypeError)
        assert.doesNotMatch(err.message, /unbounded loop/)
        return true
    })

    const wsV2InfMedia = {
        format: 'noisefactor-workspace',
        version: 2,
        id: 'ws_2',
        revision: 0,
        engine: { noisemaker: '2.0.0' },
        effects: [],
        assets: {},
        composition: { dsl: 'solid()', effectIds: [], media: makeHostileArray(Infinity) }
    }
    assert.throws(() => compositionDigest(wsV2InfMedia), (err) => {
        assert.ok(err instanceof TypeError)
        assert.doesNotMatch(err.message, /unbounded loop/)
        return true
    })
})

test('workspace: rejects cross-realm ArrayBuffer views as options, snapshots getters once, and survives Array.prototype pollution', () => {
    const foreignOptions = vm.runInNewContext('const a = new Float32Array(2); a.backend = "bad"; a')
    const diags = checkComposition(makeValidV1Workspace(), foreignOptions)
    assert.equal(diags.some(d => d.code === 'unsupported-backend'), false)

    const foreignEffect = vm.runInNewContext('const d = new DataView(new ArrayBuffer(4)); d.files = {}; d')
    assert.throws(() => effectFileMap(foreignEffect), TypeError)

    let compReads = 0
    const base = makeValidV1Workspace()
    const getterWs = {
        format: base.format,
        version: base.version,
        id: base.id,
        revision: base.revision,
        effects: base.effects,
        assets: base.assets,
        get composition() {
            compReads++
            return base.composition
        }
    }
    const digest = compositionDigest(getterWs)
    assert.equal(typeof digest, 'string')
    assert.equal(compReads, 1)

    let packed
    withPrototypePollutionSync(Array.prototype, {
        map() { throw new Error('Array.prototype.map poisoned') },
        every() { throw new Error('Array.prototype.every poisoned') },
        some() { throw new Error('Array.prototype.some poisoned') },
        includes() { throw new Error('Array.prototype.includes poisoned') },
        reduce() { throw new Error('Array.prototype.reduce poisoned') },
        find() { throw new Error('Array.prototype.find poisoned') }
    }, () => {
        packed = packWorkspace(base)
    })
    assert.ok(packed instanceof Uint8Array && packed.byteLength > 0)

    const emptyV1 = {
        format: 'noisefactor-workspace',
        version: 1,
        id: 'ws_empty',
        revision: 0,
        effects: [],
        assets: {},
        composition: { dsl: 'solid()', effectIds: [] }
    }
    let packedEmpty
    let upgradedEmpty
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('Array.prototype.push poisoned') },
        map() { throw new Error('Array.prototype.map poisoned') },
        every() { throw new Error('Array.prototype.every poisoned') },
        some() { throw new Error('Array.prototype.some poisoned') },
        includes() { throw new Error('Array.prototype.includes poisoned') },
        reduce() { throw new Error('Array.prototype.reduce poisoned') },
        find() { throw new Error('Array.prototype.find poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 'poison' } }
    }, () => {
        packedEmpty = packWorkspace(emptyV1)
        upgradedEmpty = upgradeWorkspace(emptyV1, { engine: { noisemaker: '2.0.0' } })
    })
    assert.ok(packedEmpty instanceof Uint8Array && packedEmpty.byteLength > 0)
    assert.equal(upgradedEmpty.version, 2)
})

test('tiling-spec: rejects cross-realm ArrayBuffer views, Infinity Proxy arrays, and survives Array.prototype pollution', () => {
    const foreignDef = vm.runInNewContext('const a = new Float32Array(2); a.tiling = "overlap"; a')
    assert.deepEqual(validateTilingDeclaration(foreignDef), [])

    const foreignRadius = vm.runInNewContext('const d = new DataView(new ArrayBuffer(8)); d.px = 4; d')
    const radiusDiags = validateSamplingRadius(foreignRadius)
    assert.equal(radiusDiags.length, 1)
    assert.equal(radiusDiags[0].code, 'invalid-value')

    const infMaxDiags = validateSamplingRadius({ max: makeHostileArray(Infinity) })
    assert.equal(infMaxDiags.length, 1)
    assert.equal(infMaxDiags[0].code, 'invalid-value')

    const infPasses = inferEffectTilingRestrictions({ passes: makeHostileArray(Infinity) })
    assert.equal(infPasses.requiresNone, false)

    let pollutedDiags
    let pollutedInfer
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('Array.prototype.push poisoned') },
        find() { throw new Error('Array.prototype.find poisoned') },
        every() { throw new Error('Array.prototype.every poisoned') },
        filter() { throw new Error('Array.prototype.filter poisoned') },
        join() { throw new Error('Array.prototype.join poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 'poison' } }
    }, () => {
        pollutedDiags = validateTilingDeclaration({
            tiling: 'overlap',
            samplingRadius: { max: [{ px: 4 }, { param: 'r' }] },
            globals: { r: { type: 'float' } },
            passes: [{ inputs: { a: 'inputTex' }, outputs: { color: 'outputTex' } }]
        })
        pollutedInfer = inferEffectTilingRestrictions({
            textures: { t0: { persistent: true } },
            passes: [{ inputs: { a: 'global_o0' }, outputs: { color: 'outputTex' } }]
        })
    })
    assert.equal(pollutedDiags.length, 0)
    assert.equal(pollutedInfer.requiresNone, true)
})
