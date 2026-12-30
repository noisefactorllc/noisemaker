import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { mergeIntoEnums, stdEnums } from '../src/index.js'
import {
    createBox,
    createCapsule,
    createCone,
    createCylinder,
    createGrid,
    createIcosphere,
    createPlane,
    createSphere,
    createTorus,
} from '../src/geometry/primitives.js'
import {
    compileGraph,
} from '../src/runtime/compiler.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
await registerCatalogEffect(root, 'synth3d/noise3d', true)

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

test('primitives.js: createBox bounds hostile size Proxy array lengths without probing index 0', () => {
    for (const badLen of [Infinity, 0x100000000, Number.NaN, -1]) {
        const geo = createBox({ size: makeHostileArray(badLen) })
        assert.equal(geo.vertexCount, 24)
        assert.equal(geo.indices.length, 36)
        assert.equal(Math.abs(geo.positions[0]), 0.5)
    }
})

test('primitives.js: primitive builders survive Array.prototype pollution including push, map, filter, findIndex, iterator, and index 0 setter', () => {
    let geos
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('push poisoned') },
        map() { throw new Error('map poisoned') },
        filter() { throw new Error('filter poisoned') },
        findIndex() { throw new Error('findIndex poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('0 setter poisoned') }, get() { return 999 } },
    }, () => {
        geos = [
            createSphere({ segments: 4 }),
            createBox({ size: [2, 3, 4] }),
            createPlane({ width: 2, height: 2 }),
            createCylinder({ segments: 4 }),
            createTorus({ segments: 4, tubeSegments: 4 }),
            createGrid({ segX: 2, segY: 2 }),
            createCone({ segments: 4 }),
            createCapsule({ segments: 4, rings: 2 }),
            createIcosphere({ subdivisions: 1 }, true),
        ]
    })
    assert.equal(geos.length, 9)
    for (let i = 0; i < geos.length; i++) {
        assert.ok(geos[i].vertexCount > 0)
        assert.ok(geos[i].indices.length > 0)
    }
})

test('compiler.js: multi-scene volume compilation and atlas-size rejection survive Array.prototype pollution in compiler stages', () => {
    const okSrc = [
        'search synth3d',
        'noise3d(volumeSize: x64).write3d(vol0, none)',
        'scene(volume(vol0)).write(o1)',
        'noise3d(volumeSize: x64).write3d(vol0, none)',
        'scene(volume(vol0)).write(o0)',
        'render(o0)',
    ].join('\n')
    const badSrc = [
        'search synth3d',
        'noise3d(volumeSize: x32).write3d(vol0, none)',
        'scene(volume(vol0)).write(o0)',
        'render(o0)',
    ].join('\n')

    const baseline = compileGraph(okSrc)
    assert.ok(baseline.passes.length > 0)
    assert.equal(baseline.sceneVolumeAtlasScopes.volumeSize_chain_0?.size, 64)
    assert.throws(() => compileGraph(badSrc), (err) => err && err.code === 'ERR_VOLUME_ATLAS_SIZE')

    let graph
    let caught
    withPrototypePollutionSync(Array.prototype, {
        findIndex() { throw new Error('findIndex poisoned') },
        entries() { throw new Error('entries poisoned') },
        sort() { throw new Error('sort poisoned') },
    }, () => {
        graph = compileGraph(okSrc)
        try {
            compileGraph(badSrc)
        } catch (err) {
            caught = err
        }
    })
    assert.ok(graph.passes.length > 0)
    assert.equal(graph.sceneVolumeAtlasScopes.volumeSize_chain_0?.size, 64)
    assert.equal(caught?.code, 'ERR_VOLUME_ATLAS_SIZE')
})
