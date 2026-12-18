/**
 * W26 Phase 1 CPU resource, uniform contract, and WGSL/GLSL shader checks.
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { compile } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'
import { registerStarterOps } from '../src/lang/validator.js'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { SceneTree } from '../src/scene/tree.js'
import { collectBindings, evaluateBindings } from '../src/scene/bindings.js'
import { GBufferConfig } from '../src/rendering/gbuffer.js'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'
import { FOG_MODE_CODE, FOG_DISTANCE_CODE } from '../src/scene/fog.js'

registerOp('synth3d.noise3d', { name: 'noise3d', args: [] })
registerOp('synth.gradient', { name: 'gradient', args: [] })
registerStarterOps(['noise3d', 'synth3d.noise3d', 'gradient', 'synth.gradient'])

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
        async compileProgram(id, spec) { programs.set(id, spec) },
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

        const probePasses = backend.passes.filter(p => p.program === 'scene_lighting' && p.uniforms.u_probeCapture > 0.5)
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
