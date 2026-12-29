import assert from 'node:assert/strict'
import test from 'node:test'

import { Geometry } from '../src/geometry/geometry.js'
import { parseGLTF } from '../src/geometry/gltf-loader.js'
import { withOpsMap } from '../src/lang/ops.js'
import { withStarterOps } from '../src/lang/validator.js'
import {
    getCompatibleReplacements,
    listSteps,
    predictReplacement,
    replaceEffect,
} from '../src/lang/transform.js'

test('Geometry constructor requires own attribute properties', () => {
    const inheritedAttrs = Object.create({
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
        uvs: [0, 0, 1, 0, 0, 1],
        indices: [0, 1, 2],
    })
    const g = new Geometry(inheritedAttrs)
    assert.equal(g.vertexCount, 0)
    assert.equal(g.triangleCount, 0)
    assert.equal(g.positions.length, 0)
    assert.equal(g.indices.length, 0)
})

test('Geometry leaves non-finite mesh texels invalid without shifting neighbouring vertices', () => {
    for (const [attribute, stride] of [['positions', 3], ['normals', 3], ['uvs', 2]]) {
        for (let component = 0; component < stride; component++) {
            const attrs = {
                positions: [1, 2, 3, 4, 5, 6],
                normals: [0, 1, 0, 1, 0, 0],
                uvs: [0.25, 0.5, 0.75, 1],
                indices: [0, 1, 0],
            }
            attrs[attribute][stride + component] = [Number.MAX_VALUE, NaN, -Infinity][component]
            const packed = new Geometry(attrs).toPackedTextures(2, 2)
            assert.equal(packed.vertexCount, 3)
            for (const [data, valid] of [
                [packed.positionData, [1, 2, 3, 1]],
                [packed.normalData, [0, 1, 0, 0]],
                [packed.uvData, [0.25, 0.5, 0, 0]],
            ]) {
                assert.deepEqual([...data], [...valid, 0, 0, 0, 0, ...valid, 0, 0, 0, 0])
            }
        }
    }
})

test('glTF keeps bufferViews inside the declared buffer, excluding padding', () => {
    const bytes = new Float32Array([1, 2, 3])
    const json = {
        buffers: [{ byteLength: 12 }],
        bufferViews: [{ buffer: 0, byteLength: 12 }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 1, type: 'VEC3' }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    }
    assert.deepEqual(parseGLTF(json, bytes).meshes[0].positions, bytes)
    for (const byteLength of [11, 13, -1, 12.5, '12']) {
        json.buffers[0].byteLength = byteLength
        assert.throws(() => parseGLTF(json, bytes), /buffer 0.*(bounds|byteLength)/, String(byteLength))
    }
})

test('glTF positions require three components per vertex', () => {
    const json = {
        bufferViews: [{ buffer: 0, byteLength: 24 }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC2' }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    }
    assert.throws(() => parseGLTF(json, new Uint8Array(24)), /POSITION.*VEC3/)
})

test('glTF refuses index accessors that would silently change vertex references', () => {
    const indices = { bufferView: 0, componentType: 5121, count: 3, type: 'SCALAR' }
    const json = {
        bufferViews: [{ buffer: 0, byteLength: 12 }],
        accessors: [indices],
        meshes: [{ primitives: [{ attributes: {}, indices: 0 }] }],
    }
    const bytes = new Uint8Array(12)
    bytes.set([0, 1, 2])
    assert.deepEqual([...parseGLTF(json, bytes).meshes[0].indices], [0, 1, 2])
    for (const change of [
        { componentType: 5126 },
        { componentType: 5122 },
        { type: 'VEC3', count: 1 },
        { normalized: true },
    ]) {
        json.accessors[0] = { ...indices, ...change }
        assert.throws(() => parseGLTF(json, bytes), /indices.*unsigned.*SCALAR/)
    }
})

test('a non-finite glTF face leaves the normals of its valid neighbour intact', () => {
    const indices = new Uint16Array([0, 1, 2, 0, 1, 3])
    for (const bad of [NaN, Infinity, -Infinity]) {
        const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1, bad, 1, 0])
        const [geometry] = parseGLTF({
            bufferViews: [{ buffer: 0, byteLength: positions.byteLength }, { buffer: 1, byteLength: indices.byteLength }],
            accessors: [
                { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' },
                { bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR' },
            ],
            meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
        }, [positions, indices]).toGeometries()
        assert.deepEqual(Array.from(geometry.normals), [0, -1, 0, 0, -1, 0, 0, -1, 0, 0, 1, 0])
        assert.equal(geometry.toPackedTextures(3, 2).positionData[23], 0)
    }
})

test('parseGLTF requires own JSON properties and produces finite fallback UVs when positions contain Infinity', () => {
    const inheritedAccessor = Object.create({
        componentType: 5126,
        type: 'VEC3',
        count: 3,
    })
    assert.throws(
        () => parseGLTF({
            accessors: [inheritedAccessor],
            meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
        }, []),
        /Unknown component type/
    )

    const inheritedAttrsMesh = parseGLTF({
        accessors: [{ componentType: 5126, type: 'VEC3', count: 3 }],
        meshes: [{ primitives: [{ attributes: Object.create({ POSITION: 0 }) }] }],
    }, [])
    assert.equal(inheritedAttrsMesh.meshes.length, 1)
    assert.equal(inheritedAttrsMesh.meshes[0].positions, null)

    const posData = new Float32Array([
        0, 0, 0,
        1, 0, 0,
        Number.POSITIVE_INFINITY, 1, 0,
    ])
    const parsedInf = parseGLTF({
        bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: posData.byteLength }],
        accessors: [{ bufferView: 0, componentType: 5126, type: 'VEC3', count: 3 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    }, [posData.buffer])
    const [geo] = parsedInf.toGeometries()
    assert.equal(geo.uvs.length, 6)
    for (let i = 0; i < geo.uvs.length; i++) {
        assert.equal(Number.isFinite(geo.uvs[i]), true, `uv[${i}] must be finite, got ${geo.uvs[i]}`)
    }
})

test('transform rejects sparse numeric arrays and ignores inherited option and shaders metadata', () => {
    const pred = predictReplacement(
        'synth.noise',
        { args: [{ name: 'color', type: 'vec3' }] },
        { color: new Array(3) },
        null,
        {}
    )
    assert.equal(pred.types.length, 1)
    assert.equal(pred.types[0].arg, 'color')

    const opsMap = {
        'synth.noise': { name: 'noise', args: [{ name: 'scale', type: 'float', default: 1 }] },
        'synth.voronoi': { name: 'voronoi', args: [{ name: 'scale', type: 'float', default: 1 }] },
        'filter.blur': { name: 'blur', args: [{ name: 'radius', type: 'float', default: 1 }] },
    }
    const starterSet = new Set(['synth.noise', 'synth.voronoi'])

    withOpsMap(opsMap, () => {
        withStarterOps(starterSet, () => {
            const compiledWithInheritedShaders = Object.assign(
                Object.create({ shaders: '1' }),
                {
                    searchNamespaces: ['synth', 'filter'],
                    plans: [{
                        chain: [
                            { op: 'synth.noise', temp: 0, from: null, args: {} },
                            { op: 'filter.blur', temp: 1, from: 0, args: {} },
                        ],
                    }],
                }
            )
            const steps = listSteps(compiledWithInheritedShaders)
            assert.equal(steps.length, 2)
            assert.equal(steps[1].canReplaceWithStarter, true)

            const replaced = replaceEffect(
                compiledWithInheritedShaders,
                0,
                'synth.voronoi',
                { bogusArg: 1 },
                Object.create({ preflight: true })
            )
            assert.equal(replaced.success, true)

            const compat = getCompatibleReplacements(
                compiledWithInheritedShaders,
                0,
                Object.create({ preflight: true })
            )
            assert.equal(compat.success, true)
            assert.equal('blocked' in compat, false)
        })
    })
})
