import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
    defaultCapabilityRegistry,
    instantiatePortableEffect,
    usesProgramCamera,
} from '../src/index.js'
import { markProgramCamera } from '../src/portable/capabilities.js'
import { composeCatalogCapabilities } from '../src/portable/instantiate.js'
import { programCameraProvider } from '../src/portable/providers/program-camera.js'
import { Effect } from '../src/runtime/effect.js'
import { definitionSchema } from './definition-schema.js'

if (!defaultCapabilityRegistry.get(programCameraProvider.id, programCameraProvider.version)) {
    defaultCapabilityRegistry.register(programCameraProvider)
}

function minimalPkg(withCamera) {
    const definition = {
        format: 'noisemaker-portable-effect',
        version: 2,
        name: withCamera ? 'CamTest' : 'PlainTest',
        func: withCamera ? 'camTest' : 'plainTest',
        namespace: 'user',
        description: 'Test effect',
        starter: true,
        globals: {},
        passes: {
            main: {
                program: 'main',
                inputs: {},
                outputs: { fragColor: 'outputTex' },
            },
        },
    }
    if (withCamera) {
        definition.capabilities = [{ id: 'noisemaker/program-camera', version: 1 }]
    }
    return {
        definition,
        shaders: {
            main: {
                glsl: '#version 300 es\nvoid main(){}',
                wgsl: '@fragment fn main() -> @location(0) vec4f { return vec4f(0.0); }',
            },
        },
    }
}

test('usesProgramCamera reports true only for effects declaring noisemaker/program-camera@1 without adding enumerable or string keys', () => {
    const camEffect = instantiatePortableEffect(minimalPkg(true))
    const plainEffect = instantiatePortableEffect(minimalPkg(false))

    assert.equal(usesProgramCamera(camEffect), true)
    assert.equal(usesProgramCamera(plainEffect), false)

    // Stamping the non-enumerable symbol marker adds zero string keys and preserves definitionSchema
    const beforeKeys = Object.keys(plainEffect).sort()
    const beforeNames = Object.getOwnPropertyNames(plainEffect).sort()
    const beforeSchema = definitionSchema(plainEffect)
    markProgramCamera(plainEffect)
    assert.equal(usesProgramCamera(plainEffect), true)
    assert.deepEqual(Object.keys(plainEffect).sort(), beforeKeys)
    assert.deepEqual(Object.getOwnPropertyNames(plainEffect).sort(), beforeNames)
    assert.deepEqual(definitionSchema(plainEffect), beforeSchema)

    // Catalog wrapper path (composeCatalogCapabilities + attach) also marks program camera
    const catalogComposed = composeCatalogCapabilities({
        ...minimalPkg(true).definition,
        namespace: 'materials',
    })
    const catalogEffect = new Effect()
    Object.assign(catalogEffect, structuredClone(catalogComposed.fields))
    catalogComposed.attach(catalogEffect)
    assert.equal(usesProgramCamera(catalogEffect), true)
})

test('the prepared catalog marks plane and spatial effects for the program camera', async () => {
    const manifest = JSON.parse(readFileSync(new URL('../effects/manifest.json', import.meta.url), 'utf8'))
    for (const namespace of ['abstract', 'nano', 'tiles', 'vj']) {
        const ids = Object.keys(manifest).filter(id => id.startsWith(namespace + '/'))
        assert.ok(ids.length, `missing ${namespace} effects`)
        for (const id of ids) {
            const { default: effect } = await import(`../effects/${id}/definition.js`)
            assert.equal(usesProgramCamera(effect), true, id)
        }
    }
    for (const id of ['synth/noise', 'filter/blur']) {
        const { default: effect } = await import(`../effects/${id}/definition.js`)
        assert.equal(usesProgramCamera(effect), false, id)
    }
})

test('usesProgramCamera requires a non-enumerable data marker without invoking getters', () => {
    const sym = Symbol.for('noisemaker.portable.programCamera')
    let reads = 0
    const accessor = Object.defineProperty({}, sym, { get() { reads++; return true } })
    assert.equal(usesProgramCamera(accessor), false)
    assert.equal(reads, 0)
    assert.equal(usesProgramCamera({ [sym]: true }), false)
})

test('usesProgramCamera guards non-objects, arrays, and prototype pollution, and works cross-realm via Symbol.for', () => {
    for (const bad of [null, undefined, 0, 1, 'cam', true, [], [1], () => {}]) {
        assert.equal(usesProgramCamera(bad), false)
    }

    const sym = Symbol.for('noisemaker.portable.programCamera')
    const proto = {}
    Object.defineProperty(proto, sym, { value: true, configurable: true })
    const inherited = Object.create(proto)
    assert.equal(usesProgramCamera(inherited), false)

    const forged = new Effect({ name: 'Forged' })
    Object.defineProperty(forged, sym, { value: 'yes', configurable: true })
    assert.equal(usesProgramCamera(forged), false)

    const crossRealm = new Effect({ name: 'CrossRealm' })
    Object.defineProperty(crossRealm, sym, { value: true, enumerable: false, configurable: true })
    assert.equal(usesProgramCamera(crossRealm), true)

    assert.throws(() => markProgramCamera(null), TypeError)
})
