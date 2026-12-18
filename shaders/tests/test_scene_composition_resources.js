/**
 * W26 Phase 1 CPU resource, uniform contract, and WGSL/GLSL shader checks.
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { compile } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { SceneTree } from '../src/scene/tree.js'
import { GBufferConfig } from '../src/rendering/gbuffer.js'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'
import { FOG_MODE_CODE, FOG_DISTANCE_CODE } from '../src/scene/fog.js'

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
