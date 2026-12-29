/**
 * W26 Phase 1 CPU resource, uniform contract, and WGSL/GLSL shader checks.
 */
import { Backend } from '../src/runtime/backend.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'

import { compile } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'
import { registerStarterOps } from '../src/lang/validator.js'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { CameraNode } from '../src/scene/camera.js'
import { SceneTree } from '../src/scene/tree.js'
import { countCopies, countGlowing } from '../src/scene/gi.js'
import { collectBindings, evaluateBindings } from '../src/scene/bindings.js'
import { GBufferConfig } from '../src/rendering/gbuffer.js'
import { MeshRenderer } from '../src/rendering/mesh-renderer.js'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'
import { EmitterSet } from '../src/rendering/gi-emitters.js'
import { WorldBodies } from '../src/rendering/world-bodies.js'
import { LoopBoxes } from '../src/rendering/world-grid.js'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { FOG_MODE_CODE, FOG_DISTANCE_CODE } from '../src/scene/fog.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { Geometry } from '../src/geometry/geometry.js'
import { loadSceneTriangles } from './helpers/scene-geometry.mjs'
import { mat4, quat } from '../src/scene/math.js'
import {
    DEFAULT_INSTANCE_TEXTURE_ID,
    INSTANCE_FLOATS_PER_RECORD,
    INSTANCE_TEXELS_PER_RECORD,
    INSTANCED_MESH_PROGRAM,
    MAX_INSTANCE_NESTING_DEPTH,
    MAX_INSTANCED_BATCH_KEYS,
    MAX_INSTANCES_PER_DRAW,
    MAX_INSTANCES_PER_SCENE,
    SceneInstancingError,
    effectiveCullMode,
    flipCullMode,
    planInstancedBatches,
    validateSceneInstancingBudget
} from '../src/rendering/mesh-instancing.js'

const IDENTITY_WORLD = new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1
])

function makeTranslationMatrix(x, y, z) {
    return new Float32Array([
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        x, y, z, 1
    ])
}

function makeTrsMatrix(pos, rotDeg, scale) {
    const q = quat.fromEuler(quat.create(), rotDeg[0], rotDeg[1], rotDeg[2])
    return mat4.fromRotationTranslationScale(mat4.create(), q, pos, scale)
}

function readPackedRecord(data, width, instancesPerRow, index) {
    const row = Math.floor(index / instancesPerRow)
    const colBase = (index % instancesPerRow) * INSTANCE_TEXELS_PER_RECORD
    const offset = (row * width + colBase) * 4
    return data.subarray(offset, offset + INSTANCE_FLOATS_PER_RECORD)
}

registerOp('synth3d.noise3d', { name: 'noise3d', args: [] })
registerOp('synth.gradient', { name: 'gradient', args: [] })
registerStarterOps(['noise3d', 'synth3d.noise3d', 'gradient', 'synth.gradient'])

function meshLoader() {
    const renderer = Object.create(CanvasRenderer.prototype)
    renderer._meshCache = new Map()
    const uploads = []
    renderer._pipeline = { backend: {
        uploadMeshData(id, positions, normals, uvs, width, height, vertexCount) {
            uploads.push({ id, positions, normals, uvs, width, height, vertexCount })
            return { success: true, vertexCount }
        },
    } }
    return { renderer, uploads }
}

test('OBJ and glTF load the same complete triangle at the first and last mesh slots', async () => {
    const { renderer, uploads } = meshLoader()
    await loadSceneTriangles(renderer)
    assert.deepEqual(uploads.map(u => [u.id, u.vertexCount]), [['mesh0', 3], ['mesh7', 3]])
    assert.deepEqual(uploads[0].positions.slice(0, 12), uploads[1].positions.slice(0, 12))
    assert.deepEqual(Array.from(uploads[0].positions.slice(0, 12)),
        [-1, -0.75, 0, 1, 1, -0.75, 0, 1, -0.25, 1, 0, 1])
    for (const u of uploads) assert.equal(renderer._meshCache.get(u.id).vertexCount, 3)
})

test('loaded geometry rejects overflow and incomplete triangles before packing or replacing a generation', () => {
    const { renderer, uploads } = meshLoader()
    const triangle = count => new Geometry({
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        indices: Uint32Array.from({ length: count }, (_, i) => i % 3),
    })
    const last = Math.floor(256 * 256 / 3) * 3
    renderer._packCacheAndUploadMesh('mesh0', triangle(last))
    const current = renderer._meshCache.get('mesh0')
    assert.equal(current.vertexCount, last)
    assert.equal(uploads[0].positions[4 * (last - 1) + 1], 1)
    for (const count of [last + 3, last + 1, 0]) {
        const geometry = triangle(count)
        geometry.toPackedTextures = () => assert.fail('invalid mesh reached packing')
        assert.throws(() => renderer._packCacheAndUploadMesh('mesh0', geometry), /triangle|capacity|empty/i)
        assert.equal(uploads.length, 1)
        assert.equal(renderer._meshCache.get('mesh0'), current)
    }
    const short = triangle(6)
    short.toPackedTextures = (w, h) => triangle(3).toPackedTextures(w, h)
    assert.throws(() => renderer._packCacheAndUploadMesh('mesh0', short), /Incomplete mesh packing/)
    assert.equal(uploads.length, 1)
    assert.equal(renderer._meshCache.get('mesh0'), current)
    for (const key of ['positionData', 'normalData', 'uvData']) {
        const truncated = triangle(3)
        truncated.toPackedTextures = (w, h) => {
            const packed = triangle(3).toPackedTextures(w, h)
            packed[key] = packed[key].subarray(0, -1)
            return packed
        }
        assert.throws(() => renderer._packCacheAndUploadMesh('mesh0', truncated), /Incomplete mesh packing/)
        assert.equal(uploads.length, 1)
        assert.equal(renderer._meshCache.get('mesh0'), current)
    }
    renderer._pipeline.backend.uploadMeshData = () => { throw new Error('failed reload') }
    assert.throws(() => renderer._packCacheAndUploadMesh('mesh0', triangle(3)), /failed reload/)
    assert.equal(renderer._meshCache.get('mesh0'), current)
    renderer._pipeline.backend.uploadMeshData = () => ({ success: false, error: 'upload refused' })
    assert.throws(() => renderer._packCacheAndUploadMesh('mesh0', triangle(3)), /upload refused/)
    assert.equal(renderer._meshCache.get('mesh0'), current)
})

test('loaded geometry resolves a complete generation before drawing and reuses only that generation', async () => {
    const { renderer, uploads } = meshLoader()
    const ir = compileScene(compile('search synth\nscene(mesh(mesh0), mesh(mesh7)).write(o0)'))
    const resolve = () => SceneTree.fromIR(ir, renderer._meshCache).getMeshNodes()
    assert.throws(resolve, /mesh0.*not loaded/)
    await loadSceneTriangles(renderer)
    const [first, last] = resolve()
    const meshes = new MeshRenderer(renderer._pipeline.backend)
    const handle = node => meshes.getGeometry(node.meshType, node.meshParams)
    const before = handle(first)
    assert.deepEqual([before.vertexCount, before.texWidth, before.texHeight], [3, 2, 2])
    assert.notEqual(handle(last), before)
    assert.equal(handle(resolve()[0]), before)
    assert.ok(Object.isFrozen(first.meshParams))
    assert.equal(first.meshParams.geometry, undefined, 'the scene must not expose mutable source buffers')
    assert.equal(uploads.length, 4)
    await loadSceneTriangles(renderer)
    assert.equal(handle(first), before)
    assert.notEqual(handle(resolve()[0]), before)
    assert.equal(uploads.length, 7)
    meshes.dispose()
})

test('geometry2 uploads complete outward triangles with matching normals, bounds and UVs', () => {
    const { renderer, uploads } = meshLoader()
    const meshes = new MeshRenderer(renderer._pipeline.backend)
    const cases = [
        ['cone', { radius: 1, height: 2, segments: 8 }, 16, [1, 1, 1]],
        ['capsule', { radius: 0.5, height: 2, segments: 8, rings: 4 }, 128, [0.5, 1, 0.5]],
        ['capsule', { radius: 1, height: 2, segments: 8, rings: 2 }, 48, [1, 1, 1]],
        ['grid', { width: 4, height: 2, segX: 3, segY: 2 }, 12, [2, 1, 0]],
        ['icosphere', { radius: 1, subdivisions: 2 }, 320, [1, 1, 1]],
    ]
    const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`)
    for (const [type, params, triangles, bounds] of cases) {
        const handle = meshes.getGeometry(type, params)
        assert.ok(handle, type)
        assert.equal(handle.vertexCount, triangles * 3, type)
        assert.equal(meshes.getGeometry(type, { ...params }), handle, type)
        const { positions: p, normals: n, uvs: uv } = uploads.at(-1)
        const limits = [0, 0, 0]
        let caps = 0
        for (let i = 0; i < triangles * 12; i += 12) {
            const ax = p[i + 4] - p[i], ay = p[i + 5] - p[i + 1], az = p[i + 6] - p[i + 2]
            const bx = p[i + 8] - p[i], by = p[i + 9] - p[i + 1], bz = p[i + 10] - p[i + 2]
            const face = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx]
            if (type === 'cone' && n[i + 1] === -1) caps++
            if (type === 'icosphere') {
                const u = [uv[i], uv[i + 4], uv[i + 8]]
                assert.ok(Math.max(...u) - Math.min(...u) <= 0.500001, 'seam crosses the atlas')
            }
            for (let j = i; j < i + 12; j += 4) {
                assert.equal(p[j + 3], 1)
                near(Math.hypot(n[j], n[j + 1], n[j + 2]), 1)
                assert.ok(face.reduce((s, x, k) => s + x * n[j + k], 0) > 0, type + ' winding')
                for (let k = 0; k < 3; k++) limits[k] = Math.max(limits[k], Math.abs(p[j + k]))
                assert.ok(Number.isFinite(uv[j]) && uv[j + 1] >= 0 && uv[j + 1] <= 1)
                if (type === 'grid') {
                    near(n[j + 2], 1)
                    near(uv[j], p[j] / 4 + 0.5)
                    near(uv[j + 1], p[j + 1] / 2 + 0.5)
                }
                if (type === 'icosphere') {
                    for (let k = 0; k < 3; k++) near(n[j + k], p[j + k])
                    if (Math.abs(p[j + 1]) < 1) {
                        const s = 0.5 - Math.atan2(p[j + 2], p[j]) / (2 * Math.PI)
                        near(uv[j] - s, Math.round(uv[j] - s))
                    }
                }
            }
        }
        if (type === 'cone') assert.equal(caps, params.segments)
        limits.forEach((value, k) => near(value, bounds[k]))
    }
    assert.equal(uploads.length, cases.length)
    meshes.dispose()
})

describe('Screen-space tile exports', () => {
    for (const lang of ['glsl', 'wgsl']) {
        test(lang + ' bounds and reuses depth margins only for neighbourhood reads', async () => {
            const backend = createMockBackend(lang)
            if (lang === 'wgsl') backend.device = {}
            backend.capabilities = { maxTextureSize: 96 }
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(64, 48)
            const draw = async (scene, offset = [0, 0]) => {
                const tree = SceneTree.fromIR(compileScene(compile('search synth\nscene(' + scene + ').write(o0)')))
                await renderer.render(tree, { elapsed: 0 }, 'scene_color', { offset, fullResolution: [320, 240] })
                return [renderer.gbufferConfig.width, renderer.gbufferConfig.height]
            }
            assert.deepEqual(await draw('ssao: 0, reflections: 0, mesh("box")'), [64, 48])
            assert.deepEqual(await draw('mesh("box").material(solid().blend())'), [64, 48])
            assert.deepEqual(await draw('reflections: 0, mesh("box")'), [96, 96])
            const depth = backend.textures.get('scene_gbuf_depth')
            assert.ok(depth)
            assert.deepEqual(await draw('reflections: 0, mesh("box")', [256, 192]), [96, 96])
            assert.equal(backend.textures.get('scene_gbuf_depth'), depth)
            assert.deepEqual(await draw('ssao: 0, volume(vol0)'), [96, 96])
            assert.deepEqual(await draw('ssao: 0, reflections: 0, volume(vol0)'), [64, 48])
            renderer.dispose()
        })
    }

    for (const fixture of ['deform-noise', 'non-solid-wireframe', 'scatter-grid']) for (const lang of ['glsl', 'wgsl']) {
        const source = readFileSync(new URL('./fixtures/scene-composition/' + fixture + '.dsl', import.meta.url), 'utf8')
        test(fixture + ' ' + lang + ' keeps the full-frame occluders and crops each pixel once', async () => {
            const backend = createMockBackend(lang)
            if (lang === 'wgsl') backend.device = {}
            backend.uploadDataTexture = id => backend.textures.set(id, {})
            backend.executePass = pass => backend.passes.push(pass)
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(128, 128)
            const tree = SceneTree.fromIR(compileScene(compile(source)))
            const draw = async region => {
                backend.passes.length = 0
                await renderer.render(tree, { elapsed: 0.25 }, 'scene_color', region)
                return backend.passes.find(p => p.id === 'scene_ssao_pass').uniforms
            }
            const projection = Array.from((await draw(null)).u_viewProj)
            const crop = () => backend.passes.at(-1).uniforms.u_sceneWindow
            renderer.resize(64, 64)
            const visits = new Uint8Array(128 * 128)
            for (const offset of [[0, 0], [64, 0], [0, 64], [64, 64]]) {
                const ao = await draw({ offset, fullResolution: [128, 128] })
                assert.deepEqual(Array.from(ao.u_viewProj), projection)
                assert.deepEqual(ao.u_tileOffset, [0, 0])
                assert.equal(renderer.presentedView.tile.x, offset[0])
                assert.equal(renderer.presentedView.tile.y, offset[1])
                const [x, y, w, h] = crop()
                for (let j = 0; j < 64; j++) {
                    const row = lang === 'wgsl' ? 63 - j : j
                    const v = (y + h * (row + 0.5) / 64) * 128
                    const py = (lang === 'wgsl' ? 128 - v : v) - 0.5
                    assert.equal(py, offset[1] + j)
                    for (let i = 0; i < 64; i++) {
                        const px = (x + w * (i + 0.5) / 64) * 128 - 0.5
                        assert.equal(px, offset[0] + i)
                        visits[py * 128 + px]++
                    }
                }
            }
            assert.ok(visits.every(n => n === 1))
            const inner = await draw({ offset: [1024, 512], fullResolution: [8192, 4096] })
            assert.ok(renderer.gbufferConfig.width > 64 && renderer.gbufferConfig.width <= 192)
            assert.ok(renderer.gbufferConfig.height > 64 && renderer.gbufferConfig.height <= 192)
            assert.equal(inner.u_tileOffset[0] + crop()[0] * renderer.gbufferConfig.width, 1024)
            await draw(null)
            assert.deepEqual(crop(), [0, 0, 1, 1])
            assert.equal(renderer.gbufferConfig.width, 64)
            assert.equal(renderer.gbufferConfig.height, 64)
            renderer.dispose()
        })
    }
})

describe('Scene deformation', () => {
    const mesh = args => 'mesh("box").deform(' + args + ')'
    const copies = node => 'scatter(count: 2, ' + node + ')'

    test('deformed surfaces cannot emit or block light as their undeformed analytic shape', () => {
        const source = 'search synth\nscene(gi(mode: "world"), ' +
            copies(mesh('mode: "bend", strength: 0.5') + '.material(solid(color: [1, 1, 1]).emit(strength: 2))') +
            ').write(o0)'
        const tree = SceneTree.fromIR(compileScene(compile(source)))
        tree.expandReplicatedInstances()
        const nodes = tree.getMeshNodes()
        assert.equal(new WorldBodies().collect(nodes).count, 0)
        assert.equal(new EmitterSet().collect(nodes, tree.materials, [0, 0, 0]).count, 0)
    })

    for (const lang of ['glsl', 'wgsl']) {
        const draw = async (source, inspect) => {
            const backend = createMockBackend(lang)
            if (lang === 'wgsl') backend.device = {}
            const renderer = new SceneRenderer(backend, null)
            backend.executePass = pass => backend.passes.push(pass)
            await renderer.initialize(64, 64)
            const render = async body => {
                backend.passes.length = 0
                const compiled = compile('search synth\nread(o2).write(o1)\nscene(' + body + ').write(o0)')
                assert.deepEqual(compiled.diagnostics, [])
                await renderer.render(SceneTree.fromIR(compileScene(compiled)), { elapsed: 0 }, 'scene_color')
                return backend.passes.filter(p => p.drawMode === 'triangles')
            }
            const vertex = pass => {
                const program = backend.programs.get(pass.program)
                assert.ok(program, pass.program)
                return lang === 'wgsl' ? program.vertexWGSL : program.vertex
            }
            await inspect(await render(source), vertex, render)
            renderer.dispose()
            assert.equal(backend.programs.size, 0)
        }

        test(lang + ' separates shader variants from draw settings and clears reused inputs', async () => {
            const field = copies(mesh('mode: "heightMap", heightMap: o1, strength: 2'))
            const noise = (seed, strength) => copies(mesh('mode: "noise", strength: ' + strength + ', seed: ' + seed))
            await draw([field, noise(7, 1), noise(7, 2), noise(8, 1), copies('mesh("box")')].join(', '),
                async (passes, vertex, render) => {
                    assert.equal(passes.length, 5)
                    const [height, a, b, c, plain] = passes
                    assert.ok(passes.every(p => p.instanceCount === 2))
                    assert.equal(height.inputs.u_deformHeight, 'global_o1')
                    assert.match(vertex(height), lang === 'wgsl' ? /@binding\(11\).*u_deformHeight.*\n.*@binding\(12\).*u_deformSampler/ : /textureLod\(u_deformHeight/)
                    assert.equal(a.program, b.program)
                    assert.notEqual(a.program, c.program)
                    assert.notEqual(vertex(a), vertex(c))
                    assert.equal(a.uniforms.u_deformStrength, 1)
                    assert.equal(b.uniforms.u_deformStrength, 2)
                    assert.equal(a.uniforms.u_deformFrequency, 1)
                    assert.doesNotMatch(vertex(plain), /nm_deform/)
                    const [next] = await render(copies('mesh("box")'))
                    assert.doesNotMatch(vertex(next), /nm_deform/)
                    assert.ok(!('u_deformStrength' in next.uniforms) && !('u_deformHeight' in next.inputs))
                })
        })

        test(lang + ' deforms opaque and forward geometry with and without copies', async () => {
            const wave = mesh('mode: "wave", frequency: 4, phase: 0.5, strength: 0.25')
            const forward = wave + '.material(solid(color: [1, 0, 0]).blend())'
            await draw([wave, copies(wave), forward, copies(forward)].join(', '), (passes, vertex) => {
                assert.equal(new Set(passes.map(p => p.program)).size, 4)
                assert.equal(passes.filter(p => p.program.startsWith('scene_forward_')).length, 2)
                for (const p of passes) {
                    assert.match(vertex(p), /deformed\.normal/)
                    assert.match(vertex(p), /deformed\.position/)
                    if (lang === 'wgsl') {
                        assert.equal(vertex(p).includes('output.position.y = -output.position.y;'),
                            !p.program.startsWith('scene_forward_'))
                    }
                    assert.equal(p.uniforms.u_deformFrequency, 4)
                    assert.equal(p.uniforms.u_deformPhase, 0.5)
                    assert.equal(p.uniforms.u_deformStrength, 0.25)
                }
            })
        })

        test(lang + ' deforms caster and receiver in the same space', async () => {
            const object = mesh('mode: "twist", strength: 0.4')
            await draw('light(shadow: true), ' + object + ', ' + copies(object), (passes, vertex) => {
                assert.equal(passes.length, 4)
                for (const p of passes) {
                    assert.match(vertex(p), /nm_deform/)
                    assert.equal(p.uniforms.u_deformStrength, 0.4)
                }
            })
        })
    }
})

describe('Scene echo', () => {
    const scene = source => SceneTree.fromIR(compileScene(compile(source)))
    const fixture = name => scene(readFileSync(new URL('./fixtures/scene-composition/echo-' + name + '.dsl', import.meta.url), 'utf8'))

    test('wrap, seek and decay preserve the live transform and material', () => {
        const tree = fixture('trail')
        const [mesh] = tree.getMeshNodes()
        const bindings = collectBindings(tree)
        for (const phase of [0.125, 0.625, 0.125]) {
            evaluateBindings(bindings, phase)
            tree.expandReplicatedInstances(phase)
            const expected = phase === 0.125 ? [0.875, 0, 0.125] : [0.375, 0.5, 0.625]
            assert.deepEqual(mesh.instances.map(i => i.indexPath), [[2], [1], [0]])
            assert.deepEqual(mesh.instances.map(i => i.worldMatrix[12]), expected)
            assert.deepEqual(mesh.instances.map(i => i.baseColor[0]), expected)
            assert.deepEqual(mesh.instances.map(i => i.worldMatrix[0]), [0.5, 0.75, 1])
            assert.deepEqual(mesh.instances.map(i => i.opacity), [0.125, 0.3125, 0.5])
            assert.equal(mesh.position[0], phase)
            assert.equal(tree.materials[mesh.materialId].baseColor[0], phase)
        }
    })

    test('a glowing group counts all echoes and each template follows the same clock', () => {
        const ir = compileScene(compile('search synth\nscene(echo(copies: 3, span: 0.5, group(' +
            'mesh("box", pos: [time, 0, 0]), mesh("sphere", pos: [time, 1, 0])' +
            ').material(solid().emit(strength: 1)))).write(o0)'))
        assert.equal(countCopies(ir, () => true), 6)
        assert.equal(countGlowing(ir, () => true), 6)
        const tree = SceneTree.fromIR(ir)
        tree.expandReplicatedInstances(0.75)
        for (const mesh of tree.getMeshNodes()) {
            assert.deepEqual(mesh.instances.map(i => i.worldMatrix[12]), [0.25, 0.5, 0.75])
        }
    })

    test('clamp keeps the binder inside each newest-first timestamp', () => {
        const tree = fixture('clamp')
        tree.expandReplicatedInstances(0.375)
        const [mesh] = tree.getMeshNodes()
        assert.deepEqual(mesh.instances.map(i => i.worldMatrix[12]), [0.375, 1.375, 0.125, 1.125, 0, 1])
    })

    test('lag applies only inside the echo and collapsed copies never upload a singular matrix', () => {
        const tree = scene('search synth\nscene(group(pos: [time, 0, 0], echo(copies: 3, span: 0.5, scale: [1, 0], ' +
            'replicate(copies: 2, translation: [time, 0, 0], mesh("box"))))).write(o0)')
        evaluateBindings(collectBindings(tree), 0.75)
        tree.expandReplicatedInstances(0.75)
        const [mesh] = tree.getMeshNodes()
        assert.deepEqual(mesh.instances.map(i => i.worldMatrix[12]), [0.75, 1.25, 0.75, 1.5])
        assert.deepEqual(mesh.instances.map(i => i.indexPath), [[1, 0], [1, 1], [0, 0], [0, 1]])
    })

    for (const lang of ['glsl', 'wgsl']) {
        test(lang + ' submits decayed opacity in draw order', async () => {
            const backend = createMockBackend(lang)
            if (lang === 'wgsl') backend.device = {}
            backend.uploadDataTexture = id => backend.textures.set(id, {})
            backend.executePass = pass => backend.passes.push(pass)
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(64, 64)
            const tree = fixture('trail')
            tree.signalPhase = 0.125
            evaluateBindings(collectBindings(tree), tree.signalPhase)
            await renderer.render(tree, { elapsed: tree.signalPhase }, 'scene_color')
            const forward = backend.passes.filter(p => p.program.startsWith('scene_forward_'))
            assert.deepEqual(forward.map(p => p.uniforms.u_opacity), [0.125, 0.3125, 0.5])
            renderer.dispose()
        })
    }
})

describe('Scene scatter', () => {
    const fixture = name => readFileSync(new URL('./fixtures/scene-composition/scatter-' + name + '.dsl', import.meta.url), 'utf8')
    const scene = source => SceneTree.fromIR(compileScene(compile(source)))
    const expand = tree => {
        tree.expandReplicatedInstances()
        return tree.getMeshNodes().map(mesh => mesh.instances.map(i => Array.from(i.worldMatrix)))
    }
    const positions = matrices => matrices.map(m => m.slice(12, 15))

    const live = (args, mesh = 'mesh("box")') => scene('search synth\nscene(scatter(' + args + ', ' + mesh + ')).write(o0)')
    const draw = async (tree, field) => {
        const frame = await tree.readScatterFrame({ readScatterSurface: async () => field })
        tree.expandReplicatedInstances(0, frame)
        return tree.getMeshNodes()[0].instances
    }

    test('weighted templates share the published read side, track moving cells and emit no fallback copies', async () => {
        const tree = scene('search synth\nscene(scatter(layout: "height", source: o1, count: 2, heightScale: 2, mesh("box"), sprite()), scatter(layout: "mask", source: o1, mesh("plane"))).write(o0)')
        let reads = 0
        const field = { width: 2, height: 2, data: new Float32Array(16) }
        let current
        const pipeline = { surfaces: new Map(), readScatterSurface(name) {
            assert.equal(name, 'o1')
            reads++
            return current
        } }
        const backend = createMockBackend('glsl')
        backend.executePass = pass => backend.passes.push(pass)
        const renderer = new SceneRenderer(backend, pipeline)
        await renderer.initialize(64, 64)
        const render = async () => {
            backend.passes.length = 0
            await renderer.render(tree, { elapsed: 0 }, 'scene_color')
            return tree.getMeshNodes().map(mesh => positions(mesh.instances.map(i => Array.from(i.worldMatrix))))
        }
        assert.deepEqual(await render(), [[], [], []])
        assert.equal(tree.scatterDiagnostics[0].code, 'missing-source')
        current = field
        assert.deepEqual(await render(), [[], [], []])
        assert.equal(tree.scatterDiagnostics[0].code, 'zero-mass')
        assert.equal(backend.passes.filter(p => p.drawMode === 'triangles').length, 0)
        field.data[8] = 0.75
        const point = [-0.25, 0.25, 1.5]
        assert.deepEqual(await render(), [[point, point], [point, point], [[-0.25, 0.25, 0]]])
        field.data[8] = 0
        field.data[4] = 0.25
        assert.deepEqual((await render())[0][0], [0.25, -0.25, 0.5])
        assert.deepEqual(tree.scatterDiagnostics, [])
        assert.equal(reads, 4)
        renderer.dispose()
    })

    test('a cubemap takes one signed particle snapshot from the current read texture', async () => {
        const tree = live('layout: "points", source: xyz0, space: "object"')
        const backend = createMockBackend('glsl')
        backend.executePass = pass => backend.passes.push(pass)
        const pipeline = {
            backend, readScatterSurface: Pipeline.prototype.readScatterSurface,
            surfaces: new Map([['xyz0', { read: 'front', write: 'back' }]])
        }
        const renderer = new SceneRenderer(backend, pipeline)
        await renderer.initialize(64, 64)
        backend.textures.set('front', { width: 1, height: 1, format: 'rgba32f', handle: 'current' })
        let reads = 0
        backend.gl = {
            getParameter() { return null },
            createFramebuffer() { return {} },
            checkFramebufferStatus() { return 1 },
            FRAMEBUFFER_COMPLETE: 1, NO_ERROR: 0, FLOAT: 2,
            getError() { return 0 },
            bindFramebuffer() {}, pixelStorei() {}, deleteFramebuffer() {},
            framebufferTexture2D(target, attachment, type, texture) { assert.equal(texture, 'current') },
            readPixels(x, y, width, height, format, type, out) {
                assert.equal(type, 2)
                out.set([-3, 2, ++reads, 1])
            }
        }
        for (const z of [1, 2]) {
            renderer.checkCubemapBudget(tree)
            renderer.beginCubemapExport()
            for (let face = 0; face < 6; face++) {
                await renderer.renderCubemapFace(tree, { elapsed: 0 }, face, 'scene_color')
                const matrix = tree.getMeshNodes()[0].instances[0].worldMatrix
                assert.deepEqual(Array.from(matrix.slice(12, 15)), [-3, 2, z])
            }
            renderer.endCubemapExport()
            assert.equal(reads, z)
        }
        renderer.dispose()
    })

    test('volume atlas slices advance along Z and bad strides reject without replacing the last frame', async () => {
        const tree = live('layout: "volume", source: vol2, channel: "a"')
        const field = { width: 2, height: 4, data: new Uint8Array(32) }
        field.data[19] = 255
        const [sample] = await draw(tree, field)
        assert.deepEqual(Array.from(sample.worldMatrix.slice(12, 15)), [-0.25, -0.25, 0.25])
        await assert.rejects(draw(tree, { ...field, height: 3 }), /cubic volume/)
        assert.equal(tree.getMeshNodes()[0].instances[0], sample)
    })

    test('live scatter rejects extra rows and malformed matrices before replacing the committed instances', async () => {
        const tree = live('layout: "points", source: xyz0, space: "world", count: 1')
        const field = { width: 1, height: 1, data: new Float32Array([0, 0, 0, 1]) }
        const frame = await tree.readScatterFrame({ readScatterSurface: async () => field })
        tree.expandReplicatedInstances(0, frame)
        const mesh = tree.getMeshNodes()[0]
        const published = mesh.instances
        const [rows] = frame.samples.values()
        rows.push({ ...rows[0], ordinal: 1 })
        assert.throws(() => tree.expandReplicatedInstances(0, frame), /scatter.*count/i)
        assert.equal(mesh.instances, published)
        rows.pop()
        const original = rows[0]
        const sparse = Array.from(original.worldMatrix)
        delete sparse[0]
        Object.setPrototypeOf(sparse, Object.assign(Object.create(Array.prototype), { 0: 1 }))
        for (const worldMatrix of [new Float32Array([2]), sparse]) {
            rows[0] = { ...original, worldMatrix }
            assert.throws(() => tree.expandReplicatedInstances(0, frame), { code: 'ERR_SCENE_INSTANCE_TRANSFORM' })
            assert.equal(mesh.instances, published)
        }
        rows[0] = original
        tree.expandReplicatedInstances(0, frame)
        assert.equal(mesh.instances.length, 1)
    })

    test('particle slot paths survive recycling and world positions ignore the outer group', async () => {
        const tree = scene('search synth\nscene(group(pos: [7,0,0], scatter(layout: "points", source: xyz0, space: "world", count: 2, mesh("box", pos: [0,1,0])))).write(o0)')
        const data = new Float32Array([-3, 4, 1, 1, 2, 1, 0, 0, 3, 2, 1, 1])
        const field = { width: 3, height: 1, data }
        const records = await draw(tree, field)
        assert.equal(records.length, 1)
        assert.deepEqual(records[0].indexPath, [0])
        assert.deepEqual(Array.from(records[0].worldMatrix.slice(12, 15)), [-3, 5, 1])
        await draw(tree, field)
        data[3] = 0
        data[7] = 1
        const [next] = await draw(tree, field)
        assert.deepEqual(next.indexPath, [1])
        assert.deepEqual(Array.from(next.worldMatrix.slice(12, 15)), [2, 2, 0])
        assert.deepEqual(Array.from(data.slice(4, 8)), [2, 1, 0, 1])
    })

    test('source classes, producer order, readback bounds and layout options are checked', async () => {
        for (const args of ['layout: "mask"', 'layout: "points", source: o0', 'layout: "height", source: xyz1',
            'layout: "volume", source: vol8', 'layout: "mask", source: o1, threshold: -1',
            'layout: "points", source: xyz1, space: "invalid"', 'layout: "grid", source: o1']) {
            assert.throws(() => live(args), /scatter|weight|particle|scalar/i)
        }
        const pipeline = Object.create(Pipeline.prototype)
        pipeline.surfaces = new Map([['o2', { read: 'front', write: 'back' }]])
        pipeline.backend = { textures: new Map([['front', { width: 1025, height: 1024 }]]) }
        await assert.rejects(live('layout: "mask", source: o2').readScatterFrame(pipeline), /cell budget/)
        const consumer = 'scene(scatter(layout: "mask", source: o1, mesh("box"))).write(o0)'
        const producer = 'gradient().write(o1)'
        const warnings = lines => compile(['search synth', ...lines].join('\n')).diagnostics.filter(d => d.code === 'S015')
        assert.equal(warnings([consumer, producer]).length, 1)
        assert.equal(warnings([producer, consumer]).length, 0)
    })

    test('grid places each template as a unit, ring uses degrees and nested copies respect the binder', () => {
        const [boxes, sprites] = expand(scene(fixture('grid')))
        assert.deepEqual(positions(boxes), [[-1, -1, 0], [1, -1, 0], [-1, 1, 0], [1, 1, 0]])
        assert.deepEqual(positions(sprites), positions(boxes).map(([x, y]) => [x, y, 1]))
        const [ring] = expand(scene(fixture('ring')))
        assert.deepEqual(positions(ring).map(v => v.map(n => Math.round(n) || 0)),
            [[0, 2, 0], [-2, 0, 0], [0, -2, 0], [2, 0, 0]])
        const [nested] = expand(scene('search synth\nscene(iterate(scatter: 2, scatter(count: 2, mesh("box", pos: [0, scatter.index, 0])))).write(o0)'))
        assert.deepEqual(positions(nested), [[-0.25, 0, 0], [0.25, 0, 0], [-0.25, 1, 0], [0.25, 1, 0]])
    })

    test('static layouts replay by program seed, occurrence and independent appearance channels', () => {
        for (const options of [
            'layout: "cloud"', 'layout: "clusters", clusters: 2', 'layout: "box"',
            'layout: "spiral", pitch: 1', 'layout: "sphere"', 'layout: "shell", thickness: 0.1',
            'layout: "path", points: [[0, 0, 0], [3, 0, 0]]',
            'layout: "mesh", positions: [0, 0, 0, 1, 0, 0, 0, 1, 0]'
        ]) {
            const tree = scene('search synth\nscene(scatter(' + options + ', count: 4, mesh("box"))).write(o0)')
            const first = expand(tree)
            assert.equal(first[0].length, 4)
            assert.deepEqual(expand(tree), first)
            assert.ok(new Set(positions(first[0]).map(p => p.join())).size > 1, options)
        }
        const cloud = (seed, extra = '') => {
            const node = 'scatter(layout: "cloud", count: 3, scaleVariation: 0.5, rotationVariation: 30, ' + extra + 'sprite())'
            return expand(scene('search synth\nseed ' + seed + '\nscene(' + node + ', ' + node + ').write(o0)'))
        }
        const [a, b] = cloud(42)
        assert.notDeepEqual(positions(a), positions(b))
        assert.notDeepEqual(positions(a), positions(cloud(43)[0]))
        assert.deepEqual(a, cloud(43, 'seed: 42, ')[0])
        for (const key of ['rotationSeed', 'appearanceSeed']) {
            const [changed] = cloud(42, key + ': 123, ')
            assert.deepEqual(positions(a), positions(changed))
            assert.notDeepEqual(a, changed)
        }
    })

    for (const lang of ['glsl', 'wgsl']) {
        test(lang + ' batches the ring as two-sided additive billboards with inherited material', async () => {
            const backend = createMockBackend(lang)
            if (lang === 'wgsl') backend.device = {}
            backend.executePass = pass => backend.passes.push(pass)
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(64, 64)
            await renderer.render(scene(fixture('ring')), { elapsed: 0 }, 'scene_color')
            const draws = backend.passes.filter(p => p.drawMode === 'triangles')
            assert.equal(draws.length, 1)
            assert.match(draws[0].program, /^scene_forward_/)
            assert.equal(draws[0].instanceCount, 4)
            assert.equal(draws[0].cullMode, 'none')
            assert.deepEqual(draws[0].blend, ['ONE', 'ONE'])
            renderer.dispose()
        })
    }
})

describe('Non-solid scene geometry', () => {
    const fixture = name => readFileSync(new URL('./fixtures/scene-composition/non-solid-' + name + '.dsl', import.meta.url), 'utf8')
    const scene = source => SceneTree.fromIR(compileScene(compile(source)))

    for (const lang of ['glsl', 'wgsl']) {
        test(lang + ' reuses opaque and forward passes for two-sided quads, paths and wire edges', async () => {
            const backend = createMockBackend(lang)
            if (lang === 'wgsl') backend.device = {}
            backend.executePass = pass => backend.passes.push(pass)
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(64, 64)
            const draw = async tree => {
                backend.passes.length = 0
                await renderer.render(tree, { elapsed: 0 }, 'scene_color')
                const draws = backend.passes.filter(p => p.drawMode === 'triangles')
                assert.equal(draws.length, 2)
                assert.equal(draws[0].program, 'scene_mesh_gbuf')
                assert.match(draws[1].program, /^scene_forward_/)
                assert.ok(draws.every(p => p.cullMode === 'none'))
                return draws
            }

            const quads = scene(fixture('billboard'))
            const original = quads.getMeshNodes()[0].getWorldMatrix().slice()
            const [sprite, billboard] = await draw(quads)
            assert.equal(sprite.count, 6)
            assert.equal(billboard.count, 6)
            assert.equal(billboard.inputs.u_albedoTexture, 'global_o1')
            const model = billboard.uniforms.u_modelMatrix
            assert.ok(Math.abs(model[8] - 1) < 1e-6, 'local +Z faces the camera on +X')
            assert.deepEqual(Array.from(model.slice(12, 15)), [0, 0, 1])
            assert.deepEqual(quads.getMeshNodes()[0].getWorldMatrix(), original)
            const [line, ribbon] = await draw(scene(fixture('ribbon')))
            assert.equal(line.count, 18)
            assert.equal(ribbon.count, 12)
            assert.deepEqual(ribbon.blend, ['ONE', 'ONE'])
            const [box, planes] = await draw(scene(fixture('wireframe')))
            assert.equal(box.count, 18 * 6, 'the triangulated cube includes its face diagonals')
            assert.equal(planes.count, 5 * 6)
            assert.equal(planes.instanceCount, 2)
            renderer.dispose()
            assert.equal(backend.textures.size, 0)
            assert.equal(backend.programs.size, 0)
        })
    }

    test('billboard copies change their basis with the view without moving or rewriting their transforms', () => {
        const backend = createMockBackend()
        const uploads = []
        backend.uploadDataTexture = (_, data) => uploads.push(data.slice())
        const renderer = new MeshRenderer(backend)
        const tree = scene('search synth\nscene(iterate(i: 2, billboard(pos: [i.index, 1, 0]))).write(o0)')
        tree.expandReplicatedInstances()
        const nodes = tree.getMeshNodes()
        const before = nodes[0].instances[1].worldMatrix.slice()
        for (const position of [[4, 0, 0], [0, 0, 4]]) {
            const camera = new CameraNode({ position, target: [0, 0, 0] })
            const [pass] = renderer.buildMeshPasses(nodes, tree.materials, camera, 64, 64)
            assert.equal(pass.cullMode, 'none')
            assert.equal(pass.instanceCount, 2)
        }
        assert.equal(uploads.length, 2)
        assert.ok(Math.abs(uploads[0][8] - 1) < 1e-6)
        assert.ok(Math.abs(uploads[1][10] - 1) < 1e-6)
        for (const data of uploads) assert.equal(data[INSTANCE_FLOATS_PER_RECORD + 12], 1)
        assert.deepEqual(nodes[0].instances[1].worldMatrix, before)
        renderer.dispose()
    })

    test('wire edges do not turn into a filled GI body or area light', () => {
        const compiled = compile('search synth\nscene(gi(mode: "world"), mesh("box").wireframe(width: 0.1).material(solid().emit())).write(o0)')
        const tree = SceneTree.fromIR(compileScene(compiled))
        assert.match(compiled.diagnostics.find(d => d.code === 'S018').message, /non-solid geometry/)
        const nodes = tree.getMeshNodes()
        assert.equal(new WorldBodies().collect(nodes).count, 0)
        assert.equal(new EmitterSet().collect(nodes, tree.materials, [0, 0, 0]).count, 0)
    })

    test('wireframe cache distinguishes the loaded generation, filled mesh and stroke width', async () => {
        const { renderer } = meshLoader()
        await loadSceneTriangles(renderer)
        const ir = compileScene(compile('search synth\nscene(mesh(mesh0), mesh(mesh0).wireframe(width: 0.1), mesh(mesh0).wireframe(width: 0.2)).write(o0)'))
        const meshes = new MeshRenderer(renderer._pipeline.backend)
        const handles = () => SceneTree.fromIR(ir, renderer._meshCache).getMeshNodes().map(n => meshes.getGeometry(n.meshType, n.meshParams))
        const [solid, narrow, wide] = handles()
        assert.deepEqual([solid.vertexCount, narrow.vertexCount, wide.vertexCount], [3, 18, 18])
        assert.notEqual(narrow, wide)
        assert.equal(handles()[1], narrow)
        await loadSceneTriangles(renderer)
        assert.notEqual(handles()[1], narrow)
        meshes.dispose()
    })
})

describe('Forward scene transparency', () => {
    for (const lang of ['glsl', 'wgsl']) {
        test(lang + ' draws transparent surfaces and copies in order between reflections and present', async () => {
            const backend = createMockBackend(lang)
            if (lang === 'wgsl') backend.device = {}
            backend.uploadDataTexture = id => backend.textures.set(id, {})
            backend.executePass = pass => backend.passes.push(pass)
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(64, 64)
            const tree = SceneTree.fromIR(compileScene(compile(`search synth
scene(
  reflectionProbe: [0, 0, 0], reflectionProbeSize: 32,
  fog(mode: "exp2", density: 0.15),
  iterate(k: 2, mesh("sphere", pos: [k.index, 0, 0])),
  mesh("plane").material(solid().blend(opacity: osc(type: saw))),
  iterate(i: 3, mesh("box", pos: [i.index, 0, 0]).material(surface(o1).blend(mode: "add", opacity: i.pos))),
  mesh("sphere").material(solid().blend())
).write(o0)`)))
            evaluateBindings(collectBindings(tree), 0.5)
            await renderer.render(tree, { elapsed: 0.5 }, 'scene_color')
            const passes = backend.passes
            const forward = passes.filter(p => p.program.startsWith('scene_forward_'))
            assert.deepEqual(forward.map(p => p.uniforms.u_opacity), [0.5, 0, 0.5, 1, 1])
            assert.deepEqual(passes.slice(-6, -1), forward)
            assert.equal(passes.at(-7).outputs.color, 'scene_reflect_color')
            assert.equal(passes.at(-1).inputs.u_texture, 'scene_reflect_color')
            for (const pass of forward) {
                assert.equal(pass.uniforms.u_fogDensity, 0.15)
                assert.equal(pass.clear, false)
                assert.equal(pass.depthWrite, false)
                assert.equal(pass.inputs.u_depth, 'scene_gbuf_depth')
                assert.deepEqual(pass.outputs, { color: 'scene_reflect_color' })
                assert.equal(pass.drawBuffers, 1)
                assert.ok(backend.programs.has(pass.program))
            }
            assert.deepEqual(forward[0].blend, ['ONE', 'ONE_MINUS_SRC_ALPHA'])
            assert.deepEqual(forward[1].blend, ['ONE', 'ONE'])
            assert.equal(forward[1].inputs.u_albedoTexture, 'global_o1')
            const opaque = passes.find(p => p.instanceCount === 2)
            assert.ok(opaque.inputs.u_instanceData)
            assert.notEqual(opaque.inputs.u_instanceData, forward[1].inputs.u_instanceData)
            assert.ok(passes.slice(0, -6).every(p => !p.inputs?.u_albedoTexture?.endsWith('_o1')))
            renderer.dispose()
            assert.equal(backend.textures.size, 0)
            assert.equal(backend.programs.size, 0)
        })
    }

    test('a transparent-only view clears opaque depth and loads the lit target', async () => {
        const backend = createMockBackend()
        const clears = []
        backend.clearTexture = id => clears.push(id)
        backend.executePass = pass => backend.passes.push(pass)
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(64, 64)
        const tree = SceneTree.fromIR(compileScene(compile(
            'search synth\nscene(reflections: 0, mesh("box").material(solid().blend())).write(o0)'
        )))
        await renderer.render(tree, { elapsed: 0 }, 'scene_color')
        assert.ok(clears.includes('scene_gbuf_depth'))
        assert.deepEqual(backend.passes.at(-2).outputs, { color: 'scene_lit_color' })
        assert.equal(backend.passes.at(-2).uniforms.u_opacity, 1)
        assert.equal(backend.passes.at(-1).inputs.u_texture, 'scene_lit_color')
        renderer.dispose()
    })

    test('WebGPU forward and depth-writing draws use separate pipelines', () => {
        const backend = Object.create(WebGPUBackend.prototype)
        backend._makeRenderPipeline = (program, key, spec) => program.pipelineCache.set(key, spec)
        const program = { pipelineCache: new Map(), vertexModule: {}, fragmentModule: {} }
        const options = { format: 'rgba16float', cullMode: 'front', blend: ['ONE', 'ONE'] }
        const opaque = backend.resolve3DRenderPipeline(program, options)
        const forward = backend.resolve3DRenderPipeline(program, { ...options, depthWrite: false })
        assert.equal(opaque.depthStencil.depthWriteEnabled, true)
        assert.equal(forward.depthStencil, undefined)
        for (const cullMode of ['back', 'front', 'none']) {
            for (const depthWrite of [true, false]) {
                const { primitive } = backend.resolve3DRenderPipeline(program, { ...options, depthWrite, cullMode })
                assert.equal(primitive.cullMode, cullMode)
                if (cullMode !== 'none') assert.equal(primitive.frontFace, depthWrite ? 'cw' : 'ccw')
            }
        }
        assert.equal(forward.fragment.targets[0].blend.color.dstFactor, 'one')
    })
})

function createMockBackend(lang = 'glsl') {
    const textures = new Map()
    const cubeTextures = new Map()
    const programs = new Map()
    const passes = []
    return {
        type: lang === 'wgsl' ? 'webgpu' : 'webgl2',
        getName: () => (lang === 'wgsl' ? 'WebGPU' : 'WebGL2'),
        textures,
        cubeTextures,
        programs,
        passes,
        createTexture(id, spec) { textures.set(id, spec) },
        destroyTexture(id) {
            textures.delete(id)
            cubeTextures.delete(id)
        },
        createCubeTexture(id, spec) { cubeTextures.set(id, spec) },
        destroyCubeTexture(id) { cubeTextures.delete(id) },
        async compileProgram(id, spec) {
            // An object of its own for each compile, as a real backend has.
            const program = { ...spec }
            programs.set(id, program)
            return program
        },
        releaseProgram() {},
        destroyProgram(id) { programs.delete(id) },
        uploadMeshData(meshId) {
            for (const suffix of ['positions', 'normals', 'uvs']) {
                textures.set(`global_${meshId}_${suffix}`, { handle: meshId })
            }
            return { success: true }
        },
        uploadTextureData() {},
        copyTexture() {},
        generateSceneSpecularMipmaps() {},
        beginFrame() {},
        endFrame() {},
        abortFrame() {},
        executePasses: Backend.prototype.executePasses,
        executePass(pass) {
            passes.push({
                id: pass.id,
                program: pass.program,
                uniforms: { ...pass.uniforms }
            })
        },
        clearTexture() {}
    }
}

function stubInstancingBackend(type = 'webgl2') {
    return {
        type,
        device: type === 'webgpu' ? {} : null,
        passes: [],
        textures: new Map(),
        programs: new Map(),
        releasedPrograms: [],
        dataUploads: [],
        meshUploads: [],
        destroyedTextures: [],
        clearedTextures: [],
        frames: 0,
        framesEnded: 0,
        createTexture(id, spec) { this.textures.set(id, { handle: id, ...spec }) },
        createCubeTexture(id, spec) { this.textures.set(id, { handle: id, cube: true, ...spec }) },
        destroyCubeTexture(id) { this.textures.delete(id) },
        clearTexture(id) { this.clearedTextures.push(id) },
        generateSceneSpecularMipmaps() {},
        async compileProgram(id, spec) { this.programs.set(id, { id, spec }) },
        releaseProgram(program) { this.releasedPrograms.push(program.id) },
        executePasses: Backend.prototype.executePasses,
        executePass(pass) { this.passes.push(pass) },
        beginFrame() { this.frames++ },
        endFrame() { this.framesEnded++ },
        uploadMeshData(meshId, posData, normData, uvData, w, h, count) {
            this.meshUploads.push({ meshId, w, h, count })
            for (const suffix of ['positions', 'normals', 'uvs']) {
                this.textures.set(`global_${meshId}_${suffix}`, {
                    handle: `${meshId}_${suffix}`,
                    width: w,
                    height: h,
                    format: suffix === 'uvs' ? 'rgba16f' : 'rgba32f'
                })
            }
            return { success: true, vertexCount: count }
        },
        uploadDataTexture(id, data, width, height) {
            this.dataUploads.push({ id, width, height, length: data.length, byteLength: data.byteLength })
            this.textures.set(id, {
                handle: id,
                width,
                height,
                format: 'rgba32f',
                byteLength: width * height * 16
            })
        },
        destroyTexture(id) {
            this.destroyedTextures.push(id)
            this.textures.delete(id)
        }
    }
}

function mockCamera() {
    return {
        getViewMatrix: () => mat4.create(),
        getProjectionMatrix: () => mat4.create(),
        _position: [0, 0, 5]
    }
}

describe('W26 P1-4 fog() renderer uniforms, shaders, and resource lifecycle', () => {
    test('deferred lighting GLSL and WGSL shaders declare fog uniforms and u_probeCapture guard', () => {
        const cfg = new GBufferConfig(128, 128)
        const glsl = cfg.getDeferredLightingShader('glsl', 1)
        const wgsl = cfg.getDeferredLightingShader('wgsl', 1)

        for (const sym of [
            'u_fogMode', 'u_fogDistanceMode', 'u_fogColor',
            'u_fogNear', 'u_fogFar', 'u_fogDensity', 'u_viewMatrix', 'u_probeCapture'
        ]) {
            assert.ok(glsl.includes(sym), `GLSL lighting shader missing ${sym}`)
            assert.ok(wgsl.includes(sym), `WGSL lighting shader missing ${sym}`)
        }
        assert.match(glsl, /u_fogMode\s*>\s*0\.5\s*&&\s*u_probeCapture\s*<=\s*0\.5/)
        assert.match(wgsl, /scene\.u_fogMode\s*>\s*0\.5\s*&&\s*scene\.u_probeCapture\s*<=\s*0\.5/)
    })

    test('SceneRenderer populates fog uniforms for main pass, disables fog during probe capture and when absent', async () => {
        const backend = createMockBackend('glsl')
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(128, 128)

        const fogDsl = `
search synth
scene(
  reflectionProbe: [0, 0, 0],
  reflectionProbeSize: 32,
  camera(pos: [0, 0, 5], target: [0, 0, 0]),
  fog(mode: "exp2", distance: "planeAbs", color: [0.3, 0.4, 0.5], density: 0.15),
  mesh("sphere", pos: [0, 0, 0])
).write(o0)
render(o0)
`
        const fogTree = SceneTree.fromIR(compileScene(compile(fogDsl)))
        await renderer.render(fogTree, { elapsed: 0 }, 'scene_color')

        const probePasses = backend.passes.filter(p => p.uniforms.u_probeCapture > 0.5)
        const mainPass = backend.passes.find(p => p.id === 'scene_lighting' && p.uniforms.u_probeCapture <= 0.5)
        assert.equal(probePasses.length, 6, 'all 6 reflection probe faces captured')
        for (const pp of probePasses) {
            assert.equal(pp.uniforms.u_fogMode, FOG_MODE_CODE.none, 'probe capture must disable fog')
            assert.equal(pp.uniforms.u_probeCapture, 1)
        }
        assert.ok(mainPass, 'main lighting pass executed')
        assert.equal(mainPass.uniforms.u_fogMode, FOG_MODE_CODE.exp2)
        assert.equal(mainPass.uniforms.u_fogDistanceMode, FOG_DISTANCE_CODE.planeAbs)
        assert.deepEqual(Array.from(mainPass.uniforms.u_fogColor), [0.3, 0.4, 0.5])
        assert.equal(mainPass.uniforms.u_fogDensity, 0.15)
        assert.equal(mainPass.uniforms.u_probeCapture, 0)
        assert.equal(mainPass.uniforms.u_viewMatrix.length, 16)

        // Scene without fog resets u_fogMode to none
        backend.passes.length = 0
        const plainTree = SceneTree.fromIR(compileScene(compile('search synth\nscene(mesh("sphere")).write(o0)\nrender(o0)')))
        await renderer.render(plainTree, { elapsed: 0 }, 'scene_color')
        const plainPass = backend.passes.find(p => p.id === 'scene_lighting' && p.uniforms.u_probeCapture <= 0.5)
        assert.equal(plainPass.uniforms.u_fogMode, FOG_MODE_CODE.none)

        renderer.dispose()
        assert.equal(backend.textures.size, 0, 'all textures destroyed on dispose')
        assert.equal(backend.cubeTextures.size, 0, 'all cube textures destroyed on dispose')
        assert.equal(backend.programs.size, 0, 'all programs destroyed on dispose')
    })

    test('repeated SceneRenderer init/render/dispose cycles with fog return live resources to zero', async () => {
        const backend = createMockBackend('wgsl')
        const tree = SceneTree.fromIR(compileScene(compile(
            'search synth\nscene(fog(mode: "linear", near: 1, far: 10), mesh("box")).write(o0)\nrender(o0)'
        )))
        for (let i = 0; i < 20; i++) {
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(64, 64)
            await renderer.render(tree, { elapsed: i * 0.05 }, 'scene_color')
            renderer.dispose()
            assert.equal(backend.textures.size, 0, `cycle ${i}: textures returned to 0`)
            assert.equal(backend.cubeTextures.size, 0, `cycle ${i}: cubeTextures returned to 0`)
            assert.equal(backend.programs.size, 0, `cycle ${i}: programs returned to 0`)
        }
    })
})

const recording = lang => {
    const backend = createMockBackend(lang)
    if (lang === 'wgsl') backend.device = {}
    backend.uploadDataTexture = (id, data, width, height) => backend.textures.set(id, { width, height, format: 'rgba32f' })
    // The renderer rewrites its uniforms in place, so keep their values.
    const values = uniforms => Object.fromEntries(Object.entries(uniforms).map(([name, value]) => [name, value?.length ? Array.from(value) : value]))
    backend.executePass = ({ id, program, uniforms, inputs, outputs, viewport, clear }) =>
        backend.passes.push({ id, program, uniforms: values(uniforms), inputs: { ...inputs }, outputs: { ...outputs }, viewport: viewport && { ...viewport }, clear })
    return backend
}

describe('scene.gi guide, area lights and resources', () => {
    const scene = (gi, extra = '') => SceneTree.fromIR(compileScene(compile(`search synth
scene(ssao: 0.5, reflections: 0.5, reflectionProbe: [0, 1, 0], ${gi}
  mesh("box", id: "lamp").material(solid(color: [1, 0.5, 0.25]).emit(strength: 4)),
  iterate(i: 3, mesh("sphere", id: "beads").material(solid(color: [1, 1, 1]).emit(strength: i.index))),
  mesh("plane").material(solid(color: [0.5, 0.5, 0.5])).reflector()${extra}).write(o0)
render(o0)`)))
    const giTextures = backend => [...backend.textures.keys()].filter(id => id.startsWith('scene_gi_')).sort()
    const giPrograms = backend => [...backend.programs.keys()].filter(id => /_gi/.test(id)).map(id => id.split('@')[0]).sort()
    const isGi = pass => pass.program.startsWith('scene_lighting_gi')

    test('the guide is lit, gathered and filtered before the lighting that reads it', async () => {
        const backend = recording('glsl')
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(1920, 1080)
        await renderer.render(scene('gi(intensity: 2, radius: 5),'), { elapsed: 0 }, 'scene_color')
        const order = backend.passes.map(pass => pass.id).filter((id, i, all) => id !== all[i - 1])
        const at = id => order.indexOf(id)
        const sequence = ['scene_probe_lighting_face_5', 'scene_gbuf_pass', 'scene_ssao_pass', 'scene_gi_gbuf_pass', 'scene_gi_source',
            'scene_gi_gather_pass', 'scene_gi_filter_near_pass', 'scene_gi_filter_wide_pass', 'scene_planar_lighting', 'scene_lighting', 'scene_ssr_pass']
        assert.ok(sequence.every((id, i) => at(id) >= 0 && (i === 0 || at(id) > at(sequence[i - 1]))), order.join(' '))

        const pass = id => backend.passes.find(entry => entry.id === id)
        const modes = Object.fromEntries(['scene_probe_lighting_face_0', 'scene_gi_source', 'scene_planar_lighting', 'scene_lighting'].map(id => [id, pass(id).uniforms.u_giMode]))
        assert.deepEqual(modes, { scene_probe_lighting_face_0: 0, scene_gi_source: 2, scene_planar_lighting: 0, scene_lighting: 1 })
        for (const id of Object.keys(modes)) assert.ok(isGi(pass(id)), id)
        assert.equal(pass('scene_gi_gather_pass').uniforms.u_giRadius, 5)
        assert.equal(pass('scene_lighting').uniforms.u_giIntensity, 2)
        // The lamp, and the two beads that glow.
        assert.equal(pass('scene_lighting').uniforms.u_giEmitterCount, 3)
        // No pass reads the target it writes.
        for (const entry of backend.passes) {
            assert.ok(!Object.values(entry.inputs).some(id => Object.values(entry.outputs).includes(id)), entry.id)
        }
        const { width, height } = backend.textures.get('scene_gi_light_a')
        assert.deepEqual([width, height], [800, 450])
        renderer.dispose()
    })

    test('the emission of area lights is written below 0, single and as copies, and only with gi()', async () => {
        for (const [gi, sign] of [['gi(),', -1], ['', 1], ['gi(intensity: 0),', 1]]) {
            const backend = recording('glsl')
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(64, 64)
            await renderer.render(scene(gi), { elapsed: 0 }, 'scene_color')
            const emissions = new Set(backend.passes.filter(pass => pass.program === 'scene_mesh_gbuf').map(pass => pass.uniforms.u_emissionStrength))
            assert.deepEqual([...emissions].filter(Boolean), [sign * 4], gi)
            const packed = renderer.meshRenderer._instanceBuffer
            const beads = [0, 1, 2].map(k => packed[k * INSTANCE_FLOATS_PER_RECORD + 35])
            assert.ok(beads.every((v, k) => v === sign * k), `${gi} ${beads}`)
            renderer.dispose()
        }
    })

    test('a scene holds the resources of gi() only while it draws with it', async () => {
        const backend = recording('wgsl')
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(640, 480)
        await renderer.render(scene(''), { elapsed: 0 }, 'scene_color')
        assert.deepEqual([giTextures(backend), giPrograms(backend)], [[], []])
        await renderer.render(scene('gi(intensity: 0),'), { elapsed: 0 }, 'scene_color')
        assert.deepEqual([giTextures(backend), giPrograms(backend)], [[], []])
        assert.ok(!backend.passes.some(isGi))

        const lit = scene('gi(),')
        await renderer.render(lit, { elapsed: 0 }, 'scene_color')
        const held = giTextures(backend)
        assert.deepEqual(giPrograms(backend), ['scene_gi_filter', 'scene_gi_gather', 'scene_gi_mean', 'scene_lighting_gi'])
        const handles = held.map(id => backend.textures.get(id))
        for (let i = 0; i < 5; i++) await renderer.render(lit, { elapsed: i }, 'scene_color')
        const same = held.filter((id, i) => id !== 'scene_gi_emitters' && backend.textures.get(id) !== handles[i])
        assert.deepEqual([giTextures(backend), same], [held, []], 'a repeated frame creates no texture')

        renderer.resize(320, 320)
        await renderer.render(lit, { elapsed: 0 }, 'scene_color')
        assert.deepEqual([giTextures(backend), backend.textures.get('scene_gi_light_a').width], [held, 400])
        await renderer.render(scene(''), { elapsed: 0 }, 'scene_color')
        assert.deepEqual([giTextures(backend), giPrograms(backend)], [[], []], 'a scene without gi() releases them')
        await renderer.render(lit, { elapsed: 0 }, 'scene_color')
        renderer.dispose()
        assert.deepEqual([backend.textures.size, backend.programs.size], [0, 0])
    })

    test('disposal while gi() compiles leaves nothing behind', async () => {
        for (const stopAt of ['scene_lighting', 'scene_lighting_gi', 'scene_gi_gather', 'scene_gi_mean', 'scene_mesh_instanced_gbuf']) {
            const backend = recording('glsl')
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(64, 64)
            const compileProgram = backend.compileProgram.bind(backend)
            backend.compileProgram = async (id, spec) => {
                const program = await compileProgram(id, spec)
                if (id.split('@')[0] === stopAt) renderer.dispose()
                return program
            }
            const request = stopAt === 'scene_lighting' ? '' : 'gi(),'
            await renderer.render(scene(request), { elapsed: 0 }, 'scene_color')
            assert.deepEqual([renderer._initialized, backend.textures.size, [...backend.programs.keys()]], [false, 0, []], stopAt)
        }
    })

    test('a compile that ends after disposal leaves the next programs alone', async () => {
        for (const replaced of [false, true]) {
            const backend = recording('wgsl')
            const first = new SceneRenderer(backend, null)
            await first.initialize(64, 64)
            const compileProgram = backend.compileProgram.bind(backend)
            let resume
            backend.compileProgram = async (id, spec) => {
                if (id.startsWith('scene_gi_gather') && !resume) await new Promise(resolve => { resume = resolve })
                return compileProgram(id, spec)
            }
            const old = first.render(scene('gi(),'), { elapsed: 0 }, 'scene_color')
            while (!resume) await null
            // This one waits for its turn, and is dropped with the first.
            const queued = first.render(scene('gi(), camera(pos: [9, 9, 9]),'), { elapsed: 0 }, 'scene_color')
            first.dispose()
            const renderer = replaced ? new SceneRenderer(backend, null) : first
            await renderer.initialize(64, 64)
            const lit = scene('gi(), camera(pos: [1, 1, 1]),')
            await renderer.render(lit, { elapsed: 0 }, 'scene_color')
            const programs = new Map(backend.programs)
            const drawn = backend.passes.length
            resume()
            await Promise.all([old, queued])
            assert.deepEqual([[...backend.programs], backend.passes.length], [[...programs], drawn])
            assert.deepEqual(renderer.presentedView.position, [1, 1, 1])
            await renderer.render(lit, { elapsed: 0 }, 'scene_color')
            assert.ok(backend.passes.every(pass => programs.has(pass.program)))
            renderer.dispose()
            assert.deepEqual([backend.textures.size, backend.programs.size], [0, 0])
        }
    })

    test('cubemap faces that overlap each keep their own view', async () => {
        const forward = async overlap => {
            const backend = recording('glsl')
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(64, 64)
            const tree = scene('gi(),')
            renderer.beginCubemapExport()
            const faces = [0, 1, 4].map(face => () => renderer.renderCubemapFace(tree, { elapsed: 0 }, face, 'scene_color'))
            if (overlap) await Promise.all(faces.map(draw => draw()))
            else for (const draw of faces) await draw()
            renderer.endCubemapExport()
            const ways = backend.passes.filter(pass => pass.id === 'scene_gi_cube_gather_pass').map(pass => pass.uniforms.u_giForward.slice(0, 3).map(v => Math.round(v) + 0))
            renderer.dispose()
            return ways
        }
        assert.deepEqual(await forward(false), [[1, 0, 0], [-1, 0, 0], [0, 0, 1]])
        assert.deepEqual(await forward(true), await forward(false))
    })

    test('a cubemap face lights a guide in all six directions, its own last', async () => {
        for (const lang of ['glsl', 'wgsl']) {
            const backend = recording(lang)
            const renderer = new SceneRenderer(backend, null)
            assert.equal(renderer._shaderLang, lang)
            await renderer.initialize(256, 256)
            const tree = scene('gi(),')
            await renderer.render(tree, { elapsed: 0 }, 'scene_color')
            const held = [giTextures(backend), giPrograms(backend)]
            assert.ok(held[0].length > 0 && !held.flat().some(id => /cube|keep/.test(id)))

            backend.passes.length = 0
            renderer.beginCubemapExport()
            await renderer.renderCubemapFace(tree, { elapsed: 0 }, 0, 'scene_color')
            const guides = backend.passes.filter(pass => pass.id === 'scene_gi_source').map(pass => pass.uniforms.u_giForward.slice(0, 3).map(v => Math.round(v) + 0))
            assert.deepEqual(guides.at(-1), [1, 0, 0])
            assert.equal(new Set(guides.map(String)).size, 6)
            assert.ok(guides.every(way => Math.abs(way[0]) + Math.abs(way[1]) + Math.abs(way[2]) === 1))
            // Each guide goes to its own place, and the light and the normals to the same one.
            const kept = backend.passes.filter(pass => pass.id.startsWith('scene_gi_keep')).map(({ uniforms, viewport, clear }) => [uniforms.u_giLeft, viewport, clear])
            assert.deepEqual(kept, [0, 1, 2, 3, 4, 5].flatMap(i => Array(2).fill([i * 320, { x: i * 320, y: 0, w: 320, h: 320 }, false])))
            // Each keeps the row order of the target that it is copied from.
            const rows = ['scene_gi_light_a', 'scene_gi_cube_light', 'scene_gi_gbuf_normal_roughness', 'scene_gi_cube_normal'].map(id => backend.textures.get(id).rowOrder)
            assert.deepEqual(rows, lang === 'wgsl' ? ['top-down', 'top-down', undefined, undefined] : Array(4).fill(undefined))
            assert.deepEqual([backend.textures.get('scene_gi_cube_light').width, backend.textures.get('scene_gi_cube_light').height], [1920, 320])
            const order = backend.passes.map(pass => pass.id)
            assert.ok(order.indexOf('scene_gi_cube_gather_pass') > order.lastIndexOf('scene_gi_keep_normal_pass'))
            assert.ok(!order.includes('scene_gi_gather_pass'))
            renderer.endCubemapExport()
            assert.deepEqual(giTextures(backend), held[0], 'the end of an export releases its textures')
            backend.passes.length = 0
            await renderer.render(tree, { elapsed: 0 }, 'scene_color')
            assert.equal(backend.passes.filter(pass => pass.id === 'scene_gi_source').length, 1)
            // Another camera for an ordinary frame does not make it a face.
            backend.passes.length = 0
            renderer.resize(640, 360)
            const camera = new CameraNode({ position: [0, 2, 5], target: [0, 0, 0], fov: 60 })
            await renderer.render(tree, { elapsed: 0 }, 'scene_color', null, camera)
            const [source] = backend.passes.filter(pass => pass.id === 'scene_gi_source')
            assert.ok(backend.passes.some(pass => pass.id === 'scene_gi_gather_pass') && !giTextures(backend).some(id => /cube/.test(id)))
            assert.ok(Math.abs(Math.hypot(...source.uniforms.u_giRight.slice(0, 3)) / Math.hypot(...source.uniforms.u_giUp.slice(0, 3)) - 16 / 9) < 1e-6)
            renderer.dispose()
            assert.deepEqual([backend.textures.size, backend.programs.size], [0, 0])
        }
    })

    test('an export that fails leaves a probe that keeps up', async () => {
        const backend = recording('glsl')
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(64, 64)
        const tree = scene('gi(),')
        const executePass = backend.executePass
        let failed = false
        backend.executePass = pass => {
            if (pass.id === 'scene_gi_cube_gather_pass' && !failed) {
                failed = true
                throw new Error('lost')
            }
            executePass(pass)
        }
        const captures = () => backend.passes.filter(pass => pass.id.startsWith('scene_probe_lighting')).length
        renderer.beginCubemapExport()
        const faces = [0, 1].map(face => renderer.renderCubemapFace(tree, { elapsed: 0 }, face, 'scene_color'))
        await assert.rejects(Promise.all(faces), /lost/)
        renderer.endCubemapExport()
        await Promise.allSettled(faces)
        assert.ok(!giTextures(backend).some(id => /cube/.test(id)), 'a late face leaves no texture')
        const before = captures()
        await renderer.render(tree, { elapsed: 0 }, 'scene_color')
        assert.ok(captures() > before, 'the probe must draw again')
        // The next export draws the probe once for its first face.
        const start = captures()
        renderer.beginCubemapExport()
        for (const face of [0, 1, 2]) await renderer.renderCubemapFace(tree, { elapsed: 0 }, face, 'scene_color')
        renderer.endCubemapExport()
        assert.equal(captures() - start, 6)
        renderer.dispose()
    })

    test('an export that follows a failed one at once shows its own scene in the probe', async () => {
        const backend = recording('glsl')
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(64, 64)
        const [a, b] = [scene('gi(),'), scene('gi(),', ', mesh("sphere").material(solid().emit(strength: 1))')]
        const executePass = backend.executePass
        backend.executePass = pass => {
            if (pass.id !== 'scene_gi_cube_gather_pass') return executePass(pass)
            backend.executePass = executePass
            throw new Error('lost')
        }
        renderer.beginCubemapExport()
        const late = [0, 1].map(face => renderer.renderCubemapFace(a, { elapsed: 0 }, face, 'scene_color'))
        await assert.rejects(Promise.all(late), /lost/)
        renderer.endCubemapExport()
        renderer.beginCubemapExport()
        for (const face of [0, 1, 2]) await renderer.renderCubemapFace(b, { elapsed: 0 }, face, 'scene_color')
        renderer.endCubemapExport()
        await Promise.allSettled(late)
        const counts = backend.passes.filter(pass => pass.id.startsWith('scene_probe_lighting')).map(pass => pass.uniforms.u_giEmitterCount)
        assert.deepEqual(counts.slice(-6), [4, 4, 4, 4, 4, 4])
        renderer.dispose()
    })

    test('renders that overlap each draw their own scene', async () => {
        const backend = recording('glsl')
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(64, 64)
        const counts = []
        const compileProgram = backend.compileProgram.bind(backend)
        backend.compileProgram = async (id, spec) => {
            if (id.startsWith('scene_lighting')) counts.push([id.split('@')[0], Number(/NUM_LIGHTS (\d+)/.exec(spec.fragment)[1])])
            return compileProgram(id, spec)
        }
        const LIGHT = 'light(type: "directional", dir: [0, -1, 0]),'
        const scenes = [scene(`gi(), ${LIGHT}`), scene(LIGHT), scene(`gi(), ${LIGHT} ${LIGHT} camera(pos: [0, 7, 9]),`)]
        await Promise.all(scenes.map((tree, i) => renderer.render(tree, { elapsed: i }, 'scene_color')))
        const lit = backend.passes.filter(pass => pass.id === 'scene_lighting')
        assert.deepEqual(lit.map(isGi), [true, false, true])
        assert.deepEqual(lit.map(pass => [...pass.uniforms.u_cameraPos]), [[0, 0, 5], [0, 0, 5], [0, 7, 9]])
        assert.deepEqual(counts, [['scene_lighting_gi', 1], ['scene_lighting', 1], ['scene_lighting_gi', 2]])
        renderer.dispose()
    })

    test('a resize while gi() compiles reaches the frame that waits', async () => {
        const backend = recording('glsl')
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(640, 480)
        const compileProgram = backend.compileProgram.bind(backend)
        backend.compileProgram = async (id, spec) => {
            const program = await compileProgram(id, spec)
            if (id.startsWith('scene_gi_mean')) renderer.resize(1000, 200)
            return program
        }
        await renderer.render(scene('gi(),'), { elapsed: 0 }, 'scene_color')
        const { width, height } = backend.textures.get('scene_gi_light_a')
        assert.deepEqual([width, height], [1250, 250])
        assert.deepEqual([renderer._frameState.screenWidth, renderer._frameState.screenHeight, renderer.presentedView.aspect], [1000, 200, 5])
        renderer.dispose()
    })

    test('the reflection probe keeps no face from before gi() started or ended', async () => {
        const backend = recording('glsl')
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(64, 64)
        const tree = scene('')
        const faces = async (gi, targetTree = tree) => {
            if (targetTree === tree) tree.gi = gi ? scene(gi).gi : null
            backend.passes.length = 0
            await renderer.render(targetTree, { elapsed: 0 }, 'scene_color')
            const lit = backend.passes.filter(pass => pass.id.startsWith('scene_probe_lighting'))
            return [lit.length, lit.every(isGi)]
        }
        const drawn = []
        for (const gi of ['', 'gi(),', 'gi(intensity: 2),', 'gi(intensity: 0),', '', 'gi(),']) drawn.push(await faces(gi))
        assert.deepEqual(drawn, [[6, false], [6, true], [1, true], [6, false], [1, false], [6, true]])
        // A different tree with the same GI state refreshes all six faces rather than reusing the prior tree's probe.
        assert.deepEqual(await faces('gi(),', scene('gi(),')), [6, true])
        renderer.dispose()
    })
})

describe('scene.gi world light: its passes and resources', () => {
    const SUN = (x = 0.3, shadow = true) => `light(type: "directional", dir: [${x}, -1, 0.2], intensity: 2, shadow: ${shadow}),`
    const scene = (mode, { sun = SUN(), camera = '', things = '', gi = 'radius: 5' } = {}) => SceneTree.fromIR(compileScene(compile(`search synth
scene(ssao: 0, reflections: 0, ${sun} ${camera} ${mode ? `gi(mode: "${mode}", ${gi}),` : ''}
  mesh("box", id: "lamp").material(solid(color: [1, 0.5, 0.25]).emit(strength: 4)),
  iterate(i: 3, mesh("sphere", id: "beads", pos: [i.index, 2, 0]).material(solid(color: [1, 1, 1]))),
  mesh("box", id: "floor", size: [9, 0.1, 9], pos: [0, -1, 0]).material(solid(color: [0.5, 0.5, 0.5]))${things}).write(o0)
render(o0)`)))
    const open = async (lang, width = 1920, height = 1080) => {
        const backend = recording(lang)
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(width, height)
        const draw = async (tree, camera = null) => {
            backend.passes.length = 0
            await renderer.render(tree, { elapsed: 0 }, 'scene_color', null, camera)
            return backend.passes.map(pass => pass.id).filter((id, i, all) => id !== all[i - 1])
        }
        return { backend, renderer, draw }
    }
    const held = backend => [backend.textures, backend.programs].map(map => [...map.keys()].filter(id => /_gi_|_gi@|_world_/.test(id)).map(id => id.split('@')[0]).sort())
    const RAYS = ['scene_world_trace_pass', 'scene_world_lighting']

    test('the rays run and are lit after the guide, and the light goes through the filters of gi()', async () => {
        for (const lang of ['glsl', 'wgsl']) {
            for (const [mode, after] of [
                ['world', ['scene_world_join_pass', 'scene_world_gather_pass', 'scene_world_spread_pass', 'scene_world_filter_wide_pass']],
                ['full', ['scene_world_join_pass', 'scene_world_gather_pass', 'scene_gi_gather_pass', 'scene_world_spread_pass', 'scene_world_filter_near_pass', 'scene_gi_filter_wide_pass']]
            ]) {
                const { backend, renderer, draw } = await open(lang)
                const order = await draw(scene(mode))
                const guide = mode === 'world' ? 'scene_gi_depth_pass' : 'scene_gi_source'
                assert.deepEqual(order.slice(order.indexOf(guide)), [guide, ...RAYS, ...after, 'scene_lighting', 'scene_tonemap_present'], mode)
                const pass = id => backend.passes.find(entry => entry.id === id)
                for (const entry of backend.passes) {
                    assert.ok(!Object.values(entry.inputs).some(id => Object.values(entry.outputs).includes(id)), `${entry.id} reads its target`)
                    if (/world|_gi_/.test(entry.program)) assert.ok(backend.programs.has(entry.program), entry.program)
                    if (/world/.test(entry.id)) for (const id of Object.values(entry.inputs)) assert.ok(id === 'scene_reflection_probe_fallback' || backend.textures.has(id), `${entry.id} reads ${id}`)
                }
                const lighting = pass('scene_world_lighting').uniforms
                assert.equal(lighting.u_giMode, 2)
                assert.equal(lighting.u_giEmitterCount, 1)
                assert.deepEqual(lighting.u_cameraPos.length, 3)
                const { width, height } = backend.textures.get('scene_world_light')
                assert.deepEqual([width, height, backend.textures.get('scene_world_light_guide').width], [400, 225, 800])
                // The last filter leaves its light where the lighting of the view reads it.
                assert.equal(backend.passes.findLast(entry => /filter_wide/.test(entry.id)).outputs.color, pass('scene_lighting').inputs.u_giLight)
                if (mode === 'full') {
                    const cell = pass('scene_world_gather_pass').uniforms.u_worldFirst[3]
                    assert.ok(cell < 5 && pass('scene_gi_gather_pass').uniforms.u_giRadius === cell, 'the picture reaches as far as a cell')
                    await draw(scene('full', { gi: 'radius: 0.25' }))
                    assert.equal(pass('scene_gi_gather_pass').uniforms.u_giRadius, 0.25)
                }
                renderer.dispose()
                assert.deepEqual([backend.textures.size, backend.programs.size], [0, 0])
            }
        }
    })

    test('the rays of a frame are kept while nothing that they read changes', async () => {
        const { backend, renderer, draw } = await open('glsl', 640, 360)
        const ran = async (tree, camera) => (await draw(tree, camera)).filter(id => RAYS.includes(id)).length
        const tree = scene('world')
        assert.deepEqual([await ran(tree), await ran(tree)], [2, 0])
        // Nor are their patches made again. With a picture they follow what it shows.
        const joins = async tree => (await draw(tree)).filter(id => id === 'scene_world_join_pass').length
        assert.deepEqual([await joins(tree), await joins(scene('world', { sun: SUN(0.7) })), await joins(tree)], [0, 1, 1])
        assert.equal(await ran(tree), 0)
        // A camera changes nothing in them, nor does the size of the picture.
        for (const view of [{ position: [3, 4, 5], fov: 70 }, { position: [-2, 1, 1], fov: 30 }]) {
            assert.equal(await ran(tree, new CameraNode({ target: [0, 0, 0], ...view })), 0)
        }
        renderer.resize(320, 200)
        assert.equal(await ran(tree), 0)
        const changes = {
            'a light': () => { tree.lights[0].intensity = 1.5 },
            'its direction': () => { tree.lights[0].direction = [0.4, -1, 0.2] },
            'a mesh': () => { tree.getMeshNodes()[0].position = [0, 0.5, 0]; tree.updateWorldMatrices() },
            'a colour': () => { tree.materials[tree.getMeshNodes().at(-1).materialId].baseColor[1] = 0.25 },
            'the strength of a lamp': () => { tree.materials[tree.getMeshNodes()[0].materialId].emission = 5 },
            'the ambient light': () => { tree.settings.ambient = 0.4 }
        }
        for (const [name, change] of Object.entries(changes)) {
            change()
            assert.deepEqual([await ran(tree), await ran(tree)], [2, 0], name)
        }
        // Another scene, although it equals this one in every number.
        const [one, other] = [scene('world'), scene('world')]
        for (const it of [one, other]) {
            const boxes = new LoopBoxes()
            it.loopBoxes = () => boxes
        }
        assert.deepEqual([await ran(one), await ran(one), await ran(other), await ran(one)], [2, 0, 2, 2])
        // A frame that fails takes its passes with it, wherever that happens.
        const executePass = backend.executePass
        for (const lost of ['scene_world_trace_pass', 'scene_world_gather_pass', 'scene_tonemap_present']) {
            backend.executePass = pass => {
                if (pass.id === lost) throw new Error('lost')
                executePass(pass)
            }
            one.lights[0].intensity += 0.25
            await assert.rejects(draw(one), /lost/)
            backend.executePass = executePass
            const order = await draw(one)
            assert.deepEqual([...RAYS, 'scene_world_join_pass'].map(id => order.includes(id)), [true, true, true], lost)
            assert.deepEqual([await ran(one), await joins(one)], [0, 0], lost)
        }
        // What can change without a sign here runs in every frame.
        for (const [name, more] of Object.entries({
            'a texture': { things: ', mesh("plane").material(surface(o1))' },
            'an environment': { camera: 'environment(o1),' },
            // So small a one leaves the maps of the sun as they are.
            'the shadow of a volume': { things: ', volume(vol0, pos: [0, 2, 0], scale: [0.2, 0.2, 0.2]).material(solid(color: [1, 1, 1]))' }
        })) {
            const alive = scene('world', more)
            assert.deepEqual([await ran(alive), await ran(alive)], [2, 2], name)
            // Nor does a sign show that it has left.
            const without = scene('world')
            assert.deepEqual([await ran(without), await ran(without)], [2, 0], `without ${name}`)
        }
        // Its bodies are sent once all the same.
        const papered = scene('world', { things: ', mesh("plane").material(surface(o1))' })
        const sent = []
        const upload = backend.uploadDataTexture
        backend.uploadDataTexture = (id, ...rest) => {
            sent.push(id)
            upload(id, ...rest)
        }
        for (let i = 0; i < 3; i++) await draw(papered)
        backend.uploadDataTexture = upload
        assert.deepEqual(['scene_world_bodies', 'scene_world_tree'].map(id => sent.filter(it => it === id).length), [1, 1])
        const calm = scene('world', { sun: SUN(0.3, false), things: ', volume(vol0).material(solid(color: [1, 1, 1]))' })
        assert.deepEqual([await ran(calm), await ran(calm)], [2, 0], 'a volume without a shadow')
        renderer.dispose()
    })

    test('a scene holds the resources of world light only while it draws with it', async () => {
        for (const lang of ['glsl', 'wgsl']) {
            const { backend, renderer, draw } = await open(lang, 640, 480)
            const trees = { screen: scene('screen'), world: scene('world'), full: scene('full'), none: scene('') }
            const seen = {}
            for (const name of ['none', 'screen', 'world', 'full', 'none', 'full', 'world', 'screen', 'none']) {
                await draw(trees[name])
                assert.deepEqual(held(backend), seen[name] ??= held(backend), name)
            }
            assert.deepEqual(seen.none, [[], []])
            assert.ok(!seen.screen.flat().some(id => /world/.test(id)))
            const more = (a, b) => a.map((list, i) => list.filter(id => !b[i].includes(id)))
            assert.deepEqual(more(seen.full, seen.world), [['scene_world_patch_hidden'], ['scene_gi_gather', 'scene_world_join_frame']])
            assert.deepEqual(more(seen.world, seen.full), [[], ['scene_gi_depth', 'scene_world_join_none']])

            // Every pixel of the four targets of a hit takes 32 bytes at most.
            const bytes = { rgba16f: 8, rg32f: 8, r32f: 4 }
            for (const [shadow, most] of [[true, 32], [false, 28]]) {
                await draw(scene('full', { sun: SUN(0.3, shadow) }))
                const formats = ['albedo_metallic', 'normal_inside', 'position_emission', 'depth'].map(name => backend.textures.get(`scene_world_hit_${name}`).format)
                assert.equal(formats.reduce((sum, format) => sum + bytes[format], 0), most)
                const trace = backend.passes.find(pass => pass.id === 'scene_world_trace_pass')
                assert.equal(Object.keys(trace.inputs).some(name => /shadow/.test(name)), shadow, 'the rays read shadow maps only where there are any')
            }

            await draw(trees.full)
            const before = new Map(backend.textures)
            for (let i = 0; i < 5; i++) await draw(trees.full)
            const made = [...backend.textures].filter(([id, texture]) => /_world_/.test(id) && before.get(id) !== texture).map(([id]) => id)
            assert.deepEqual(made, ['scene_world_emitters'], 'a repeated frame creates no texture, and sends no table again')
            renderer.dispose()
            assert.deepEqual([backend.textures.size, backend.programs.size], [0, 0])
        }
    })

    test('a frame with world light asks for the box of the loop, also when a host turns to it while the frame waits', async () => {
        // Its ball flies far in the loop. Here it stands in the middle of the others.
        const wide = new LoopBoxes()
        wide.widen(new WorldBodies().collect(scene('world', { things: ', mesh("sphere", pos: [40, 0, 0]).material(solid(color: [1, 1, 1]))' }).getMeshNodes()))
        const tree = () => {
            const it = scene('screen', { sun: SUN(0.3, false), things: ', mesh("sphere").material(solid(color: [1, 1, 1]))' })
            it.asked = 0
            it.loopBoxes = () => { it.asked++; return wide }
            return it
        }
        const { renderer, draw } = await open('glsl', 64, 64)
        const calm = tree()
        await draw(calm)
        assert.equal(calm.asked, 0, 'the light of the picture has no use for it')
        calm.gi.mode = 'full'
        await draw(calm)
        const { step } = renderer._gi.world.grid
        assert.ok(calm.asked > 0 && step > 1, `${calm.asked} times, a cell is ${step} wide`)
        renderer.dispose()
        // The first frame of a renderer waits for its programs.
        const late = await open('glsl', 64, 64)
        const turned = tree()
        const frame = late.draw(turned)
        turned.gi.mode = 'full'
        await frame
        const first = late.renderer._gi.world.grid.step
        await late.draw(turned)
        assert.deepEqual([first, late.renderer._gi.world.grid.step], [step, step])
        late.renderer.dispose()
    })

    test('a scene that takes the place of another takes over what gi() holds only with the same mode', async () => {
        const { backend, renderer, draw } = await open('glsl', 64, 64)
        await draw(scene('full'))
        const full = held(backend)
        // An edit of a live scene compiles nothing again, also when its strength begins at 0. The lamps go.
        for (const next of [scene('full'), scene('full', { gi: 'intensity: time' }), scene('full', { gi: 'intensity: 0' })]) {
            assert.equal(renderer._gi.emitters.count, 1)
            renderer.releaseGeometry(next)
            assert.deepEqual([held(backend), renderer._gi.emitters.count], [full, 0])
            await draw(scene('full'))
        }
        for (const next of [scene('world'), scene('screen'), scene(''), null]) {
            await draw(scene('full'))
            renderer.releaseGeometry(next)
            assert.deepEqual(held(backend), [[], []], next?.gi?.mode)
        }
        renderer.dispose()
    })

    test('a target of gi() that cannot be created is there again in the next frame', async () => {
        const targets = backend => Object.fromEntries([...backend.textures].filter(([id]) => /_world_(hit|patch|light)|_gi_(gbuf|light)/.test(id)).map(([id, { width, height, format }]) => [id, `${width} ${height} ${format}`]))
        const complete = ({ passes, textures }) => {
            for (const { id, inputs, outputs } of passes) {
                for (const name of [...Object.values(inputs), ...Object.values(outputs)]) assert.ok(!/_gi_|_world_/.test(name) || textures.has(name), `${id} without ${name}`)
            }
        }
        // These two differ in the shadows, in the size of the picture and in that of the grid.
        const views = [
            [[640, 360], scene('full')],
            [[320, 200], scene('full', { sun: SUN(0.3, false), things: ', mesh("sphere", pos: [0, 30, 0]).material(solid(color: [1, 1, 1]))' })]
        ]
        for (const stopAt of ['scene_world_hit_depth', 'scene_world_patch_normal', 'scene_world_light', 'scene_gi_light_a']) for (const next of views) {
            const { backend, renderer, draw } = await open('glsl', ...views[0][0])
            await draw(views[0][1])
            const createTexture = backend.createTexture.bind(backend)
            backend.createTexture = (id, spec) => {
                if (id === stopAt) throw new Error('out of memory')
                return createTexture(id, spec)
            }
            renderer.resize(...views[1][0])
            await assert.rejects(draw(views[1][1]), /out of memory/)
            backend.createTexture = createTexture
            const [size, tree] = next
            renderer.resize(...size)
            const order = await draw(tree)
            assert.ok(RAYS.every(id => order.includes(id)), stopAt)
            complete(backend)
            const fresh = await open('glsl', ...size)
            await fresh.draw(tree)
            assert.deepEqual(targets(backend), targets(fresh.backend), `${stopAt}, then ${size}`)
            for (const it of [renderer, fresh.renderer]) it.dispose()
            assert.deepEqual([backend.textures.size, backend.programs.size], [0, 0])
        }
        // This one comes with the first frame and stays.
        const { backend, renderer, draw } = await open('glsl', 64, 64)
        const papered = scene('world', { things: ', mesh("box").material(surface(o1).emit(strength: 1))' })
        const createTexture = backend.createTexture.bind(backend)
        backend.createTexture = (id, spec) => {
            if (id === 'scene_gi_emitter_means') throw new Error('out of memory')
            return createTexture(id, spec)
        }
        await assert.rejects(draw(papered), /out of memory/)
        backend.createTexture = createTexture
        await draw(papered)
        assert.ok(backend.passes.some(({ outputs }) => outputs.color === 'scene_gi_emitter_means'))
        complete(backend)
        renderer.dispose()
    })

    test('disposal while world light compiles leaves nothing behind', async () => {
        for (const stopAt of ['scene_world_trace', 'scene_world_lighting', 'scene_world_join_frame', 'scene_world_gather', 'scene_world_spread']) {
            const { backend, renderer, draw } = await open('wgsl', 64, 64)
            const compileProgram = backend.compileProgram.bind(backend)
            let stopped = false
            backend.compileProgram = async (id, spec) => {
                const program = await compileProgram(id, spec)
                if (id.split('@')[0] === stopAt) {
                    stopped = true
                    renderer.dispose()
                }
                return program
            }
            await draw(scene('full'))
            assert.deepEqual([stopped, backend.textures.size, [...backend.programs.keys()]], [true, 0, []], stopAt)
        }
    })

    test('a cubemap face draws one guide for world light alone, and six where the picture adds to it', async () => {
        for (const [mode, guides, join] of [['world', 1, 'scene_world_join_none'], ['full', 6, 'scene_world_join_cube']]) {
            const { backend, renderer, draw } = await open('glsl', 128, 128)
            const tree = scene(mode)
            await draw(tree)
            const before = held(backend)
            backend.passes.length = 0
            renderer.beginCubemapExport()
            for (const face of [0, 1, 2]) await renderer.renderCubemapFace(tree, { elapsed: 0 }, face, 'scene_color')
            const count = id => backend.passes.filter(pass => pass.id === id).length
            // World light alone reads no light of its guide, and keeps the patches of the frame before.
            assert.deepEqual([count('scene_gi_source'), count('scene_gi_depth_pass'), count('scene_world_trace_pass'), count('scene_world_join_pass')], mode === 'world' ? [0, 3 * guides, 0, 0] : [3 * guides, 0, 0, 3], mode)
            assert.ok(backend.passes.filter(pass => pass.id === 'scene_world_join_pass').every(pass => pass.program.startsWith(join)), mode)
            renderer.endCubemapExport()
            assert.deepEqual(held(backend)[0], before[0], 'the end of an export releases its textures')
            renderer.dispose()
            assert.deepEqual([backend.textures.size, backend.programs.size], [0, 0])
        }
        // The budget of an export counts these views.
        const { renderer } = await open('glsl', 64, 64)
        const views = ['', 'world', 'full', 'screen'].map(mode => Object.values(renderer._countCubemapViews(scene(mode), scene(mode).getMeshNodes())))
        assert.deepEqual(views, [[2, 2], [3, 3], [8, 3], [8, 3]])
        renderer.dispose()
    })

    test('one hundred cycles of creation, resize, change of mode and disposal leave nothing', async () => {
        const backend = recording('wgsl')
        const trees = ['world', 'full', 'screen', ''].map(mode => scene(mode))
        for (let i = 0; i < 100; i++) {
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(64 + i % 7, 64)
            await renderer.render(trees[i % 4], { elapsed: 0 }, 'scene_color')
            renderer.resize(80, 48 + i % 5)
            await renderer.render(trees[(i + 1) % 4], { elapsed: 0 }, 'scene_color')
            renderer.dispose()
            assert.deepEqual([backend.textures.size, backend.programs.size], [0, 0], `cycle ${i}`)
        }
    })
})

describe('scene.bindings2 scene binding expansion renderer uniforms and lifecycle', () => {
    test('bound ambient updates omitted sky/ground while explicit gray sky stays fixed', async () => {
        const backend = createMockBackend('glsl')
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(64, 64)

        const inheritedDsl = `search synth
scene(
  ambient: osc(type: saw),
  mesh("sphere")
).write(o0)
render(o0)
`
        const inheritedTree = SceneTree.fromIR(compileScene(compile(inheritedDsl)))
        const inheritedBindings = collectBindings(inheritedTree)
        evaluateBindings(inheritedBindings, 0.5)
        await renderer.render(inheritedTree, { elapsed: 0 }, 'scene_color')
        const lightingA = backend.passes.find(p => p.id === 'scene_lighting')
        assert.ok(Math.abs(lightingA.uniforms.u_skyColor[0] - 2.0) < 1e-6, 'omitted sky inherits bound ambient (0.5 * 4 = 2.0)')
        assert.ok(Math.abs(lightingA.uniforms.u_groundColor[0] - 2.0) < 1e-6, 'omitted ground inherits bound ambient')

        backend.passes.length = 0
        const explicitSkyDsl = `search synth
scene(
  ambient: osc(type: saw),
  sky: [0.35, 0.35, 0.35],
  mesh("sphere")
).write(o0)
render(o0)
`
        const explicitTree = SceneTree.fromIR(compileScene(compile(explicitSkyDsl)))
        const explicitBindings = collectBindings(explicitTree)
        evaluateBindings(explicitBindings, 0.5)
        await renderer.render(explicitTree, { elapsed: 0 }, 'scene_color')
        const lightingB = backend.passes.find(p => p.id === 'scene_lighting')
        assert.deepEqual(Array.from(lightingB.uniforms.u_skyColor), [0.35, 0.35, 0.35], 'explicit gray sky stays fixed while ambient changes')
        assert.ok(Math.abs(lightingB.uniforms.u_groundColor[0] - 2.0) < 1e-6, 'omitted ground still inherits ambient')

        renderer.dispose()
        assert.equal(backend.textures.size, 0)
        assert.equal(backend.programs.size, 0)
    })

    test('bound light, material, volume, environment, and scene settings reach GPU pass uniforms and clean up across 20 cycles', async () => {
        const backend = createMockBackend('wgsl')
        const dsl = `search synth, synth3d
noise3d().write3d(vol0, geo0)
gradient().write(o1)
gradient().write(o2)
scene(
  ambient: osc(type: saw),
  exposure: osc(type: saw),
  reflections: osc(type: saw),
  ssao: osc(type: saw),
  ssaoRadius: osc(type: saw),
  background: [osc(type: saw), 0.1, 0.2],
  environment(o2, intensity: osc(type: saw)),
  light(type: "directional", dir: [osc(type: saw, min: 0.6, max: 0.9), -1, 0], color: [osc(type: saw), 0.5, 0.5]),
  volume(vol0, threshold: osc(type: saw)),
  mesh("plane").material(surface(o1, tint: [osc(type: saw), 1, 1], uvScale: [osc(type: saw), 1], uvOffset: [osc(type: saw), 0]).pbr(metallic: osc(type: saw), roughness: osc(type: saw)).emit(strength: osc(type: saw)))
).write(o0)
render(o0)
`
        const ir = compileScene(compile(dsl))
        for (let i = 0; i < 20; i++) {
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(64, 64)
            const tree = SceneTree.fromIR(ir)
            const bindings = collectBindings(tree)
            evaluateBindings(bindings, 0.5)
            backend.passes.length = 0
            await renderer.render(tree, { elapsed: i * 0.05 }, 'scene_color')

            const lighting = backend.passes.find(p => p.id === 'scene_lighting')
            const present = backend.passes.find(p => p.program === 'scene_tonemap_present')
            const volumePass = backend.passes.find(p => p.program === 'scene_volume_gbuf')
            assert.ok(lighting && present && volumePass)
            assert.ok(Math.abs(lighting.uniforms.u_envIntensity - 4.0) < 1e-6)
            assert.ok(Math.abs(present.uniforms.u_exposure - 4.0) < 1e-6)
            assert.ok(Math.abs(volumePass.uniforms.u_threshold - 0.5) < 1e-6)

            renderer.dispose()
            assert.equal(backend.textures.size, 0, `cycle ${i}: textures freed`)
            assert.equal(backend.programs.size, 0, `cycle ${i}: programs freed`)
        }
    })
})

describe('Scene instancing substrate resource contract', () => {
    test('MeshRenderer batches one mesh with two instance records into one instanced geometry draw', () => {
        const backend = stubInstancingBackend('webgl2')
        const renderer = new MeshRenderer(backend)

        const node = {
            id: 'instanced_pair',
            meshType: 'sphere',
            meshParams: { segments: 8 },
            materialId: 'mat_0',
            getWorldMatrix: () => IDENTITY_WORLD,
            instances: [
                {
                    worldMatrix: makeTranslationMatrix(-1.2, 0, 0),
                    baseColor: [0.9, 0.2, 0.2],
                    metallic: 0.1,
                    roughness: 0.4,
                    indexPath: [0]
                },
                {
                    worldMatrix: makeTranslationMatrix(1.2, 0, 0),
                    baseColor: [0.2, 0.4, 0.9],
                    metallic: 0.8,
                    roughness: 0.2,
                    indexPath: [1]
                }
            ]
        }

        const materials = {
            mat_0: { baseColor: [1, 1, 1], pbr: { metallic: 0, roughness: 0.5 } }
        }

        const passes = renderer.buildMeshPasses([node], materials, mockCamera(), 320, 240, {
            albedoFallbackTexture: 'scene_albedo_fallback'
        })

        assert.strictEqual(passes.length, 1, 'two compatible instances must emit one geometry draw')
        assert.strictEqual(passes[0].drawMode, 'triangles', 'instanced pass must use triangle draw mode')
        assert.strictEqual(passes[0].instanceCount, 2, 'geometry draw must carry instanceCount 2')
        assert.strictEqual(passes[0].program, 'scene_mesh_instanced_gbuf', 'instanced pass must target instanced mesh program')
        assert.strictEqual(backend.dataUploads.length, 1, 'instance stream must upload one shared instance texture')

        renderer.dispose()
        assert.strictEqual(backend.textures.size, 0, 'disposal must release geometry and instance textures')
    })

    test('instance counts 1, 2, 257 and 16384 emit one geometry draw and split cleanly past 16384', () => {
        const materials = { mat_0: { baseColor: [0.7, 0.5, 0.3], pbr: { metallic: 0.2, roughness: 0.4 } } }

        for (const count of [1, 2, 257, MAX_INSTANCES_PER_DRAW]) {
            const backend = stubInstancingBackend('webgl2')
            const renderer = new MeshRenderer(backend)
            const instances = new Array(count)
            for (let i = 0; i < count; i++) {
                instances[i] = {
                    worldMatrix: makeTranslationMatrix((i % 64) * 0.2, Math.floor(i / 64) * 0.2, 0),
                    baseColor: [0.8, 0.4, 0.2],
                    indexPath: [i]
                }
            }
            const node = {
                id: `batch_${count}`,
                meshType: 'box',
                meshParams: { size: [0.5, 0.5, 0.5] },
                materialId: 'mat_0',
                getWorldMatrix: () => IDENTITY_WORLD,
                instances
            }
            const passes = renderer.buildMeshPasses([node], materials, mockCamera(), 320, 240, {
                albedoFallbackTexture: 'scene_albedo_fallback'
            })
            assert.strictEqual(passes.length, 1, `count ${count} must emit 1 geometry draw`)
            assert.strictEqual(passes[0].instanceCount, count)
            assert.strictEqual(passes[0].uniforms.u_instanceOffset, 0)
            assert.strictEqual(renderer.lastInstancingStats.drawCount, 1)
            assert.strictEqual(renderer.lastInstancingStats.instanceCount, count)
            assert.strictEqual(renderer.lastInstancingStats.textureId, DEFAULT_INSTANCE_TEXTURE_ID)
            assert.ok(renderer.lastInstancingStats.textureBytes > 0)
            assert.strictEqual(backend.dataUploads.length, 1)
            assert.strictEqual((backend.dataUploads[0].width * 16) % 256, 0)
            renderer.dispose()
            assert.strictEqual(backend.textures.size, 0)
        }

        // Split at 16,385 (16,384 + 1) sharing one growable texture.
        {
            const backend = stubInstancingBackend('webgpu')
            const renderer = new MeshRenderer(backend)
            const count = MAX_INSTANCES_PER_DRAW + 1
            const instances = Array.from({ length: count }, (_, i) => ({
                worldMatrix: makeTranslationMatrix(i * 0.01, 0, 0),
                indexPath: [i]
            }))
            const node = {
                id: 'split_16385',
                meshType: 'box',
                meshParams: { size: [0.2, 0.2, 0.2] },
                materialId: 'mat_0',
                getWorldMatrix: () => IDENTITY_WORLD,
                instances
            }
            const passes = renderer.buildMeshPasses([node], materials, mockCamera(), 320, 240, {
                albedoFallbackTexture: 'scene_albedo_fallback'
            })
            assert.strictEqual(passes.length, 2)
            assert.strictEqual(passes[0].instanceCount, MAX_INSTANCES_PER_DRAW)
            assert.strictEqual(passes[0].uniforms.u_instanceOffset, 0)
            assert.strictEqual(passes[0].clear, true)
            assert.strictEqual(passes[1].instanceCount, 1)
            assert.strictEqual(passes[1].uniforms.u_instanceOffset, MAX_INSTANCES_PER_DRAW)
            assert.strictEqual(passes[1].clear, false)
            assert.strictEqual(backend.dataUploads.length, 1)
            assert.strictEqual(renderer.lastInstancingStats.batchKeyCount, 1)
            renderer.dispose()
            assert.strictEqual(backend.textures.size, 0)
        }

        // Exact scene cap 65,535 splits into 4 draws on one texture.
        {
            const backend = stubInstancingBackend('webgl2')
            const renderer = new MeshRenderer(backend)
            const sharedWorld = makeTranslationMatrix(0, 0, 0)
            const instances = Array.from({ length: MAX_INSTANCES_PER_SCENE }, (_, i) => ({
                worldMatrix: sharedWorld,
                indexPath: [i]
            }))
            const node = {
                id: 'max_scene_instances',
                meshType: 'box',
                meshParams: { size: [0.1, 0.1, 0.1] },
                materialId: 'mat_0',
                getWorldMatrix: () => IDENTITY_WORLD,
                instances
            }
            const passes = renderer.buildMeshPasses([node], materials, mockCamera(), 320, 240)
            assert.deepStrictEqual(passes.map((p) => p.instanceCount), [16384, 16384, 16384, 16383])
            assert.deepStrictEqual(passes.map((p) => p.uniforms.u_instanceOffset), [0, 16384, 32768, 49152])
            assert.strictEqual(backend.dataUploads.length, 1)
            renderer.dispose()
            assert.strictEqual(backend.textures.size, 0)
        }
    })

    test('scene instance, nesting depth, batch-key, and vertex budget caps diagnose before upload and leave prior state intact', () => {
        const backend = stubInstancingBackend('webgl2')
        const renderer = new MeshRenderer(backend)
        const materials = { mat_0: { baseColor: [1, 1, 1], pbr: { metallic: 0, roughness: 0.5 } } }

        const validNode = {
            id: 'prior_valid',
            meshType: 'box',
            meshParams: { size: [0.5, 0.5, 0.5] },
            materialId: 'mat_0',
            getWorldMatrix: () => IDENTITY_WORLD,
            instances: [
                { worldMatrix: makeTranslationMatrix(-1, 0, 0), indexPath: [0] },
                { worldMatrix: makeTranslationMatrix(1, 0, 0), indexPath: [1] }
            ]
        }
        assert.strictEqual(renderer.buildMeshPasses([validNode], materials, mockCamera(), 320, 240).length, 1)
        const baselineTextureCount = backend.textures.size
        const baselineUploads = backend.dataUploads.length
        const baselineStats = { ...renderer.lastInstancingStats }

        // 65,536 across many small sibling groups fails before upload.
        const sharedWorld = makeTranslationMatrix(0, 0, 0)
        const siblingNodes = []
        for (let g = 0; g < 64; g++) {
            const count = g === 63 ? 1025 : 1024
            const list = Array.from({ length: count }, (_, k) => ({ worldMatrix: sharedWorld, indexPath: [k] }))
            siblingNodes.push({
                id: `sib_${g}`,
                meshType: 'sphere',
                meshParams: { segments: 10 },
                materialId: 'mat_0',
                getWorldMatrix: () => IDENTITY_WORLD,
                instances: list
            })
        }
        assert.throws(
            () => renderer.buildMeshPasses(siblingNodes, materials, mockCamera(), 320, 240),
            (err) => err instanceof SceneInstancingError && err.code === 'ERR_SCENE_INSTANCE_LIMIT'
        )
        assert.strictEqual(backend.textures.size, baselineTextureCount)
        assert.strictEqual(backend.dataUploads.length, baselineUploads)
        assert.deepStrictEqual(renderer.lastInstancingStats, baselineStats)

        // Nesting depth 4 passes; depth 5 refuses before upload.
        const depth4Node = {
            id: 'depth_4',
            meshType: 'box',
            meshParams: { size: [0.5, 0.5, 0.5] },
            materialId: 'mat_0',
            getWorldMatrix: () => IDENTITY_WORLD,
            instances: [{ worldMatrix: sharedWorld, indexPath: [0, 1, 2, 3], nestingDepth: MAX_INSTANCE_NESTING_DEPTH }]
        }
        assert.strictEqual(renderer.buildMeshPasses([depth4Node], materials, mockCamera(), 320, 240).length, 1)

        const uploadsAfterDepth4 = backend.dataUploads.length
        const texturesAfterDepth4 = backend.textures.size
        const depth5Node = {
            id: 'depth_5',
            meshType: 'cylinder',
            meshParams: { segments: 12 },
            materialId: 'mat_0',
            getWorldMatrix: () => IDENTITY_WORLD,
            instances: [{ worldMatrix: sharedWorld, indexPath: [0, 1, 2, 3, 4] }]
        }
        assert.throws(
            () => renderer.buildMeshPasses([depth5Node], materials, mockCamera(), 320, 240),
            (err) => err instanceof SceneInstancingError && err.code === 'ERR_SCENE_INSTANCE_DEPTH'
        )
        assert.strictEqual(backend.textures.size, texturesAfterDepth4)
        assert.strictEqual(backend.dataUploads.length, uploadsAfterDepth4)

        // Batch keys: 256 passes; 257 refuses before upload.
        const distinct256 = Array.from({ length: MAX_INSTANCED_BATCH_KEYS }, (_, i) => ({
            worldMatrix: sharedWorld,
            albedoSurface: `o${i}`,
            indexPath: [i]
        }))
        const node256 = {
            id: 'keys_256',
            meshType: 'box',
            meshParams: { size: [0.5, 0.5, 0.5] },
            materialId: 'mat_0',
            getWorldMatrix: () => IDENTITY_WORLD,
            instances: distinct256
        }
        assert.strictEqual(renderer.buildMeshPasses([node256], materials, mockCamera(), 320, 240).length, MAX_INSTANCED_BATCH_KEYS)

        const uploadsAfter256 = backend.dataUploads.length
        const texturesAfter256 = backend.textures.size
        const node257 = {
            id: 'keys_257',
            meshType: 'torus',
            meshParams: { segments: 12, tubeSegments: 8 },
            materialId: 'mat_0',
            getWorldMatrix: () => IDENTITY_WORLD,
            instances: [...distinct256, { worldMatrix: sharedWorld, albedoSurface: 'o256', indexPath: [256] }]
        }
        assert.throws(
            () => renderer.buildMeshPasses([node257], materials, mockCamera(), 320, 240),
            (err) => err instanceof SceneInstancingError && err.code === 'ERR_SCENE_INSTANCE_BATCH_KEYS'
        )
        assert.strictEqual(backend.textures.size, texturesAfter256)
        assert.strictEqual(backend.dataUploads.length, uploadsAfter256)

        // Deep nested product, safe-integer overflow, and high-detail multi-view budget checks.
        assert.throws(
            () => validateSceneInstancingBudget({ leaves: [{ nodeId: 'deep', multipliers: [30, 30, 30, 30], vertexCount: 36 }] }),
            (err) => err instanceof SceneInstancingError && err.code === 'ERR_SCENE_INSTANCE_LIMIT'
        )
        assert.throws(
            () => validateSceneInstancingBudget({ leaves: [{ nodeId: 'overflow', multipliers: [65535, Number.MAX_SAFE_INTEGER], vertexCount: 36 }] }),
            (err) => err instanceof SceneInstancingError && err.code === 'ERR_SCENE_INSTANCE_BUDGET'
        )
        assert.throws(
            () => validateSceneInstancingBudget({ leaves: [{ nodeId: 'dense', copies: 60000, vertexCount: 49152 }], viewCount: 7 }),
            (err) => err instanceof SceneInstancingError && err.code === 'ERR_SCENE_INSTANCE_BUDGET'
        )

        renderer.dispose()
        assert.strictEqual(backend.textures.size, 0)
    })

    test('a mirrored mesh shows the same faces alone, beside copies and as one copy', () => {
        const cull = (body, cullMode) => {
            const tree = SceneTree.fromIR(compileScene(compile(`search synth\nscene(${body}).write(o0)\nrender(o0)`)))
            if (tree.hasReplicateNodes) tree.expandReplicatedInstances()
            const renderer = new MeshRenderer(stubInstancingBackend('webgl2'))
            return renderer.buildMeshPasses(tree.getMeshNodes(), tree.materials, mockCamera(), 320, 240, { cullMode })
                .find(pass => pass.count === 36).cullMode
        }
        for (const [scale, mirrored] of [
            [[1, 2, 1], false], [[-1, 1, 1], true], [[1, -2, 1], true], [[1, 1, -1], true],
            [[-1, -1, 1], false], [[-1, -1, -1], true], [[0, 1, 1], false], [[-1, 0, 1], false]
        ]) for (const mesh of [`mesh("box", rot: [10, 20, 30], scale: [${scale}])`, `group(scale: [${scale}], mesh("box", rot: [10, 20, 30]))`]) {
            for (const mode of ['back', 'front', 'none']) {
                const wanted = mirrored ? flipCullMode(mode) : mode
                assert.equal(cull(mesh, mode), wanted, `${mesh} alone, ${mode}`)
                assert.equal(cull(`${mesh}, iterate(i: 2, mesh("sphere", pos: [i.index, 0, 0]))`, mode), wanted, `${mesh} beside copies, ${mode}`)
                // A copy has no transform with a component of 0.
                if (!scale.includes(0)) assert.equal(cull(`iterate(i: 1, ${mesh})`, mode), wanted, `${mesh} as one copy, ${mode}`)
            }
        }
    })

    test('negative-determinant transforms flip front/back culling, keep none, and join batch key', () => {
        assert.strictEqual(flipCullMode('back'), 'front')
        assert.strictEqual(flipCullMode('front'), 'back')
        assert.strictEqual(flipCullMode('none'), 'none')

        const posScale = makeTrsMatrix([0, 0, 0], [0, 0, 0], [1, 1, 1])
        const negOneAxis = makeTrsMatrix([0, 0, 0], [0, 0, 0], [-1, 1, 1])
        const negTwoAxes = makeTrsMatrix([0, 0, 0], [0, 0, 0], [-1, -1, 1])
        const negThreeAxes = makeTrsMatrix([0, 0, 0], [0, 0, 0], [-1, -1, -1])

        assert.strictEqual(effectiveCullMode('back', posScale), 'back')
        assert.strictEqual(effectiveCullMode('back', negOneAxis), 'front')
        assert.strictEqual(effectiveCullMode('front', negOneAxis), 'back')
        assert.strictEqual(effectiveCullMode('none', negOneAxis), 'none')
        assert.strictEqual(effectiveCullMode('back', negTwoAxes), 'back')
        assert.strictEqual(effectiveCullMode('back', negThreeAxes), 'front')

        const backend = stubInstancingBackend('webgl2')
        const renderer = new MeshRenderer(backend)
        const materials = { mat_0: { baseColor: [0.8, 0.6, 0.4], pbr: { metallic: 0.1, roughness: 0.5 } } }
        const node = {
            id: 'mixed_det',
            meshType: 'box',
            meshParams: { size: [0.5, 0.5, 0.5] },
            materialId: 'mat_0',
            getWorldMatrix: () => IDENTITY_WORLD,
            instances: [
                { worldMatrix: makeTrsMatrix([-1.5, 0, 0], [0, 20, 0], [1, 1, 1]), indexPath: [0] },
                { worldMatrix: makeTrsMatrix([0, 0, 0], [0, 20, 0], [-1, 1, 1]), indexPath: [1] },
                { worldMatrix: makeTrsMatrix([1.5, 0, 0], [0, 20, 0], [-1, -1, 1]), indexPath: [2] }
            ]
        }

        const mainPasses = renderer.buildMeshPasses([node], materials, mockCamera(), 320, 240, { cullMode: 'back' })
        assert.strictEqual(mainPasses.length, 2)
        assert.strictEqual(mainPasses[0].cullMode, 'back')
        assert.strictEqual(mainPasses[0].instanceCount, 2)
        assert.strictEqual(mainPasses[1].cullMode, 'front')
        assert.strictEqual(mainPasses[1].instanceCount, 1)
        assert.strictEqual(backend.dataUploads.length, 1)

        // Two-sided secondary view coalesces into one 'none' draw without re-uploading.
        const planarPasses = renderer.buildMeshPasses([node], materials, mockCamera(), 320, 240, {
            passId: 'scene_planar_gbuf_pass',
            cullMode: 'none'
        })
        assert.strictEqual(planarPasses.length, 1)
        assert.strictEqual(planarPasses[0].cullMode, 'none')
        assert.strictEqual(planarPasses[0].instanceCount, 3)
        assert.strictEqual(backend.dataUploads.length, 1)

        renderer.dispose()
        assert.strictEqual(backend.textures.size, 0)
    })

    test('packed normal matrix matches inverse transpose and singular/non-finite transforms fail before upload', () => {
        const world = makeTrsMatrix([1.5, -0.5, 2.0], [25, -40, 15], [2.0, 0.5, 4.0])
        const expectedNormal = mat4.transpose(mat4.create(), mat4.invert(mat4.create(), world))
        const handle = { meshId: 'scene_mesh_0', texWidth: 6, texHeight: 6, vertexCount: 36 }
        const material = {
            baseColor: [0.3, 0.6, 0.9],
            uvScale: [2, 3],
            uvOffset: [0.25, 0.5],
            metallic: 0.4,
            roughness: 0.25,
            emission: 1.5,
            albedoSurface: null
        }
        const plan = planInstancedBatches([{
            node: { id: 'nonuniform', getWorldMatrix: () => IDENTITY_WORLD },
            handle,
            material,
            instances: [{ worldMatrix: world, scalars: [11, 22, 33, 44], indexPath: [0] }]
        }])
        const rec = readPackedRecord(plan.packedData, plan.layout.width, plan.layout.instancesPerRow, 0)
        for (let i = 0; i < 16; i++) {
            assert.ok(Math.abs(rec[i] - world[i]) < 1e-6)
            assert.ok(Math.abs(rec[16 + i] - expectedNormal[i]) < 1e-6)
        }
        assert.deepStrictEqual(Array.from(rec.subarray(44, 48)), [11, 22, 33, 44])

        const backend = stubInstancingBackend('webgl2')
        const renderer = new MeshRenderer(backend)
        assert.throws(
            () => renderer.buildMeshPasses([{
                id: 'bad_singular',
                meshType: 'box',
                meshParams: {},
                getWorldMatrix: () => IDENTITY_WORLD,
                instances: [{ worldMatrix: makeTrsMatrix([0, 0, 0], [0, 0, 0], [0, 1, 1]), indexPath: [0] }]
            }], {}, mockCamera(), 320, 240),
            (err) => err instanceof SceneInstancingError && err.code === 'ERR_SCENE_INSTANCE_TRANSFORM'
        )
        assert.strictEqual(backend.textures.size, 0)

        const nanMatrix = new Float32Array(IDENTITY_WORLD)
        nanMatrix[12] = Number.NaN
        assert.throws(
            () => renderer.buildMeshPasses([{
                id: 'bad_nan',
                meshType: 'box',
                meshParams: {},
                getWorldMatrix: () => IDENTITY_WORLD,
                instances: [{ worldMatrix: nanMatrix, indexPath: [0] }]
            }], {}, mockCamera(), 320, 240),
            (err) => err instanceof SceneInstancingError && err.code === 'ERR_SCENE_INSTANCE_TRANSFORM'
        )
        assert.strictEqual(backend.textures.size, 0)
    })

    test('compatible sibling nodes coalesce into one batch, reuse one growable texture, and SceneRenderer disposes cleanly', async () => {
        for (const type of ['webgl2', 'webgpu']) {
            const backend = stubInstancingBackend(type)
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(128, 128)
            const program = () => [...backend.programs.keys()].find(id => id.split('@')[0] === INSTANCED_MESH_PROGRAM)
            assert.strictEqual(program(), undefined)

            const tree = SceneTree.fromIR({
                camera: { fov: 60, near: 0.1, far: 100, position: [0, 0, 5], target: [0, 0, 0] },
                lights: [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
                settings: { ambient: 0.2, ssao: 0, reflections: 0 },
                materials: {
                    red: { baseColor: [0.9, 0.2, 0.2], pbr: { metallic: 0.1, roughness: 0.7 } },
                    blue: { baseColor: [0.2, 0.4, 0.9], pbr: { metallic: 0.8, roughness: 0.2 } }
                },
                nodes: [
                    { id: 'box_a', type: 'mesh', meshType: 'box', material: 'red' },
                    { id: 'box_b', type: 'mesh', meshType: 'box', material: 'blue' }
                ]
            })
            tree.getById('box_a').instances = [{ worldMatrix: makeTranslationMatrix(-1, 0, 0), indexPath: [0] }]
            tree.getById('box_b').instances = [{ worldMatrix: makeTranslationMatrix(1, 0, 0), indexPath: [0] }]

            await renderer.render(tree, { elapsed: 0 }, 'scene_color')
            const instancedProgram = program()
            assert.ok(instancedProgram)
            const instPasses = backend.passes.filter((p) => p.program === instancedProgram)
            assert.strictEqual(instPasses.length, 1, 'compatible sibling meshes coalesce into one draw')
            assert.strictEqual(instPasses[0].instanceCount, 2)
            assert.ok(backend.textures.has(DEFAULT_INSTANCE_TEXTURE_ID))

            // Second render with identical instances skips redundant upload.
            await renderer.render(tree, { elapsed: 0.016 }, 'scene_color')
            assert.strictEqual(backend.dataUploads.length, 1)

            // Growing instance count reuses the same single texture id.
            tree.getById('box_a').instances = Array.from({ length: 40 }, (_, i) => ({
                worldMatrix: makeTranslationMatrix(i * 0.1, 0, 0),
                indexPath: [i]
            }))
            await renderer.render(tree, { elapsed: 0.032 }, 'scene_color')
            assert.strictEqual(backend.dataUploads.length, 2)
            assert.strictEqual([...backend.textures.keys()].filter((k) => k === DEFAULT_INSTANCE_TEXTURE_ID).length, 1)

            renderer.dispose()
            assert.strictEqual(backend.textures.size, 0)
            assert.strictEqual(backend.programs.size, 0)
            assert.ok(backend.releasedPrograms.includes(instancedProgram))
        }
    })

    test('WebGL2Backend and WebGPUBackend dispatch instanced triangle draws and reject invalid instanceCount', () => {
        {
            const drawCalls = []
            const gl = {
                NO_ERROR: 0, FRAMEBUFFER: 1, DEPTH_TEST: 2, LESS: 3, CULL_FACE: 4,
                CCW: 5, FRONT: 6, BACK: 7, DEPTH_BUFFER_BIT: 8, COLOR_BUFFER_BIT: 16,
                TRIANGLES: 4, BLEND: 9, drawingBufferWidth: 64, drawingBufferHeight: 64,
                getError: () => 0, useProgram() {}, bindFramebuffer() {}, viewport() {},
                clearColor() {}, clear() {}, enable() {}, disable() {}, depthFunc() {},
                depthMask() {}, frontFace() {}, cullFace() {}, bindVertexArray() {},
                drawArrays(mode, first, count) { drawCalls.push({ fn: 'drawArrays', mode, first, count }) },
                drawArraysInstanced(mode, first, count, instanceCount) {
                    drawCalls.push({ fn: 'drawArraysInstanced', mode, first, count, instanceCount })
                }
            }
            const backend = Object.create(WebGL2Backend.prototype)
            backend.gl = gl
            backend.programs = new Map([[INSTANCED_MESH_PROGRAM, { handle: 'prog' }]])
            backend.textures = new Map()
            backend.fbos = new Map()
            backend.colorOutput = 'srgb'
            backend.emptyVAO = {}
            backend._glCheckThisFrame = false
            backend.parseGlobalName = () => null
            backend.bindTextures = () => {}
            backend.bindUniforms = () => {}
            backend.bindUniformBlocks = () => {}

            backend.executePass(
                { id: 'inst_draw', program: INSTANCED_MESH_PROGRAM, drawMode: 'triangles', count: 36, instanceCount: 7, cullMode: 'front', outputs: { color: 'screen' } },
                { scenePasses: true }
            )
            assert.deepStrictEqual(drawCalls, [{ fn: 'drawArraysInstanced', mode: gl.TRIANGLES, first: 0, count: 36, instanceCount: 7 }])
            assert.throws(
                () => backend.executePass(
                    { id: 'bad_inst', program: INSTANCED_MESH_PROGRAM, drawMode: 'triangles', count: 36, instanceCount: 0, outputs: { color: 'screen' } },
                    { scenePasses: true }
                ),
                RangeError
            )
            backend.fbos.set('lit', {})
            backend.ensureDepthBuffer = () => assert.fail('forward draw allocated depth')
            gl.clear = () => assert.fail('forward draw cleared the target')
            gl.enable = cap => assert.notEqual(cap, gl.DEPTH_TEST)
            backend.executePass(
                { id: 'scene_forward', program: INSTANCED_MESH_PROGRAM, drawMode: 'triangles', depthWrite: false,
                    clear: false, count: 12, instanceCount: 4, outputs: { color: 'lit' } },
                { scenePasses: true }
            )
            assert.equal(drawCalls[1].instanceCount, 4)
        }

        {
            const drawCalls = []
            const passEncoder = {
                setPipeline() {}, setBindGroup() {}, setViewport() {},
                draw(vertexCount, instanceCount, firstVertex, firstInstance) {
                    drawCalls.push({ vertexCount, instanceCount, firstVertex, firstInstance })
                },
                end() {}
            }
            const backend = Object.create(WebGPUBackend.prototype)
            backend.commandEncoder = { beginRenderPass: () => passEncoder }
            backend.textures = new Map([
                ['c0', { view: 'v0', width: 64, height: 64, gpuFormat: 'rgba16float' }],
                ['c1', { view: 'v1', width: 64, height: 64, gpuFormat: 'rgba16float' }]
            ])
            backend.parseGlobalName = () => null
            backend.resolveMRTRenderPipeline = () => 'mrt_pipeline'
            backend.getDepthTexture = () => ({ createView: () => 'depth_view' })
            backend.resolveViewport = () => ({ x: 0, y: 0, w: 64, h: 64 })
            backend.createBindGroup = () => 'bg'
            backend.resolveMeshVertexCount = (pass) => pass.count

            backend.executeMRTRenderPass(
                { id: 'mrt_inst', drawMode: 'triangles', count: 36, instanceCount: 11, cullMode: 'back', outputs: { color0: 'c0', color1: 'c1' }, clear: true },
                {}, {}, ['color0', 'color1']
            )
            assert.deepStrictEqual(drawCalls, [{ vertexCount: 36, instanceCount: 11, firstVertex: 0, firstInstance: 0 }])
            assert.throws(
                () => backend.executeMRTRenderPass(
                    { id: 'mrt_bad', drawMode: 'triangles', count: 36, instanceCount: -1, outputs: { color0: 'c0', color1: 'c1' } },
                    {}, {}, ['color0', 'color1']
                ),
                RangeError
            )
            backend.getDepthTexture = () => assert.fail('forward draw allocated depth')
            backend.resolve3DRenderPipeline = (_, opts) => {
                assert.equal(opts.depthWrite, false)
                return 'forward_pipeline'
            }
            backend.commandEncoder.beginRenderPass = descriptor => {
                assert.equal(descriptor.depthStencilAttachment, undefined)
                assert.equal(descriptor.colorAttachments[0].loadOp, 'load')
                return passEncoder
            }
            backend.executeRenderPass(
                { id: 'scene_forward', drawMode: 'triangles', depthWrite: false, clear: false,
                    count: 12, instanceCount: 4, outputs: { color: 'c0' } },
                {}, { scenePasses: true }
            )
            assert.equal(drawCalls[1].instanceCount, 4)
        }
    })
})

describe('Scene iterate() MeshRenderer batching and resource lifecycle', () => {
    test('iterate-grid, iterate-nested, and iterate-material emit one instanced draw per batch key and free textures on dispose', async () => {
        const fs = await import('node:fs')
        const path = await import('node:path')
        const { fileURLToPath } = await import('node:url')
        const fixturesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'scene-composition')

        const cases = [
            ['iterate-grid.dsl', 1, 20],
            ['iterate-nested.dsl', 1, 30],
            ['iterate-material.dsl', 3, 15]
        ]

        for (const [fixture, expectedDraws, expectedInstances] of cases) {
            const backend = stubInstancingBackend('webgl2')
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(64, 64)

            const src = fs.readFileSync(path.join(fixturesDir, fixture), 'utf8')
            const ir = compileScene(compile(src))
            const tree = SceneTree.fromIR(ir)
            await renderer.render(tree, { elapsed: 0 }, 'scene_color')

            const stats = renderer.meshRenderer.lastInstancingStats
            assert.ok(stats, `${fixture}: expected instancing stats`)
            assert.equal(stats.drawCount, expectedDraws, `${fixture}: draw count`)
            assert.equal(stats.instanceCount, expectedInstances, `${fixture}: instance count`)
            assert.ok(backend.textures.has(DEFAULT_INSTANCE_TEXTURE_ID), `${fixture}: instance texture uploaded`)

            const uploadsAfterFirst = backend.dataUploads.length
            await renderer.render(tree, { elapsed: 0 }, 'scene_color')
            assert.equal(backend.dataUploads.length, uploadsAfterFirst, `${fixture}: static second render skips redundant upload`)

            renderer.dispose()
            assert.equal(backend.textures.has(DEFAULT_INSTANCE_TEXTURE_ID), false, `${fixture}: instance texture released on dispose`)
        }
    })

    test('live singular parent on iterate() refuses expansion before mutating existing GPU instance storage', () => {
        const backend = stubInstancingBackend('webgl2')
        const meshRenderer = new MeshRenderer(backend)
        const cam = mockCamera()
        const ir = compileScene(compile(`search synth
scene(
  group(id: "parent_rig", scale: [1, 1, 1],
    iterate(i: 3, mesh("box", id: "cell", pos: [i.index, 0, 0]))
  )
).write(o0)
render(o0)`))
        const tree = SceneTree.fromIR(ir)
        tree.expandReplicatedInstances()
        const firstPasses = meshRenderer.buildMeshPasses(tree.getMeshNodes(), tree.materials, cam, 64, 64)
        assert.equal(firstPasses.length, 1)
        assert.equal(firstPasses[0].instanceCount, 3)
        const uploadsBefore = backend.dataUploads.length
        const validInstances = tree.getById('cell').instances

        // Collapse parent scale to 0 -> must throw SceneInstancingError before touching published instances or GPU upload
        tree.getById('parent_rig').scale = [0, 1, 1]
        assert.throws(
            () => tree.expandReplicatedInstances(),
            (err) => err instanceof SceneInstancingError && /cell.*\[0\].*scale.*zero/i.test(err.message)
        )
        assert.equal(tree.getById('cell').instances, validInstances, 'failed expansion keeps last published instances')
        assert.equal(backend.dataUploads.length, uploadsBefore, 'failed validation must not upload to GPU')
        meshRenderer.dispose()
    })
})

describe('the vertex budget of a cubemap export', () => {
    const scene = ({ copies = 4, segments = 4, probe = true, mirror = true, gi = true, suns = 0 }) => SceneTree.fromIR(compileScene(compile(`search synth
scene(ssao: 0, ${probe ? 'reflectionProbe: [0, 1, 0], ' : ''}camera(pos: [3, 2, 5]), ${gi ? 'gi(), ' : ''}${'light(type: "directional", dir: [-1, -2, -1], shadow: true), '.repeat(suns)}
  replicate(copies: ${copies}, translation: [0.1, 0, 0], mesh("sphere", segments: ${segments}, radius: 0.2, pos: [0, 1, 0])),
  mesh("plane", width: 20, height: 20)${mirror ? '.reflector()' : ''}).write(o0)
render(o0)`)))
    const start = async () => {
        const backend = createMockBackend('glsl')
        backend.uploadDataTexture = (id, data, width, height) => backend.textures.set(id, { width, height, format: 'rgba32f' })
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(64, 64)
        const views = []
        const build = renderer.meshRenderer.buildMeshPasses.bind(renderer.meshRenderer)
        renderer.meshRenderer.buildMeshPasses = (...args) => {
            views.push(args[5].viewCount)
            return build(...args)
        }
        const drawFaces = async tree => {
            renderer.beginCubemapExport()
            try {
                for (let face = 0; face < 6; face++) await renderer.renderCubemapFace(tree, { elapsed: 0 }, face, 'scene_color')
            } finally {
                renderer.endCubemapExport()
            }
        }
        return { backend, renderer, views, drawFaces, draw: tree => renderer.render(tree, { elapsed: 0 }, 'scene_color') }
    }

    test('it counts the views of the first face, which no later face exceeds', async () => {
        for (let k = 0; k < 24; k++) {
            const options = { probe: Boolean(k & 1), mirror: Boolean(k & 2), gi: Boolean(k & 4), suns: k >> 3 }
            const tree = scene(options)
            const { renderer, views, drawFaces, draw } = await start()
            const counted = renderer._countCubemapViews(tree, tree.getMeshNodes())
            await draw(tree)
            assert.deepEqual([...new Set(views)], [counted.frame], `a frame with ${JSON.stringify(options)}`)
            views.length = 0
            await drawFaces(tree)
            assert.equal(views[0], counted.face, `the first face with ${JSON.stringify(options)}`)
            assert.equal(Math.max(...views), counted.face)
            renderer.dispose()
        }
    })

    test('an export over it is refused before anything is drawn, and one just under it draws', async () => {
        // A sphere of 28 segments has 2,184 vertices. A frame has 9 views of these scenes, and the first face 14.
        const { backend, renderer, drawFaces, draw } = await start()
        const over = scene({ copies: 10000, segments: 28 })
        await draw(over)
        const [passes, textures, programs] = [backend.passes.length, [...backend.textures.keys()], [...backend.programs.keys()]]
        assert.throws(() => renderer.checkCubemapBudget(over), error => error instanceof SceneInstancingError && error.code === 'ERR_SCENE_INSTANCE_BUDGET' &&
            /cubemap export .* 305760000 .*\(21840000 vertices\/view x 14 views\).* normal frame submits 196560000/.test(error.message))
        assert.deepEqual([backend.passes.length, [...backend.textures.keys()], [...backend.programs.keys()], renderer._probeFrozen], [passes, textures, programs, false])
        await draw(over)
        const under = scene({ copies: 8779, segments: 28 })
        renderer.checkCubemapBudget(under)
        await drawFaces(under)
        assert.throws(() => renderer.checkCubemapBudget(scene({ copies: 8780, segments: 28 })), /exceeds budget 268435456/)
        renderer.checkCubemapBudget(scene({ copies: 10000, segments: 28, gi: false }))
        renderer.dispose()
    })
})

describe('scene.shadow maps and resources', () => {
    const recording = lang => {
        const backend = createMockBackend(lang)
        // The renderer takes its shading language from the device.
        if (lang === 'wgsl') backend.device = {}
        backend.uploads = []
        backend.uploadDataTexture = (id, data, width, height) => {
            backend.uploads.push(id)
            backend.textures.set(id, { width, height, format: 'rgba32f' })
        }
        const values = uniforms => Object.fromEntries(Object.entries(uniforms).map(([name, value]) => [name, value?.length ? Array.from(value) : value]))
        backend.executePass = ({ id, program, uniforms, inputs, outputs, clear, cullMode, count, instanceCount }) => {
            assert.ok(backend.programs.has(program), `${id} draws with ${program}, which is not compiled`)
            const entry = { id, program: program.split('@')[0], uniforms: values(uniforms), inputs: { ...inputs }, outputs: { ...outputs }, clear, cullMode, count, instanceCount }
            Object.defineProperty(entry, 'programId', { value: program })
            backend.passes.push(entry)
        }
        return backend
    }
    const SUN = 'light(type: "directional", dir: [-1, -2, -1], shadow: true),'
    const PLAIN = 'light(type: "directional", dir: [-1, -2, -1]),'
    const scene = (lights, { settings = '', extra = '', copies = true } = {}) => SceneTree.fromIR(compileScene(compile(`search synth
scene(ssao: 0, ${settings || 'reflections: 0'}, ${lights}
  mesh("box", id: "crate", pos: [0, 0.5, 0]).material(solid(color: [1, 0.5, 0.25])),
  ${copies ? 'iterate(i: 3, mesh("sphere", id: "beads", pos: [i.index * 2, 1, 1]).material(solid(color: [1, 1, 1]))),' : ''}
  mesh("plane", id: "floor", width: 40, height: 40).material(solid(color: [0.5, 0.5, 0.5]))${extra}).write(o0)
render(o0)`)))
    const VIEWS = { settings: 'reflections: 0.5, reflectionProbe: [0, 1, 0], camera(pos: [3, 2, 5])', extra: '.reflector()' }
    const maps = backend => [...backend.textures.keys()].filter(id => id.startsWith('scene_shadow_')).sort()
    const programs = backend => [...backend.programs.keys()].filter(id => id.startsWith('scene_shadow_')).map(id => id.split('@')[0]).sort()
    const render = async (lights, options, draw = async (renderer, tree) => renderer.render(tree, { elapsed: 0 }, 'scene_color')) => {
        const backend = recording(options?.lang ?? 'glsl')
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(320, 180)
        await draw(renderer, scene(lights, options), backend)
        for (const { fragment } of backend.programs.values()) assert.equal(fragment.startsWith('#version'), (options?.lang ?? 'glsl') === 'glsl')
        return { backend, renderer }
    }

    test('the maps are drawn before every view, every G-buffer reads them, and each lighting pass knows their lights', async () => {
        const { backend, renderer } = await render(`gi(), ${PLAIN} ${SUN}`, VIEWS)
        const order = backend.passes.map(pass => pass.id).filter((id, i, all) => id !== all[i - 1])
        assert.equal(order[0], 'scene_shadow_pass_0', order.join(' '))
        const lighting = backend.passes.filter(pass => pass.program.startsWith('scene_lighting'))
        const ids = [...new Set(lighting.map(pass => pass.id))]
        assert.deepEqual(ids, [0, 1, 2, 3, 4, 5].map(face => `scene_probe_lighting_face_${face}`).concat('scene_gi_source', 'scene_planar_lighting', 'scene_lighting'))
        for (const pass of lighting) {
            assert.deepEqual(pass.uniforms.u_shadowLights, [1, -1], pass.id)
            assert.ok(!('u_shadowTexture0' in pass.inputs), pass.id)
        }
        const filling = backend.passes.filter(pass => /gbuf/.test(Object.values(pass.outputs)[0]))
        assert.deepEqual([...new Set(filling.map(pass => pass.id.replace(/\d$/, '')))].sort(), ['scene_gbuf_pass', 'scene_gi_gbuf_pass', 'scene_planar_gbuf_pass', 'scene_probe_gbuf_face_'])
        for (const pass of filling) {
            assert.deepEqual([pass.inputs.u_shadowTexture0, pass.inputs.u_shadowTexture1], ['scene_shadow_map_0', 'scene_albedo_fallback'], pass.id)
            assert.deepEqual([pass.uniforms.u_shadowMap0[0], pass.uniforms.u_shadowMap1[0]], [1, 0], pass.id)
            // What a map says does not depend on the view that reads it.
            for (const name of ['u_shadowSide0', 'u_shadowOver0', 'u_shadowDepth0', 'u_shadowFrom0', 'u_shadowMap0']) assert.deepEqual(pass.uniforms[name], filling[0].uniforms[name], `${pass.id} ${name}`)
        }
        for (const pass of backend.passes) assert.ok(!Object.values(pass.inputs).some(id => Object.values(pass.outputs).includes(id)), pass.id)
        renderer.dispose()
    })

    test('a map holds every mesh but the floor, from both sides, and starts empty', async () => {
        const { backend, renderer } = await render(SUN)
        const drawn = backend.passes.filter(pass => pass.id === 'scene_shadow_pass_0')
        assert.deepEqual(drawn.map(pass => [pass.program, pass.clear, pass.cullMode]), [['scene_shadow_mesh', true, 'none'], ['scene_shadow_copies', false, 'none']])
        assert.deepEqual(drawn.map(pass => Object.values(pass.outputs)), [['scene_shadow_map_0'], ['scene_shadow_map_0']])
        const { width, height, format } = backend.textures.get('scene_shadow_map_0')
        assert.deepEqual([width, height, format], [2048, 2048, 'rg32f'])
        renderer.dispose()
    })

    test('a scene holds its maps only while a light casts shadows', async () => {
        const { backend, renderer } = await render(PLAIN, { lang: 'wgsl' })
        const draw = lights => renderer.render(scene(lights), { elapsed: 0 }, 'scene_color')
        const compiled = []
        const compileProgram = backend.compileProgram.bind(backend)
        backend.compileProgram = async (id, spec) => {
            compiled.push(id.split('@')[0])
            return compileProgram(id, spec)
        }
        assert.deepEqual([maps(backend), programs(backend)], [[], []])
        const unlit = () => backend.passes.filter(pass => pass.id === 'scene_lighting').at(-1)
        const before = unlit()
        await draw(SUN)
        // The scene has copies and no volume, and the frame has no gi().
        const own = ['scene_shadow_mesh', 'scene_shadow_copies', 'scene_shadow_receiver_mesh', 'scene_shadow_receiver_copies', 'scene_shadow_lighting']
        assert.deepEqual([maps(backend), programs(backend)], [['scene_shadow_map_0'], [...own].sort()])
        const handle = backend.textures.get('scene_shadow_map_0')
        for (let i = 0; i < 4; i++) await draw(SUN)
        assert.equal(backend.textures.get('scene_shadow_map_0'), handle, 'a repeated frame creates no texture')
        assert.deepEqual(compiled, own)
        await draw(`${SUN} ${SUN}`)
        assert.equal(maps(backend).length, 2)
        await draw(PLAIN)
        assert.deepEqual([maps(backend), programs(backend)], [[], []])
        assert.deepEqual([unlit().uniforms, unlit().inputs], [before.uniforms, before.inputs], 'the next scene lights as one that never had a shadow')
        await draw(SUN)
        renderer.dispose()
        assert.deepEqual([backend.textures.size, backend.programs.size], [0, 0])
    })

    test('every G-buffer holds the shares while a light casts shadows, and a later scene is as if none ever had', async () => {
        for (const lang of ['glsl', 'wgsl']) {
            const { backend, renderer } = await render(`gi(), ${PLAIN}`, { ...VIEWS, lang })
            const draw = lights => renderer.render(scene(`gi(), ${lights}`, VIEWS), { elapsed: 0 }, 'scene_color')
            const held = () => ({
                textures: Object.fromEntries([...backend.textures].filter(([, spec]) => spec.format)),
                programs: Object.fromEntries([...backend.programs].map(([id, spec]) => [id.split('@')[0], spec]))
            })
            const depths = () => Object.entries(held().textures).filter(([id]) => id.endsWith('gbuf_depth')).map(([id, { width, height, format }]) => `${id} ${width}x${height} ${format}`).sort()
            const before = held()
            const plain = depths()
            assert.deepEqual(plain.map(text => text.split(' ')[2]), Array(4).fill('r32f'), 'the frame, the mirror, the probe and the guide of gi()')
            // The programs that fill a G-buffer, and whether they read the maps.
            const fills = () => [...new Set(backend.passes.filter(pass => /gbuf/.test(Object.values(pass.outputs)[0])).map(pass => `${pass.program} ${/shadowShares/.test(held().programs[pass.program].fragment)}`))].sort()
            assert.deepEqual(fills(), ['scene_mesh_gbuf false', 'scene_mesh_instanced_gbuf false'])
            const ordinary = Object.entries(held().programs).filter(([id]) => ['scene_mesh_gbuf', 'scene_mesh_instanced_gbuf', 'scene_volume_gbuf', 'scene_lighting'].includes(id))
            assert.deepEqual(ordinary.map(([id]) => id).sort(), ['scene_mesh_gbuf', 'scene_mesh_instanced_gbuf', 'scene_volume_gbuf'],
                'an active gi() supplies the lighting program itself')
            for (let i = 0; i < 2; i++) {
                backend.passes.length = 0
                await draw(SUN)
                assert.deepEqual(depths(), plain.map(text => text.replace('r32f', 'rg32f')))
                assert.deepEqual(fills(), ['scene_shadow_receiver_copies true', 'scene_shadow_receiver_mesh true'])
                assert.ok(ordinary.every(([id, program]) => held().programs[id] === program), 'the ordinary programs stay as they were')
                renderer.resize(200, 100)
                assert.equal(backend.textures.get('scene_gbuf_depth').format, 'rg32f')
                renderer.resize(320, 180)
                backend.passes.length = 0
                await draw(PLAIN)
                assert.deepEqual(held(), before)
                for (const pass of backend.passes) assert.deepEqual([...Object.keys(pass.inputs), ...Object.keys(pass.uniforms)].filter(name => /shadow/i.test(name)), [], pass.id)
            }
            // A gi() without intensity keeps what it had for its next frame, but not of a scene with shadows.
            await draw(SUN)
            const idle = 'gi(intensity: 0),'
            await renderer.render(scene(`${idle} ${PLAIN}`, VIEWS), { elapsed: 0 }, 'scene_color')
            assert.deepEqual([maps(backend), programs(backend)], [[], []])
            assert.ok(depths().every(text => text.endsWith(' r32f')), depths().join())
            assert.ok([...backend.programs.values()].every(spec => !/shadow/i.test(spec.fragment)))
            renderer.dispose()
        }
    })

    test('a light without intensity or without a caster has no map and changes no program', async () => {
        const { backend, renderer } = await render(SUN)
        const count = backend.programs.size
        const initialPrograms = new Map(backend.programs)
        const initialLighting = backend.passes.find(entry => entry.id === 'scene_lighting').programId
        const assertSamePrograms = (expected, label) => {
            assert.equal(backend.programs.size, expected.size, label)
            for (const [id, program] of expected) assert.equal(backend.programs.get(id), program, `${label}: ${id}`)
        }
        let twoLightPrograms = null
        const activeLighting = []
        for (const [lights, slots] of [
            ['light(dir: [-1, -2, -1], shadow: true, intensity: 0),', [-1, -1]],
            [SUN, [0, -1]],
            [`light(dir: [-1, -2, -1], shadow: true, intensity: 0), ${SUN}`, [1, -1]],
            [`${SUN} ${SUN}`, [0, 1]]
        ]) {
            backend.passes.length = 0
            await renderer.render(scene(lights), { elapsed: 0 }, 'scene_color')
            const [pass] = backend.passes.filter(entry => entry.id === 'scene_lighting')
            assert.deepEqual(pass.uniforms.u_shadowLights, slots, lights)
            const drawn = new Set(backend.passes.filter(entry => entry.id.startsWith('scene_shadow_pass')).map(entry => entry.id))
            assert.equal(drawn.size, slots.filter(slot => slot >= 0).length, lights)
            activeLighting.push(pass.programId)
            if (activeLighting.length <= 2) assertSamePrograms(initialPrograms, lights)
            else if (activeLighting.length === 3) twoLightPrograms = new Map(backend.programs)
            else assertSamePrograms(twoLightPrograms, lights)
        }
        assert.equal(activeLighting[0], initialLighting)
        assert.equal(activeLighting[1], initialLighting)
        assert.equal(activeLighting[2], activeLighting[3])
        assert.notEqual(activeLighting[0], activeLighting[2])
        assert.equal(backend.programs.size, count + 1)
        backend.passes.length = 0
        const alone = SceneTree.fromIR(compileScene(compile(`search synth\nscene(${SUN} mesh("plane")).write(o0)\nrender(o0)`)))
        await renderer.render(alone, { elapsed: 0 }, 'scene_color')
        assert.equal(backend.passes.filter(entry => entry.id.startsWith('scene_shadow_pass')).length, 0)
        // A host can ask for more than two. The first two that ask are taken, also when one of them does not shine.
        const three = intensities => scene(intensities.map(v => `light(dir: [-1, -2, -1], intensity: ${v}),`).join(' '))
        for (const [intensities, asking, slots] of [[[1, 1, 1], [0, 1, 2], [0, 1]], [[0, 1, 1], [0, 1, 2], [1, -1]], [[1, 1, 1], [1, 2], [1, 2]], [[1, 1, 1], [2], [2, -1]]]) {
            const tree = three(intensities)
            for (const k of asking) tree.lights[k].shadow = true
            backend.passes.length = 0
            await renderer.render(tree, { elapsed: 0 }, 'scene_color')
            const [pass] = backend.passes.filter(entry => entry.id === 'scene_lighting')
            assert.deepEqual(pass.uniforms.u_shadowLights, slots, `${intensities}, asked by ${asking}`)
        }
        renderer.dispose()
    })

    test('the copies of a scene are planned once in a frame, for every view', async () => {
        const { backend, renderer } = await render(`gi(), ${SUN} ${SUN}`, VIEWS, async (renderer, tree, backend) => {
            // Only the copies are spheres. The fit asks for their box, and each plan prepares them.
            const meshRenderer = renderer.meshRenderer
            const prepare = meshRenderer._prepareGeometry
            let spheres = 0
            meshRenderer._prepareGeometry = function (type, params) {
                if (type === 'sphere') spheres++
                return prepare.call(this, type, params)
            }
            for (const [frame, uploads] of [[0, 1], [1, 0], [2, 0]]) {
                backend.uploads.length = 0
                backend.passes.length = 0
                spheres = 0
                await renderer.render(tree, { elapsed: frame }, 'scene_color')
                const views = new Set(backend.passes.filter(pass => /instanced|copies/.test(pass.program)).map(pass => pass.id))
                assert.ok(views.size >= 5, [...views].join(' '))
                assert.deepEqual([spheres, backend.uploads.filter(id => id === DEFAULT_INSTANCE_TEXTURE_ID).length], [2, uploads], `frame ${frame}`)
            }
        })
        assert.equal(maps(backend).length, 2)
        renderer.dispose()
    })

    test('disposal while the programs of the maps compile leaves nothing behind', async () => {
        for (const [stopAt, gi] of [['scene_shadow_mesh', 'gi(),'], ['scene_shadow_copies', 'gi(),'], ['scene_shadow_receiver_mesh', 'gi(),'], ['scene_shadow_receiver_copies', 'gi(),'], ['scene_lighting_gi', 'gi(),'], ['scene_shadow_lighting', '']]) {
            const backend = recording('glsl')
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(64, 64)
            const compileProgram = backend.compileProgram.bind(backend)
            backend.compileProgram = async (id, spec) => {
                const program = await compileProgram(id, spec)
                if (id.split('@')[0] === stopAt) renderer.dispose()
                return program
            }
            await renderer.render(scene(`${gi} ${SUN}`), { elapsed: 0 }, 'scene_color')
            assert.deepEqual([renderer._initialized, backend.textures.size, [...backend.programs.keys()]], [false, 0, []], stopAt)
        }
    })

    test('a compile that ends after the next renderer has begun changes nothing of it', async () => {
        for (const stopAt of ['scene_shadow_mesh', 'scene_shadow_receiver_mesh', 'scene_shadow_receiver_copies', 'scene_shadow_lighting']) {
            const backend = recording('wgsl')
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(64, 64)
            const compileProgram = backend.compileProgram.bind(backend)
            let resume
            const gate = new Promise(resolve => { resume = resolve })
            const reached = new Promise(resolve => {
                backend.compileProgram = async (id, spec) => {
                    if (id.split('@')[0] === stopAt) {
                        resolve()
                        await gate
                    }
                    return compileProgram(id, spec)
                }
            })
            const late = renderer.render(scene(SUN), { elapsed: 0 }, 'scene_color')
            await reached
            renderer.dispose()
            await renderer.initialize(64, 64)
            const draw = async () => {
                backend.passes.length = 0
                await renderer.render(scene(PLAIN), { elapsed: 0 }, 'scene_color')
                return JSON.stringify(backend.passes)
            }
            const before = await draw()
            const programs = new Map(backend.programs)
            const textures = new Map(backend.textures)
            resume()
            await late
            assert.deepEqual([backend.programs, backend.textures], [programs, textures], stopAt)
            assert.equal(await draw(), before, stopAt)
            renderer.dispose()
        }
    })

    test('a hundred turns of shadows and sizes leave no texture or program', async () => {
        const { backend, renderer } = await render(`gi(), ${PLAIN}`, VIEWS)
        const draw = lights => renderer.render(scene(`gi(), ${lights}`, VIEWS), { elapsed: 0 }, 'scene_color')
        const held = () => [[...backend.textures.keys()].sort(), [...backend.programs.keys()].map(id => id.split('@')[0]).sort()]
        const before = held()
        for (let i = 0; i < 100; i++) {
            await draw(i % 2 ? SUN : `${SUN} ${SUN}`)
            renderer.resize(64 + i, 64)
            await draw(i % 3 ? PLAIN : SUN)
        }
        renderer.resize(320, 180)
        await draw(PLAIN)
        assert.deepEqual(held(), before)
        renderer.dispose()
        assert.deepEqual([backend.textures.size, backend.programs.size], [0, 0])
    })

    test('one plan of the copies draws what a plan for each view draws', async () => {
        const frames = async separate => {
            const backend = recording('wgsl')
            const tables = []
            backend.uploadDataTexture = (id, data, width, height) => {
                if (id === DEFAULT_INSTANCE_TEXTURE_ID) tables.push(Array.from(data.subarray(0, width * height * 4)))
                backend.textures.set(id, { width, height, format: 'rgba32f' })
            }
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(320, 180)
            const build = renderer.meshRenderer.buildMeshPasses
            if (separate) {
                renderer.meshRenderer.buildMeshPasses = function (nodes, materials, camera, width, height, options) {
                    return build.call(this, nodes, materials, camera, width, height, { ...options, frame: undefined })
                }
            }
            const seen = []
            // A table that grows and shrinks, mirrored copies, and lamps among them.
            for (const count of [3, 1000, 40]) {
                const tree = SceneTree.fromIR(compileScene(compile(`search synth
scene(ssao: 0, ${VIEWS.settings}, gi(), ${SUN} ${SUN}
  iterate(i: ${count}, mesh("box", id: "cells", pos: [i.index * 0.2, 1, 0], scale: [(i.index % 2) * 2 - 1, 1, 1]).material(solid(color: [1, 1, 1]))),
  iterate(i: 3, mesh("sphere", id: "lamps", radius: 0.2, pos: [i.index, 2, 1]).material(solid(color: [1, 0.8, 0.6]).emit(strength: 4))),
  mesh("box", id: "alone", pos: [0, 0.5, 2]).material(solid(color: [0.5, 0.5, 0.5])),
  mesh("plane", id: "floor", width: 40, height: 40).material(solid(color: [0.5, 0.5, 0.5])).reflector()).write(o0)
render(o0)`)))
                for (let k = 0; k < 2; k++) {
                    backend.passes.length = 0
                    await renderer.render(tree, { elapsed: k }, 'scene_color')
                    seen.push(JSON.stringify([backend.passes, tables.at(-1)]))
                }
            }
            renderer.dispose()
            return seen
        }
        const [shared, separate] = [await frames(false), await frames(true)]
        assert.ok(shared[2].includes('"instanceCount":500') && shared[2].includes('"cullMode":"front"'), 'both sides of a mirrored batch')
        shared.forEach((frame, k) => assert.ok(frame === separate[k], `frame ${k}`))
    })

    test('a G-buffer program that fails to compile is tried again by the next frame', async () => {
        const backend = recording('glsl')
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(64, 64)
        const compileProgram = backend.compileProgram.bind(backend)
        let fail = true
        backend.compileProgram = async (id, spec) => {
            if (fail && id.startsWith('scene_shadow_receiver_copies')) throw new Error('no copies')
            return compileProgram(id, spec)
        }
        const draw = () => renderer.render(scene(SUN), { elapsed: 0 }, 'scene_color')
        await assert.rejects(draw, /no copies/)
        assert.equal(backend.passes.length, 0)
        fail = false
        await draw()
        assert.deepEqual(programs(backend), ['scene_shadow_copies', 'scene_shadow_lighting', 'scene_shadow_mesh', 'scene_shadow_receiver_copies', 'scene_shadow_receiver_mesh'])
        assert.equal(backend.textures.get('scene_gbuf_depth').format, 'rg32f')
        renderer.dispose()
    })

    // What a scene draws before a program graph begins to compile, and what it draws while the graph compiles:
    // its first copies, one more light, its first shadow, one more shadow, and its first shadow with gi().
    const CHANGES = [
        [[PLAIN, { copies: false }], [PLAIN]],
        [[PLAIN], [`${PLAIN} ${PLAIN}`]],
        [[PLAIN], [SUN]],
        [[SUN], [`${SUN} ${SUN}`]],
        [[`gi(), ${PLAIN}`], [`gi(), ${SUN}`]]
    ]
    // The passes of a frame, each with the text of the program that it draws with.
    const drawn = backend => backend.passes.map(({ id, programId }) => {
        const { vertex, vertexWGSL, fragment } = backend.programs.get(programId)
        return { id, vertex: vertex ?? vertexWGSL, fragment }
    })

    test('a program graph that is refused leaves a running scene no missing program and no older one', async () => {
        for (const lang of ['glsl', 'wgsl']) for (const [before, during] of CHANGES) {
            const { backend, renderer } = await render(before[0], { ...before[1], lang })
            const draw = async () => {
                backend.passes.length = 0
                await renderer.render(scene(...during), { elapsed: 0 }, 'scene_color')
                return JSON.stringify([backend.passes, drawn(backend)])
            }
            const compileProgram = backend.compileProgram.bind(backend)
            let refuse
            const candidate = new Promise((_, reject) => { refuse = () => reject(new Error('a broken shader')) })
            backend.buildProgram = (id, spec) => id === 'candidate' ? candidate : compileProgram(id, spec)
            const graph = new Pipeline({ passes: [], textures: new Map() }, backend).compilePrograms({ passes: [{ id: 'pass', program: 'candidate' }], programs: { candidate: { fragment: '' } } })
            const wanted = await draw()
            const programs = new Map(backend.programs)
            refuse()
            await assert.rejects(graph, /a broken shader/)
            const name = `${lang}: ${JSON.stringify([before, during])}`
            for (const [id, program] of programs) assert.ok(backend.programs.get(id) === program, `${name}: the graph has taken ${id} back`)
            assert.equal(backend.programs.size, programs.size, name)
            assert.equal(await draw(), wanted, name)
            renderer.dispose()
        }
    })

    test('a program graph that is refused while a scene compiles leaves it no program that it did not compile', async () => {
        for (const lang of ['glsl', 'wgsl']) for (const [before, during] of CHANGES) {
            const fresh = await render(during[0], { ...during[1], lang })
            const wanted = drawn(fresh.backend)
            for (let late = 0; late < 40; late++) {
                const { backend, renderer } = await render(before[0], { ...before[1], lang })
                const compileProgram = backend.compileProgram.bind(backend)
                // The graph fails some turns after the scene has begun to compile, so between two of its programs or within one.
                backend.buildProgram = async (id, spec) => {
                    if (id !== 'candidate') return compileProgram(id, spec)
                    for (let k = 0; k < late; k++) await null
                    throw new Error('a broken shader')
                }
                const draw = async () => {
                    backend.passes.length = 0
                    await renderer.render(scene(...during), { elapsed: 0 }, 'scene_color')
                    assert.deepEqual(drawn(backend), wanted, `${lang}: ${JSON.stringify([before, during])}, refused after ${late} turns`)
                }
                const graph = new Pipeline({ passes: [], textures: new Map() }, backend).compilePrograms({ passes: [{ id: 'pass', program: 'candidate' }], programs: { candidate: { fragment: '' } } })
                // The refusal falls into the first of these frames.
                await Promise.all([assert.rejects(graph, /a broken shader/), draw()])
                await draw()
                renderer.dispose()
            }
            fresh.renderer.dispose()
        }
    })

    test('a turn of the shadows that failed leaves nothing in a later frame with an idle gi()', async () => {
        const held = backend => [Object.fromEntries([...backend.textures].filter(([, spec]) => spec.format).map(([id, { format }]) => [id, format])), [...backend.programs.keys()].map(id => id.split('@')[0]).sort()]
        const fresh = await render(`gi(intensity: 0), ${PLAIN}`)
        for (const stopAt of ['scene_lighting_gi', INSTANCED_MESH_PROGRAM]) {
            const { backend, renderer } = await render(`gi(), ${SUN}`)
            const compileProgram = backend.compileProgram.bind(backend)
            backend.compileProgram = async (id, spec) => {
                if (id.split('@')[0] === stopAt) throw new Error('out of programs')
                return compileProgram(id, spec)
            }
            await assert.rejects(renderer.render(scene(`gi(), ${PLAIN}`), { elapsed: 0 }, 'scene_color'), /out of programs/)
            backend.compileProgram = compileProgram
            await renderer.render(scene(`gi(intensity: 0), ${PLAIN}`), { elapsed: 0 }, 'scene_color')
            assert.deepEqual(held(backend), held(fresh.backend), stopAt)
            renderer.dispose()
        }
        fresh.renderer.dispose()
    })

    test('a depth target that cannot be created is there again in the next frame, with shadows and without', async () => {
        for (const [from, to] of [[PLAIN, SUN], [SUN, PLAIN]]) for (const next of [from, to]) for (const stopAt of ['scene_gbuf_depth', 'scene_planar_gbuf_depth', 'scene_probe_gbuf_depth', 'scene_gi_gbuf_depth']) {
            const { backend, renderer } = await render(`gi(), ${from}`, VIEWS)
            const createTexture = backend.createTexture.bind(backend)
            backend.createTexture = (id, spec) => {
                if (id === stopAt) throw new Error('out of memory')
                return createTexture(id, spec)
            }
            const draw = lights => renderer.render(scene(`gi(), ${lights}`, VIEWS), { elapsed: 0 }, 'scene_color')
            await assert.rejects(draw(to), /out of memory/)
            backend.createTexture = createTexture
            await draw(next)
            const depths = Object.fromEntries([...backend.textures].filter(([id]) => /gbuf_depth$/.test(id)).map(([id, { format }]) => [id, format]))
            const format = next === SUN ? 'rg32f' : 'r32f'
            assert.deepEqual(depths, { scene_gbuf_depth: format, scene_planar_gbuf_depth: format, scene_probe_gbuf_depth: format, scene_gi_gbuf_depth: format }, `${stopAt}, then ${next}`)
            renderer.dispose()
        }
    })

    test('a host that asks for a shadow over the vertex budget gets the error of that frame, and draws on without it', async () => {
        const backend = recording('glsl')
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(64, 64)
        const tree = SceneTree.fromIR(compileScene(compile(`search synth
scene(ssao: 0, reflections: 0, light(type: "directional", shadow: true, intensity: 0),
  replicate(copies: 1200, translation: [1, 0, 0], mesh("sphere", segments: 200))).write(o0)
render(o0)`)))
        const draw = () => renderer.render(tree, { elapsed: 0 }, 'scene_color')
        await draw()
        tree.lights[0].intensity = 1
        await assert.rejects(draw, error => error.code === 'ERR_SCENE_INSTANCE_BUDGET' && /285120000/.test(error.message))
        tree.lights[0].shadow = false
        await draw()
        renderer.dispose()
    })

    test('shadows leave the schedule of the reflection probe as it is', async () => {
        let primed
        const { backend, renderer } = await render(PLAIN, VIEWS, async (renderer, tree) => {
            primed = tree
            await renderer.render(tree, { elapsed: 0 }, 'scene_color')
        })
        const faces = async (lights, targetTree = primed) => {
            if (targetTree === primed) primed.lights = scene(lights, VIEWS).lights
            backend.passes.length = 0
            await renderer.render(targetTree, { elapsed: 0 }, 'scene_color')
            return backend.passes.filter(pass => pass.id.startsWith('scene_probe_lighting')).map(pass => pass.id.at(-1)).join('')
        }
        const drawn = []
        for (const lights of [PLAIN, SUN, SUN, PLAIN, SUN]) drawn.push(await faces(lights))
        assert.deepEqual(drawn, ['0', '1', '2', '3', '4'])
        // A different tree with the same shadow state refreshes all six faces rather than continuing the prior tree's schedule.
        assert.equal(await faces(SUN, scene(SUN, VIEWS)), '012345')
        renderer.dispose()
    })
})
