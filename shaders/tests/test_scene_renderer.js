import { Backend } from '../src/runtime/backend.js'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import assert from 'assert'
import { readFileSync } from 'fs'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'
import { MeshRenderer, invertOrIdentity } from '../src/rendering/mesh-renderer.js'
import { PREVIOUS_SURFACE_PREFIX, surfaceBindingKey } from '../src/rendering/mesh-instancing.js'
import { VolumeRenderer } from '../src/rendering/volume-renderer.js'
import { compile } from '../src/lang/index.js'
import { analyzeSceneDependencies } from '../src/lang/validator.js'
import { compileGraph } from '../src/runtime/compiler.js'
import { compileScene, compileScenes } from '../src/rendering/scene-compiler.js'
import { createReplicationPlan } from '../src/scene/replicate.js'

import { SceneTree } from '../src/scene/tree.js'
import { Clock } from '../src/scene/clock.js'
import { CameraNode } from '../src/scene/camera.js'
import { MeshNode } from '../src/scene/mesh-node.js'
import { VolumeNode } from '../src/scene/volume-node.js'
import { mat4, vec3, lookAtMatrix, perspectiveMatrix } from '../src/scene/math.js'
import { CUBE_FACES, faceBasisMat3 } from '../src/renderer/cubeCamera.js'

/**
 * The world matrix an untransformed node actually produces.
 *
 * An all-zero Float32Array — what these mocks used to hand back — is singular,
 * so it now (correctly) trips the singular-transform fallback and its warning.
 * Identity is what a real SceneNode with no transform yields.
 */
const IDENTITY_WORLD = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])

/**
 * The camera node a tree's program camera is drawn through, one per tree. The
 * mesh and volume pass builders take a camera node, as the scene renderer's
 * main view is one.
 */
const cameraNodes = new WeakMap()
function cameraNodeOf(tree) {
  if (!cameraNodes.has(tree)) {
    const c = tree.camera
    cameraNodes.set(tree, new CameraNode({
      fov: c.fov, near: c.near, far: c.far, position: [...c.pos], target: [...c.target], up: [...c.up]
    }))
  }
  return cameraNodes.get(tree)
}

/**
 * Minimal backend stub recording the passes SceneRenderer submits.
 * Enough surface for initialize() and render() to run headlessly.
 */
function stubBackend() {
  return {
    type: 'webgl2',
    passes: [],
    textures: new Map(),
    programs: new Set(),
    textureSpecs: new Map(),
    cubeTextureSpecs: new Map(),
    frames: 0,
    framesEnded: 0,
    lastFrameState: null,
    createTexture(id, spec) {
      this.textures.set(id, { handle: id })
      this.textureSpecs.set(id, spec)
    },
    createCubeTexture(id, spec) {
      this.textures.set(id, { handle: id, cube: true })
      this.cubeTextureSpecs.set(id, spec)
    },
    destroyTexture(id) { this.textures.delete(id) },
    clearedTextures: [],
    clearTexture(id) { this.clearedTextures.push(id) },
    generateSceneSpecularMipmaps() {},
    async compileProgram(id) { this.programs.add(id) },
    executePasses: Backend.prototype.executePasses,
    executePass(pass, state) { this.passes.push(pass); this.lastFrameState = state },
    beginFrame() { this.frames++ },
    endFrame() { this.framesEnded++ },
    uploadMeshData(meshId) {
      // Mirrors the real backends: three textures per distinct geometry.
      for (const suffix of ['positions', 'normals', 'uvs']) {
        this.textures.set(`global_${meshId}_${suffix}`, { handle: meshId })
      }
      return { success: true }
    }
  }
}

// A standalone backend may keep the programs private. In that case the
// owner still knows which versions it compiled successfully.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(64, 36, true)
  const tree = treeWithLights([{ type: 'directional', shadow: true }])
  tree.gi = { intensity: 1, mode: 'world' }
  const first = await renderer.prepare(tree, [], false)
  first.install()
  assert.ok(renderer._shadows && renderer._gi?.world)
  backend.compileProgram = () => assert.fail('a prepared variant was rebuilt')
  const second = await renderer.prepare(tree, [], false)
  second.install()
  renderer.dispose()
}

// Wrapped input reaches both scene time and the uniforms on submitted passes.
for (const type of ['webgl2', 'webgpu']) {
  const backend = stubBackend()
  backend.type = type
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithLights([])
  const clock = new Clock()
  for (const [ms, expected] of [[5000, 0], [6000, 1], [1000, 0], [2000, 0], [6000, 1]]) {
    clock.tick(ms)
    backend.lastFrameState = null
    await renderer.render(tree, clock, 'scene_color')
    assert.strictEqual(backend.lastFrameState.time, expected)
    assert.strictEqual(backend.lastFrameState.globalUniforms.u_time, expected)
  }
}

// A configured reflection probe is captured entirely on the GPU before the
// main deferred pass. Each cube face reuses the probe G-buffer, and the main
// view samples the completed cube while probe lighting itself remains
// non-recursive.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithLights(
    [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    {
      reflectionProbe: [0, 2, -1],
      reflectionProbeSize: 64,
      reflections: 0.8
    }
  )
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')

  assert.deepStrictEqual(
    backend.cubeTextureSpecs.get('scene_reflection_probe'),
    { size: 64, format: 'rgba16f', mipmaps: true, usage: ['render', 'sample'] },
    'probe allocates an HDR renderable cube'
  )
  const probeLighting = backend.passes.filter(p => p.id.startsWith('scene_probe_lighting_face_'))
  assert.strictEqual(probeLighting.length, 6, 'all six cube faces are captured')
  assert.deepStrictEqual(probeLighting.map(p => p.cubeFace), [0, 1, 2, 3, 4, 5], 'GL cube face order')
  assert.ok(probeLighting.every(p => p.outputs.color0 === 'scene_reflection_probe'), 'lighting writes cube texture')
  assert.ok(probeLighting.every(p => p.uniforms.u_probeEnabled === 0), 'probe does not recursively sample itself')
  const mainLighting = backend.passes.find(p => p.id === 'scene_lighting')
  assert.ok(backend.passes.indexOf(probeLighting[5]) < backend.passes.indexOf(mainLighting), 'probe completes before main lighting')
  assert.strictEqual(mainLighting.inputs.u_reflectionProbe, 'scene_reflection_probe', 'main PBR samples probe')
  assert.strictEqual(mainLighting.uniforms.u_probeEnabled, 1, 'probe specular enabled')

  backend.passes.length = 0
  await renderer.render(tree, { elapsed: 0.016 }, 'scene_color')
  const dynamicProbeLighting = backend.passes.filter(p => p.id.startsWith('scene_probe_lighting_face_'))
  assert.strictEqual(dynamicProbeLighting.length, 1, 'dynamic probe amortizes to one face per frame after initialization')
  assert.strictEqual(dynamicProbeLighting[0].cubeFace, 0, 'dynamic updates begin at +X')

  // A replacement tree can reuse the cube but none of the previous scene's light.
  const cube = backend.textures.get('scene_reflection_probe')
  const next = treeWithLights([], { reflectionProbe: [0, 2, -1], reflectionProbeSize: 64, reflections: 0.8 })
  renderer.releaseGeometry(next)
  for (const [elapsed, expected] of [[0, [0, 1, 2, 3, 4, 5]], [0.016, [0]]]) {
    backend.passes.length = 0
    await renderer.render(next, { elapsed }, 'scene_color')
    const lighting = backend.passes.findIndex(p => p.id === 'scene_lighting')
    assert.ok(lighting >= 0)
    const faces = backend.passes.slice(0, lighting).filter(p => p.id.startsWith('scene_probe_lighting_face_'))
    assert.deepStrictEqual(faces.map(p => p.cubeFace), expected, 'the replacement updates every face before resuming rotation')
    assert.strictEqual(backend.textures.get('scene_reflection_probe'), cube)
  }
}

// Existing DSL programs remain unchanged: no configured probe means no six-view
// capture and deferred PBR samples the initialized cube fallback with the probe
// branch disabled.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  await renderer.render(
    treeWithLights([{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }]),
    { elapsed: 0 },
    'scene_color'
  )
  assert.ok(!backend.passes.some(p => p.id.startsWith('scene_probe_')), 'no probe capture by default')
  const lighting = backend.passes.find(p => p.id === 'scene_lighting')
  assert.strictEqual(lighting.inputs.u_reflectionProbe, 'scene_reflection_probe_fallback')
  assert.strictEqual(lighting.uniforms.u_probeEnabled, 0)
}

async function makeRenderer() {
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = SceneTree.fromIR({
    camera: { fov: 60, near: 0.1, far: 1000, position: [0, 0, 5], target: [0, 0, 0] },
    lights: [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    settings: { ambient: 0.1 },
    materials: {},
    nodes: []
  })
  return { renderer, backend, tree, clock: { elapsed: 0 } }
}

// Scene targets remain readable on WebGPU so the visual/parity harness can
// inspect the planar source and final composite, not merely the canvas.
{
  const { backend } = await makeRenderer()
  for (const [id, spec] of backend.textureSpecs) {
    assert.ok(spec.usage.includes('copySrc'), `${id} must support readPixels()`)
  }
}

// SceneRenderer class exists and has expected API
{
  assert.strictEqual(typeof SceneRenderer, 'function')
  // Constructor takes backend and existingPipeline
  const renderer = new SceneRenderer(null, null)
  assert.strictEqual(typeof renderer.initialize, 'function')
  assert.strictEqual(typeof renderer.resize, 'function')
  assert.strictEqual(typeof renderer.render, 'function')
}

// MeshRenderer class exists and has expected API
{
  assert.strictEqual(typeof MeshRenderer, 'function')
  const mr = new MeshRenderer(null)
  assert.strictEqual(typeof mr.getGeometry, 'function')
  assert.strictEqual(typeof mr.buildMeshPasses, 'function')
}

// SceneRenderer initializes GBufferConfig on initialize()
{
  const renderer = new SceneRenderer(null, null)
  assert.strictEqual(renderer._initialized, false)
  assert.strictEqual(renderer.gbufferConfig, null)
  await renderer.initialize(1920, 1080)
  assert.strictEqual(renderer._initialized, true)
  assert.ok(renderer.gbufferConfig !== null)
  assert.strictEqual(renderer.gbufferConfig.width, 1920)
  assert.strictEqual(renderer.gbufferConfig.height, 1080)
}

// SceneRenderer resize updates GBufferConfig dimensions
{
  const renderer = new SceneRenderer(null, null)
  await renderer.initialize(800, 600)
  renderer.resize(1024, 768)
  assert.strictEqual(renderer.gbufferConfig.width, 1024)
  assert.strictEqual(renderer.gbufferConfig.height, 768)
}

// SceneRenderer creates sub-renderers
{
  const renderer = new SceneRenderer(null, null)
  assert.ok(renderer.meshRenderer instanceof MeshRenderer)
}

// MeshRenderer.getGeometry returns null for unknown mesh types
{
  const mr = new MeshRenderer(null)
  const result = mr.getGeometry('nonexistent', {})
  assert.strictEqual(result, null)
}

// MeshRenderer.getGeometry returns handle even without backend (still creates geometry)
{
  const mr = new MeshRenderer(null)
  const result = mr.getGeometry('sphere', {})
  assert.ok(result, 'returns handle even without backend')
  assert.ok(result.vertexCount > 0, 'has vertex count')
}

// MeshRenderer generates correct passes
{
  // Mock backend that records calls
  const uploaded = []
  const mockBackend = {
    uploadMeshData(meshId, posData, normData, uvData, w, h, count) {
      uploaded.push({ meshId, w, h, count })
      return { success: true, vertexCount: count }
    }
  }

  const renderer = new MeshRenderer(mockBackend)

  // Get geometry + upload for a sphere
  const handle = renderer.getGeometry('sphere', { segments: 8 })
  assert.ok(handle, 'geometry created')
  assert.ok(uploaded.length > 0, 'uploadMeshData was called')
  assert.ok(uploaded[0].count > 0, 'has vertex count')

  // Build a pass
  const mockCamera = {
    getViewMatrix: () => new Float32Array(16),
    getProjectionMatrix: () => new Float32Array(16),
    _position: [0, 0, 5]
  }
  const mockNode = {
    id: 'test_mesh',
    meshType: 'sphere',
    meshParams: { segments: 8 },
    materialId: 'mat_0',
    getWorldMatrix: () => IDENTITY_WORLD
  }
  const mockMaterials = {
    mat_0: { baseColor: [1, 0, 0], pbr: { metallic: 0.5, roughness: 0.3 } }
  }

  const passes = renderer.buildMeshPasses([mockNode], mockMaterials, mockCamera, 800, 600)
  assert.ok(passes.length === 1, 'one pass for one mesh')
  const pass = passes[0]
  assert.strictEqual(pass.program, 'scene_mesh_gbuf', 'correct program')
  assert.strictEqual(pass.drawMode, 'triangles', 'triangle draw mode')
  assert.strictEqual(pass.drawBuffers, 4, '4 MRT outputs')
  assert.ok(pass.uniforms.u_modelMatrix, 'has model matrix')
  assert.ok(pass.inputs.u_positions, 'has position texture input')
}

// Reflection geometry can target an isolated G-buffer, omit the receiver,
// clip the hidden half-space, and request two-sided rasterization.
{
  const renderer = new MeshRenderer(null)
  const camera = {
    getViewMatrix: () => new Float32Array(16),
    getProjectionMatrix: () => new Float32Array(16)
  }
  const reflector = {
    id: 'floor',
    meshType: 'plane',
    meshParams: {},
    getWorldMatrix: () => IDENTITY_WORLD
  }
  const object = {
    id: 'object',
    meshType: 'box',
    meshParams: {},
    getWorldMatrix: () => IDENTITY_WORLD
  }
  const outputs = {
    color0: 'planar_albedo',
    color1: 'planar_normal',
    color2: 'planar_position',
    color3: 'planar_depth'
  }
  const passes = renderer.buildMeshPasses(
    [reflector, object],
    {},
    camera,
    800,
    600,
    {
      outputs,
      passId: 'scene_planar_mesh_pass',
      excludeNode: reflector,
      clipPlane: [0, 1, 0, 0.6],
      cullMode: 'none'
    }
  )
  assert.strictEqual(passes.length, 1, 'reflector is omitted from mirrored render')
  assert.strictEqual(passes[0].id, 'scene_planar_mesh_pass')
  assert.deepStrictEqual(passes[0].outputs, outputs)
  assert.strictEqual(passes[0].clear, true, 'first included mesh clears reflection G-buffer')
  assert.deepStrictEqual(passes[0].uniforms.u_clipPlane, [0, 1, 0, 0.6])
  assert.strictEqual(passes[0].uniforms.u_clipEnabled, 1)
  assert.strictEqual(passes[0].cullMode, 'none')
}

// SceneRenderer builds full frame pass sequence
{
  const textures = new Map()
  const programs = new Map()
  const executedPasses = []

  const mockBackend = {
    type: 'webgl2',
    createTexture(id, spec) { textures.set(id, spec) },
    destroyTexture(id) { textures.delete(id) },
    async compileProgram(id, spec) { programs.set(id, spec) },
    executePasses: Backend.prototype.executePasses,
    executePass(pass) { executedPasses.push(pass) },
    beginFrame() {},
    endFrame() {},
    uploadMeshData(meshId, p, n, u, w, h, c) { return { success: true, vertexCount: c } }
  }

  const renderer = new SceneRenderer(mockBackend, null)
  await renderer.initialize(800, 600)

  // Verify G-buffer textures were created
  assert.ok(textures.has('scene_gbuf_albedo_metallic'), 'albedo texture created')
  assert.ok(textures.has('scene_gbuf_depth'), 'depth texture created')
  assert.ok(textures.has('scene_lit_color'), 'lit color texture created')

  // Verify shaders were compiled
  assert.ok(programs.has('scene_mesh_gbuf'), 'mesh shader compiled')
  assert.ok(programs.has('scene_present'), 'present shader compiled')

  // Build a minimal scene and render
  const ir = {
    camera: { fov: 60, near: 0.1, far: 1000, position: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0] },
    lights: [{ type: 'point', position: [0, 3, 0], direction: [0, -1, 0], color: [1, 1, 1], intensity: 2 }],
    nodes: [
      { id: 'box1', type: 'mesh', parent: null, meshType: 'box', meshParams: {},  material: null,
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } }
    ],
    sdfs: [],
    procedurals: [],
    materials: {},
    settings: { background: [0, 0, 0], ambient: 0.1 }
  }
  const tree = SceneTree.fromIR(ir)
  await renderer.render(tree, { delta: 0.016, elapsed: 0, frame: 0 })

  // Should have: mesh pass + lighting pass + present pass (no post, no SDF)
  assert.ok(executedPasses.length >= 3, `expected >= 3 passes, got ${executedPasses.length}`)
  const meshPass = executedPasses.find(p => p.drawMode === 'triangles')
  assert.ok(meshPass, 'has a mesh pass')
  const lightingPass = executedPasses.find(p => p.id === 'scene_lighting')
  assert.ok(lightingPass, 'has a lighting pass')
  const presentPass = executedPasses.find(p => p.program === 'scene_tonemap_present')
  assert.ok(presentPass, 'has a present pass')
}

// Present pass honours an explicit render target
{
  const { renderer, backend, tree, clock } = await makeRenderer()
  await renderer.render(tree, clock, 'scene_color')
  const present = backend.passes.find(p => p.id === 'scene_tonemap_present')
  assert.ok(present, 'present pass executed')
  assert.strictEqual(present.outputs.color, 'scene_color', 'present targets the texture')
}

// Default target is still the screen
{
  const { renderer, backend, tree, clock } = await makeRenderer()
  await renderer.render(tree, clock)
  const present = backend.passes.find(p => p.id === 'scene_tonemap_present')
  assert.strictEqual(present.outputs.color, 'screen', 'default target is screen')
}

// Targeting a texture does not disturb the G-buffer or lighting stages
{
  const { renderer, backend, tree, clock } = await makeRenderer()
  await renderer.render(tree, clock, 'scene_color')
  const lighting = backend.passes.find(p => p.id === 'scene_lighting')
  assert.ok(lighting, 'lighting pass still runs')
  assert.strictEqual(lighting.outputs.color0, 'scene_lit_color', 'lighting still writes lit colour')
}

// Scene passes are bracketed in a backend frame (WebGPU needs the encoder)
{
  const { renderer, backend, tree, clock } = await makeRenderer()
  await renderer.render(tree, clock, 'scene_color')
  assert.strictEqual(backend.frames, 1, 'beginFrame called once')
  assert.strictEqual(backend.framesEnded, 1, 'endFrame called once')
}

// --- Material feed ---

function treeWithMaterial(material) {
  return SceneTree.fromIR({
    camera: { fov: 60, near: 0.1, far: 1000, position: [0, 0, 5], target: [0, 0, 0] },
    lights: [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    settings: {},
    materials: { m0: material },
    nodes: [{ id: 'n0', type: 'mesh', meshType: 'box', meshParams: {}, material: 'm0', transform: {}, children: [], parent: null }]
  })
}

// A surface-sourced material binds the surface texture as albedo
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithMaterial({ baseColor: [1, 1, 1], albedoSurface: 'o2', pbr: { metallic: 0.5, roughness: 0.5 }, emission: 0 })
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const mesh = backend.passes.find(p => p.program === 'scene_mesh_gbuf')
  assert.ok(mesh, 'mesh pass built')
  assert.strictEqual(mesh.inputs.u_albedoTexture, 'global_o2', 'surface bound as albedo')
  assert.strictEqual(mesh.uniforms.u_hasAlbedoTexture, 1, 'albedo flag on')
}

// A solid material binds the fallback albedo with the flag off — the mesh
// program is shared across passes, so the sampler unit must be assigned
// deterministically every pass (stale units cause GL feedback errors).
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithMaterial({ baseColor: [1, 0, 0], pbr: { metallic: 0, roughness: 1 }, emission: 0 })
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const mesh = backend.passes.find(p => p.program === 'scene_mesh_gbuf')
  assert.strictEqual(mesh.uniforms.u_hasAlbedoTexture, 0, 'albedo flag off')
  assert.strictEqual(mesh.inputs.u_albedoTexture, 'scene_albedo_fallback', 'fallback bound')
}

// Emission strength flows to the G-buffer pass
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithMaterial({ baseColor: [1, 1, 1], pbr: { metallic: 0, roughness: 1 }, emission: 2.5 })
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const mesh = backend.passes.find(p => p.program === 'scene_mesh_gbuf')
  assert.strictEqual(mesh.uniforms.u_emissionStrength, 2.5, 'emission flows')
}

// Surface tint/UV controls and safe PBR bounds reach the mesh pass
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithMaterial({
    baseColor: [0.8, 0.6, 0.4],
    albedoSurface: 'o2',
    uvScale: [3, -2],
    uvOffset: [0.25, 0.5],
    pbr: { metallic: 2, roughness: 0 },
    emission: -3
  })
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const u = backend.passes.find(p => p.program === 'scene_mesh_gbuf').uniforms
  assert.deepStrictEqual(u.u_baseColor, [0.8, 0.6, 0.4, 1], 'surface tint feeds base color')
  assert.deepStrictEqual(u.u_uvScale, [3, -2], 'uvScale flows')
  assert.deepStrictEqual(u.u_uvOffset, [0.25, 0.5], 'uvOffset flows')
  assert.strictEqual(u.u_metallic, 1, 'programmatic metallic clamps to one')
  assert.strictEqual(u.u_roughness, 0.045, 'zero roughness clamps above the GGX singularity')
  assert.strictEqual(u.u_emissionStrength, 0, 'negative emission clamps to zero')
}

// Malformed programmatic IR falls back to finite material uniforms
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithMaterial({
    baseColor: [Number.NaN, 0, 0],
    uvScale: 'bad',
    uvOffset: [Number.POSITIVE_INFINITY, 0],
    pbr: { metallic: Number.NaN, roughness: Number.POSITIVE_INFINITY },
    emission: Number.NaN
  })
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const u = backend.passes.find(p => p.program === 'scene_mesh_gbuf').uniforms
  assert.deepStrictEqual(u.u_baseColor, [1, 1, 1, 1], 'invalid tint falls back white')
  assert.deepStrictEqual(u.u_uvScale, [1, 1], 'invalid uvScale falls back one')
  assert.deepStrictEqual(u.u_uvOffset, [0, 0], 'invalid uvOffset falls back zero')
  assert.strictEqual(u.u_metallic, 0, 'invalid metallic falls back zero')
  assert.strictEqual(u.u_roughness, 1, 'invalid roughness falls back one')
  assert.strictEqual(u.u_emissionStrength, 0, 'invalid emission falls back zero')
}

// Every pass the scene renderer submits carries the mark of its frame state.
//
// WebGL2 applies a pass's colour clear, cull mode, kept depth and typed-array
// vectors only under that mark. A scene pass submitted without it would be
// drawn as a pass of an effect definition is.
{
  for (const [label, tree] of [
    ['a mesh scene', treeWithMaterial({ baseColor: [1, 1, 1], pbr: { metallic: 0, roughness: 1 }, emission: 0 })],
    ['a scene with a reflection probe', treeWithLights(
      [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
      { reflectionProbe: [0, 2, -1], reflectionProbeSize: 64, reflections: 0.8 }
    )],
    ['a scene with a volume and a planar reflection', reflectedVolumeTree()]
  ]) {
    const backend = stubBackend()
    const states = []
    const executePass = backend.executePass
    backend.executePass = function (pass, state) {
      states.push(state)
      return executePass.call(this, pass, state)
    }
    const renderer = new SceneRenderer(backend, null)
    await renderer.initialize(320, 240)
    await renderer.render(tree, { elapsed: 0 }, 'scene_color')
    assert.ok(states.length > 0, `${label}: precondition, the scene submits passes`)
    assert.ok(states.every(state => state?.scenePasses === true),
      `${label}: every pass is submitted under the scene frame state mark`)
  }
}

// Pipeline surfaces are injected into the scene frame state (read side)
{
  const backend = stubBackend()
  const fakePipeline = { surfaces: new Map([['o2', { read: 'ptex_o2_a', write: 'ptex_o2_b' }]]) }
  backend.textures.set('ptex_o2_a', { handle: 'H_o2_read' })
  const renderer = new SceneRenderer(backend, fakePipeline)
  await renderer.initialize(320, 240)
  const tree = treeWithMaterial({ baseColor: [1, 1, 1], albedoSurface: 'o2', pbr: { metallic: 0, roughness: 1 }, emission: 0 })
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  assert.ok(backend.lastFrameState.surfaces, 'frame state has surfaces')
  assert.strictEqual(backend.lastFrameState.surfaces.o2.handle, 'H_o2_read', 'read texture injected under surface name')

  // The surface map is reused frame to frame rather than rebuilt, so a name
  // the pipeline stops publishing has to be deleted from it. Left behind, it
  // would keep resolving to a texture the recompile destroyed.
  const surfaces = backend.lastFrameState.surfaces
  fakePipeline.surfaces = new Map([['o5', { read: 'ptex_o5_a', write: 'ptex_o5_b' }]])
  backend.textures.set('ptex_o5_a', { handle: 'H_o5_read' })
  await renderer.render(tree, { elapsed: 0.016 }, 'scene_color')
  assert.strictEqual(backend.lastFrameState.surfaces, surfaces, 'the map is reused')
  assert.strictEqual(surfaces.o5.handle, 'H_o5_read', 'the new surface is published')
  assert.ok(!('o2' in surfaces), 'the retired surface is gone, not stale')

  // Same count, different name: the pruning cannot be a length comparison.
  fakePipeline.surfaces = new Map([['o7', { read: 'ptex_o7_a', write: 'ptex_o7_b' }]])
  backend.textures.set('ptex_o7_a', { handle: 'H_o7_read' })
  await renderer.render(tree, { elapsed: 0.032 }, 'scene_color')
  assert.strictEqual(surfaces.o7.handle, 'H_o7_read')
  assert.ok(!('o5' in surfaces), 'a same-size swap still retires the old name')
}

// --- Lighting v2 ---

function treeWithLights(lights, settings = {}) {
  return SceneTree.fromIR({
    camera: { fov: 60, near: 0.1, far: 1000, position: [0, 0, 5], target: [0, 0, 0] },
    lights,
    settings,
    materials: {},
    nodes: [{ id: 'n0', type: 'mesh', meshType: 'box', meshParams: {}, transform: {}, children: [], parent: null }]
  })
}

// Spot light uniforms: explicit type, direction, and cone cosines
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithLights([
    { type: 'spot', position: [0, 5, 0], direction: [0, -1, 0], color: [1, 1, 1], intensity: 4, falloff: 1, angle: 30, penumbra: 0.2 }
  ])
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const lighting = backend.passes.find(p => p.id === 'scene_lighting')
  const u = lighting.uniforms
  assert.strictEqual(u['u_lights[0].lightType'], 2, 'spot type = 2')
  assert.deepStrictEqual(u['u_lights[0].direction'], [0, -1, 0], 'spot direction')
  const cosInner = Math.cos(30 * Math.PI / 180)
  const cosOuter = Math.cos(30 * 1.2 * Math.PI / 180)
  assert.ok(Math.abs(u['u_lights[0].cosInner'] - cosInner) < 1e-6, 'inner cone cosine')
  assert.ok(Math.abs(u['u_lights[0].cosOuter'] - cosOuter) < 1e-6, 'outer cone cosine')
}

// Directional and point map to types 1 and 0, position carries the payload
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithLights([
    { type: 'directional', direction: [1, -1, 0], color: [1, 1, 1], intensity: 2 },
    { type: 'point', position: [3, 2, 1], color: [1, 0, 0], intensity: 3, falloff: 1 }
  ])
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const u = backend.passes.find(p => p.id === 'scene_lighting').uniforms
  assert.strictEqual(u['u_lights[0].lightType'], 1, 'directional type = 1')
  assert.deepStrictEqual(u['u_lights[0].direction'], [1, -1, 0], 'directional direction field')
  assert.strictEqual(u['u_lights[1].lightType'], 0, 'point type = 0')
  assert.deepStrictEqual(u['u_lights[1].position'], [3, 2, 1], 'point position')
}

// Hemisphere ambient: scalar ambient produces equal sky/ground (back-compat)
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithLights(
    [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    { ambient: 0.3 }
  )
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const u = backend.passes.find(p => p.id === 'scene_lighting').uniforms
  assert.deepStrictEqual(u.u_skyColor, [0.3, 0.3, 0.3], 'scalar ambient -> sky')
  assert.deepStrictEqual(u.u_groundColor, [0.3, 0.3, 0.3], 'scalar ambient -> ground')
}

// Explicit sky/ground override the scalar
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithLights(
    [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    { ambient: 0.3, sky: [0.4, 0.6, 1.0], ground: [0.3, 0.2, 0.1] }
  )
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const u = backend.passes.find(p => p.id === 'scene_lighting').uniforms
  assert.deepStrictEqual(u.u_skyColor, [0.4, 0.6, 1.0], 'explicit sky')
  assert.deepStrictEqual(u.u_groundColor, [0.3, 0.2, 0.1], 'explicit ground')
}

// Background and point/spot falloff are real lighting controls
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithLights(
    [
      { type: 'point', position: [0, 2, 0], color: [1, 1, 1], intensity: 3, falloff: 0 },
      { type: 'spot', position: [0, 5, 0], direction: [0, -1, 0], color: [1, 1, 1], intensity: 4 }
    ],
    { background: [0.02, 0.03, 0.05] }
  )
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const u = backend.passes.find(p => p.id === 'scene_lighting').uniforms
  assert.deepStrictEqual(u.u_backgroundColor, [0.02, 0.03, 0.05], 'background reaches lighting')
  assert.strictEqual(u['u_lights[0].falloff'], 0, 'explicit zero disables distance falloff')
  assert.strictEqual(u['u_lights[1].falloff'], 1, 'omitted falloff defaults to one')
}

// Exposure reaches the tonemap pass, default 1
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithLights(
    [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    { exposure: 1.8 }
  )
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const tonemap = backend.passes.find(p => p.id === 'scene_tonemap_present')
  assert.strictEqual(tonemap.uniforms.u_exposure, 1.8, 'exposure flows')

  const backend2 = stubBackend()
  const renderer2 = new SceneRenderer(backend2, null)
  await renderer2.initialize(320, 240)
  await renderer2.render(treeWithLights([{ type: 'point', position: [0, 1, 0], color: [1, 1, 1], intensity: 1, falloff: 0 }]), { elapsed: 0 }, 'scene_color')
  const tonemap2 = backend2.passes.find(p => p.id === 'scene_tonemap_present')
  assert.strictEqual(tonemap2.uniforms.u_exposure, 1, 'exposure defaults to 1')
}

// --- SSAO ---

// Default settings run an SSAO pass before lighting, feeding it
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithLights([{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }])
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const ids = backend.passes.map(p => p.id)
  const ssaoIdx = ids.indexOf('scene_ssao_pass')
  const lightIdx = ids.indexOf('scene_lighting')
  assert.ok(ssaoIdx !== -1, 'ssao pass present by default')
  assert.ok(ssaoIdx < lightIdx, 'ssao runs before lighting')
  const ssao = backend.passes[ssaoIdx]
  assert.strictEqual(ssao.outputs.color, 'scene_ssao', 'ssao writes its texture')
  assert.strictEqual(ssao.uniforms.u_radius, 0.75, 'default radius')
  assert.ok(ssao.uniforms.u_viewProj, 'view-projection supplied')
  const lighting = backend.passes[lightIdx]
  assert.strictEqual(lighting.inputs.u_ssao, 'scene_ssao', 'lighting consumes ssao')
  assert.strictEqual(lighting.uniforms.u_ssaoStrength, 1, 'default strength 1')
}

// ssao: 0 skips the pass entirely and neutralizes the strength
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithLights(
    [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    { ssao: 0 }
  )
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  assert.ok(!backend.passes.some(p => p.id === 'scene_ssao_pass'), 'no ssao pass at ssao: 0')
  const lighting = backend.passes.find(p => p.id === 'scene_lighting')
  assert.strictEqual(lighting.uniforms.u_ssaoStrength, 0, 'strength 0 disables in shader')
}

// ssaoRadius flows through
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithLights(
    [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    { ssaoRadius: 1.5, ssao: 0.6 }
  )
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const ssao = backend.passes.find(p => p.id === 'scene_ssao_pass')
  assert.strictEqual(ssao.uniforms.u_radius, 1.5, 'radius flows')
  const lighting = backend.passes.find(p => p.id === 'scene_lighting')
  assert.strictEqual(lighting.uniforms.u_ssaoStrength, 0.6, 'strength flows')
}

// The SSAO kernel rotation is seeded from the fragment's pixel coordinate,
// which under tiled export is TILE-local: every tile restarts the dither at
// phase zero, so the AO noise does not line up across a stitched image. The fix
// is the same one every tile-aware 2D effect applies — add the tile's pixel
// offset into the seed before hashing — so the shader takes a u_tileOffset
// uniform on both backends.
//
// The uniform is not supplied by any pass today: unset it reads as (0, 0) on
// both backends (GL initialises uniforms to zero; the WGSL struct is packed
// into a zeroed buffer), and `+ 0.0` leaves the seed bit-identical, which is
// what keeps the untiled cross-backend parity gates where they were.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)

  const glsl = renderer.gbufferConfig.getSSAOShader('glsl')
  assert.ok(/uniform\s+vec2\s+u_tileOffset\s*;/.test(glsl),
    'GLSL SSAO declares u_tileOffset')
  assert.ok(/ign\(gl_FragCoord\.xy \+ u_tileOffset\)/.test(glsl),
    'GLSL SSAO seeds the rotation hash with the tile-offset pixel coordinate')

  const wgsl = renderer.gbufferConfig.getSSAOShader('wgsl')
  assert.ok(/u_tileOffset:\s*vec2f,/.test(wgsl),
    'WGSL SSAO struct carries u_tileOffset')
  assert.ok(/ign\(input\.v_texCoord \* vec2f\(textureDimensions\(u_depth\)\) \+ params\.u_tileOffset\)/.test(wgsl),
    'WGSL SSAO seeds the rotation hash with the tile-offset pixel coordinate')
}

// --- SSR + environment ---

// Default settings run SSR between lighting and tonemap; tonemap reads it
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithLights([{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }])
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const ids = backend.passes.map(p => p.id)
  const ssrIdx = ids.indexOf('scene_ssr_pass')
  assert.ok(ssrIdx !== -1, 'ssr pass present by default')
  assert.ok(ids.indexOf('scene_lighting') < ssrIdx, 'ssr after lighting')
  assert.ok(ssrIdx < ids.indexOf('scene_tonemap_present'), 'ssr before tonemap')
  const ssr = backend.passes[ssrIdx]
  assert.strictEqual(ssr.inputs.u_litColor, 'scene_lit_color', 'ssr reads lit color')
  assert.strictEqual(ssr.outputs.color, 'scene_reflect_color', 'ssr writes reflect texture')
  assert.strictEqual(ssr.uniforms.u_reflStrength, 1, 'default strength')
  const tonemap = backend.passes.find(p => p.id === 'scene_tonemap_present')
  assert.strictEqual(tonemap.inputs.u_texture, 'scene_reflect_color', 'tonemap reads ssr output')
}

// reflections: 0 skips SSR and tonemap reads lit color directly
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithLights(
    [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    { reflections: 0 }
  )
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  assert.ok(!backend.passes.some(p => p.id === 'scene_ssr_pass'), 'no ssr pass at reflections: 0')
  const tonemap = backend.passes.find(p => p.id === 'scene_tonemap_present')
  assert.strictEqual(tonemap.inputs.u_texture, 'scene_lit_color', 'tonemap reads lit directly')
}

// An explicit reflector renders an isolated mirrored scene and composites it
// before SSR; the receiver itself is omitted from both mirrored geometry and
// SSR so screen-space artifacts cannot fill its underhangs.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  assert.ok(backend.textures.has('scene_planar_gbuf_albedo_metallic'), 'planar G-buffer allocated')
  assert.ok(backend.textures.has('scene_planar_lit'), 'planar lighting target allocated')

  const tree = SceneTree.fromIR({
    camera: {
      fov: 52,
      near: 0.1,
      far: 1000,
      position: [0, 3.2, -8.5],
      target: [0, 0.6, 0],
      up: [0, 1, 0]
    },
    lights: [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    settings: { reflections: 0.65 },
    materials: {
      floor: { baseColor: [0.6, 0.6, 0.6], pbr: { metallic: 0.9, roughness: 0.2 } }
    },
    nodes: [
      {
        id: 'floor',
        type: 'mesh',
        meshType: 'plane',
        meshParams: { width: 20, height: 20 },
        material: 'floor',
        planarReflection: true,
        transform: { position: [0, -0.6, 0] },
        parent: null,
        children: []
      },
      {
        id: 'box',
        type: 'mesh',
        meshType: 'box',
        meshParams: {},
        transform: { position: [0, 0, 0] },
        parent: null,
        children: []
      }
    ]
  })
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')

  const planarMeshes = backend.passes.filter(p => p.program === 'scene_mesh_gbuf' && p.id === 'scene_planar_gbuf_pass')
  assert.strictEqual(planarMeshes.length, 1, 'only the non-reflector mesh is mirrored')
  assert.strictEqual(planarMeshes[0].outputs.color0, 'scene_planar_gbuf_albedo_metallic')
  assert.strictEqual(planarMeshes[0].uniforms.u_clipEnabled, 1)
  assert.strictEqual(planarMeshes[0].cullMode, 'none')

  const planarLighting = backend.passes.find(p => p.id === 'scene_planar_lighting')
  assert.ok(planarLighting, 'mirrored G-buffer is lit')
  assert.strictEqual(planarLighting.inputs.u_normalRoughness, 'scene_planar_gbuf_normal_roughness')
  assert.strictEqual(planarLighting.outputs.color0, 'scene_planar_lit')
  assert.ok(Math.abs(planarLighting.uniforms.u_cameraPos[1] - -4.4) < 1e-5, 'camera position mirrors across floor')

  const ssr = backend.passes.find(p => p.id === 'scene_ssr_pass')
  assert.strictEqual(ssr.inputs.u_litColor, 'scene_lit_color')
  assert.strictEqual(ssr.inputs.u_planarReflection, 'scene_planar_lit', 'reflection stage samples mirrored lighting')
  assert.strictEqual(ssr.uniforms.u_reflStrength, 0.65)
  assert.strictEqual(ssr.uniforms.u_reflectionViewProj, renderer._reflectionViewProj)
  assert.strictEqual(ssr.uniforms.u_planarEnabled, 1, 'SSR suppresses the planar receiver')
  assert.ok(Math.abs(ssr.uniforms.u_planePoint[1] - -0.6) < 1e-5)
}

// A camera straight above a tilted mirror: the mirrored camera is the mirror
// image of the view the main camera draws, image top included. A view V
// mirrors to flipX * V * mirror, where flipX undoes the handedness the mirror
// reverses.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = SceneTree.fromIR({
    camera: { fov: 52, near: 0.1, far: 1000, position: [0, 5, 0], target: [0, 0, 0] },
    lights: [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    settings: { reflections: 0.65 },
    materials: {
      floor: { baseColor: [0.6, 0.6, 0.6], pbr: { metallic: 0.9, roughness: 0.2 } }
    },
    nodes: [
      {
        id: 'floor',
        type: 'mesh',
        meshType: 'plane',
        meshParams: { width: 20, height: 20 },
        material: 'floor',
        planarReflection: true,
        transform: { position: [0, -0.6, 0], rotation: [20, 0, 35] },
        parent: null,
        children: []
      },
      {
        id: 'box',
        type: 'mesh',
        meshType: 'box',
        meshParams: {},
        transform: { position: [0, 0, 0] },
        parent: null,
        children: []
      }
    ]
  })
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')

  const [nx, ny, nz] = renderer._planeNormal
  const d = -renderer._clipPlane[3]
  const mirror = mat4.fromValues(
    1 - 2 * nx * nx, -2 * nx * ny, -2 * nx * nz, 0,
    -2 * nx * ny, 1 - 2 * ny * ny, -2 * ny * nz, 0,
    -2 * nx * nz, -2 * ny * nz, 1 - 2 * nz * nz, 0,
    2 * d * nx, 2 * d * ny, 2 * d * nz, 1)
  const flipX = mat4.fromValues(-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)
  // Looking straight down, the image top is -Z.
  const view = mat4.lookAt(mat4.create(), [0, 5, 0], [0, 0, 0], [0, 0, -1])
  const expected = mat4.create()
  mat4.multiply(expected, view, mirror)
  mat4.multiply(expected, flipX, expected)
  mat4.multiply(expected, perspectiveMatrix(mat4.create(), 52, 320 / 240, 0.1, 1000), expected)
  for (let i = 0; i < 16; i++) {
    assert.ok(Math.abs(renderer._reflectionViewProj[i] - expected[i]) < 1e-4,
      `the mirrored view of a camera aimed straight down: element ${i} is ` +
      `${renderer._reflectionViewProj[i]}, expected ${expected[i]}`)
  }
}

// The global reflection switch disables both SSR and the extra planar render.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = SceneTree.fromIR({
    camera: { position: [0, 3, -5], target: [0, 0, 0] },
    lights: [],
    settings: { reflections: 0 },
    materials: {},
    nodes: [{
      id: 'floor',
      type: 'mesh',
      meshType: 'plane',
      meshParams: {},
      planarReflection: true,
      transform: {},
      parent: null,
      children: []
    }]
  })
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  assert.ok(!backend.passes.some(p => p.id.startsWith('scene_planar_')), 'no planar work at reflections: 0')
}

// An environment surface feeds the single deferred IBL stage. SSR adds only
// valid local hits and must not double the environment contribution.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = SceneTree.fromIR({
    camera: { fov: 60, near: 0.1, far: 1000, position: [0, 0, 5], target: [0, 0, 0] },
    lights: [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    settings: {},
    materials: {},
    nodes: [{ id: 'n0', type: 'mesh', meshType: 'box', meshParams: {}, transform: {}, children: [], parent: null }],
    environment: { surface: 'o3', intensity: 0.5 }
  })
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const lighting = backend.passes.find(p => p.id === 'scene_lighting')
  assert.strictEqual(lighting.inputs.u_envTexture, 'global_o3', 'lighting samples environment')
  assert.strictEqual(lighting.uniforms.u_envIntensity, 0.5, 'env intensity flows to lighting')
  const ssr = backend.passes.find(p => p.id === 'scene_ssr_pass')
  assert.ok(!('u_envTexture' in ssr.inputs), 'ssr does not resample the environment')
  assert.ok(!('u_envIntensity' in ssr.uniforms), 'ssr does not double environment intensity')
}

// Without an environment the intensity is zero and a fallback is bound
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = treeWithLights([{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }])
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const lighting = backend.passes.find(p => p.id === 'scene_lighting')
  assert.strictEqual(lighting.uniforms.u_envIntensity, 0, 'no env -> intensity 0')
  assert.strictEqual(lighting.inputs.u_envTexture, 'scene_albedo_fallback', 'fallback bound for the declaration')
}

// A scene-owned filtered environment follows live scene edits and releases its
// GPU texture when the authored environment goes away.
{
  const backend = stubBackend()
  backend.textures.set('global_o3_read', { width: 128, height: 64, format: 'rgba16f' })
  const copies = []
  backend.copyTexture = (source, target) => {
    assert.ok(backend.textures.has(target), 'environment copy target must exist')
    copies.push([source, target])
  }
  const renderer = new SceneRenderer(backend, {
    surfaces: new Map([['o3', { read: 'global_o3_read' }]])
  })
  await renderer.initialize(320, 240)
  const tree = treeWithLights([])
  tree.environment = { surface: 'o3', intensity: 1 }
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  assert.deepStrictEqual(copies, [['global_o3_read', 'scene_environment_filtered']])
  assert.strictEqual(backend.passes.find(p => p.id === 'scene_lighting').inputs.u_envTexture,
    'scene_environment_filtered')
  renderer.dispose()
  assert.ok(!backend.textures.has('scene_environment_filtered'),
    'dispose releases the filtered environment')
  await renderer.initialize(320, 240)
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  assert.ok(backend.textures.has('scene_environment_filtered'),
    'reinitializing at the same source size recreates the filtered environment')
  tree.environment = null
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  assert.ok(!backend.textures.has('scene_environment_filtered'),
    'live editing away an environment releases the scene-owned filtered copy')
}

// No pass may declare more draw buffers than its program writes outputs.
//
// The zero-mesh G-buffer clears drew a fullscreen triangle with scene_present,
// which declares a single @location(0) output, against drawBuffers: 4. WebGPU
// rejects that pipeline outright at interface-matching; WebGL2 accepts it and
// leaves attachments 1-3 undefined rather than cleared, so the lighting pass
// then reads garbage normals and positions.
{
  const FRAGMENT_OUTPUTS = { scene_present: 1, scene_tonemap: 1 }
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)

  // A scene with lights but no meshes takes every zero-mesh clear path.
  const tree = treeWithLights([{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }])
  tree.getMeshNodes = () => []
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')

  for (const pass of backend.passes) {
    const outputs = FRAGMENT_OUTPUTS[pass.program]
    if (outputs === undefined) continue
    const declared = pass.drawBuffers ?? 1
    assert.ok(declared <= outputs,
      `pass '${pass.id}' declares drawBuffers: ${declared} but program '${pass.program}' writes ${outputs} output(s)`)
  }

  // And the G-buffer is genuinely cleared rather than partly overwritten.
  assert.ok(backend.clearedTextures.length >= 4,
    `expected the four G-buffer targets to be cleared, got ${JSON.stringify(backend.clearedTextures)}`)
}

// Mesh passes state their cull mode explicitly.
//
// Left undefined, the two backends disagree by default: WebGL2 enables
// CULL_FACE and culls back faces, while the WebGPU MRT pipeline sets no
// cullMode at all and so renders double-sided. Every G-buffer fill is MRT, so
// the whole scene was single-sided on one backend and double-sided on the
// other, which changes normals, SSAO and reflections downstream.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = SceneTree.fromIR({
    camera: { fov: 60, near: 0.1, far: 100, position: [0, 0, 5], target: [0, 0, 0] },
    lights: [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    materials: [],
    settings: {},
    nodes: [{ id: 'n0', type: 'mesh', meshType: 'box', meshParams: {}, transform: {}, children: [], parent: null }]
  })
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const meshPass = backend.passes.find(p => p.program === 'scene_mesh_gbuf')
  assert.ok(meshPass, 'a mesh G-buffer pass was submitted')
  assert.ok(meshPass.cullMode !== undefined,
    'mesh passes must state cullMode explicitly so both backends agree')
  assert.strictEqual(meshPass.cullMode, 'back', 'default matches WebGL2 back-face culling')
}

// Mesh passes are built once per node and mutated, not reallocated per frame.
//
// The project bans per-frame allocation in render loops, and Pipeline builds
// its passes once at compile time. buildMeshPasses rebuilt everything on every
// frame instead: a full JSON.stringify of the mesh params per mesh even on the
// geometry cache-hit path, a mat4.create for the normal matrix, four template
// literals for texture names, an array spread for the base colour, and three
// object literals.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = SceneTree.fromIR({
    camera: { fov: 60, near: 0.1, far: 100, position: [0, 0, 5], target: [0, 0, 0] },
    lights: [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    materials: [],
    settings: {},
    nodes: [
      { id: 'a', type: 'mesh', meshType: 'box', meshParams: {}, transform: {}, children: [], parent: null },
      { id: 'b', type: 'mesh', meshType: 'sphere', meshParams: { radius: 2 }, transform: {}, children: [], parent: null }
    ]
  })
  const meshNodes = tree.getMeshNodes()
  const camera = cameraNodeOf(tree)

  // Snapshotted: the returned LIST is reused too, so holding the array itself
  // would make every identity assertion below trivially true.
  const first = [...renderer.meshRenderer.buildMeshPasses(meshNodes, [], camera, 320, 240, {})]
  const second = [...renderer.meshRenderer.buildMeshPasses(meshNodes, [], camera, 320, 240, {})]

  assert.strictEqual(first.length, 2, 'two mesh passes')
  for (let i = 0; i < first.length; i++) {
    assert.strictEqual(first[i], second[i], `pass ${i} must be reused between frames, not rebuilt`)
    assert.strictEqual(first[i].uniforms, second[i].uniforms, `pass ${i} uniforms must be reused`)
    assert.strictEqual(first[i].uniforms.u_normalMatrix, second[i].uniforms.u_normalMatrix,
      `pass ${i} normal matrix must be written into a reused buffer`)
    assert.strictEqual(first[i].inputs, second[i].inputs, `pass ${i} inputs must be reused`)
  }
}

// dispose() releases the mesh geometry textures too.
//
// It destroyed only ALL_TEXTURES and the probe targets, never the
// global_<meshId>_{positions,normals,uvs} uploaded per distinct geometry. The
// renderer is reused across recompiles on the same backend, so editing
// mesh("sphere", segments: N) interned a new cache entry and three new
// textures for every distinct N, for the lifetime of the backend.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = SceneTree.fromIR({
    camera: { fov: 60, near: 0.1, far: 100, position: [0, 0, 5], target: [0, 0, 0] },
    lights: [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    materials: [],
    settings: {},
    nodes: [{ id: 'a', type: 'mesh', meshType: 'box', meshParams: {}, transform: {}, children: [], parent: null }]
  })
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')

  const meshTextures = [...backend.textures.keys()].filter(id => /_positions$|_normals$|_uvs$/.test(id))
  assert.ok(meshTextures.length >= 3, `precondition: geometry textures were uploaded (${meshTextures.length})`)

  renderer.dispose()

  const leaked = [...backend.textures.keys()].filter(id => /_positions$|_normals$|_uvs$/.test(id))
  assert.deepStrictEqual(leaked, [], `dispose() left mesh geometry textures behind: ${leaked.join(', ')}`)
}

const GBUF_OUTPUTS = {
  color0: 'scene_gbuf_albedo_metallic',
  color1: 'scene_gbuf_normal_roughness',
  color2: 'scene_gbuf_position_emission',
  color3: 'scene_gbuf_depth'
}

const PLANAR_GBUF_OUTPUTS = {
  color0: 'scene_planar_gbuf_albedo_metallic',
  color1: 'scene_planar_gbuf_normal_roughness',
  color2: 'scene_planar_gbuf_position_emission',
  color3: 'scene_planar_gbuf_depth'
}

const PROBE_GBUF_OUTPUTS = {
  color0: 'scene_probe_gbuf_albedo_metallic',
  color1: 'scene_probe_gbuf_normal_roughness',
  color2: 'scene_probe_gbuf_position_emission',
  color3: 'scene_probe_gbuf_depth'
}

const PLANAR_PASS_ID = 'scene_planar_gbuf_pass'

function volumeTree(nodes, materials = {}, settings = {}) {
  return SceneTree.fromIR({
    camera: { fov: 60, near: 0.1, far: 100, position: [0, 0, 5], target: [0, 0, 0] },
    lights: [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    materials,
    settings,
    nodes
  })
}

/** A reflector plane under a volume, the fixture every Phase 4 case shares. */
function reflectedVolumeTree(extraNodes = [], settings = {}) {
  return volumeTree([
    {
      id: 'mirror',
      type: 'mesh',
      meshType: 'plane',
      meshParams: { width: 16, height: 16 },
      transform: {},
      planarReflection: true,
      children: [],
      parent: null
    },
    { id: 'cloud', type: 'volume', surface: 'vol0', threshold: 0.5, transform: { position: [0, 1.5, 0] }, children: [], parent: null },
    ...extraNodes
  ], {}, settings)
}

// A volume is not a mesh, but it does reach the G-buffer: its bounding box is
// rasterized as a triangles MRT pass so both backends attach a depth buffer,
// and the marcher fills the same four targets a mesh fills.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = volumeTree([
    { id: 'cloud', type: 'volume', surface: 'vol3', threshold: 0.4, transform: {}, children: [], parent: null }
  ])
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')

  assert.strictEqual(tree.getMeshNodes().length, 0, 'a volume is never a mesh node')
  assert.strictEqual(tree.getVolumeNodes().length, 1, 'the volume is reachable on its own accessor')
  assert.deepStrictEqual(
    backend.passes.filter(p => p.program === 'scene_mesh_gbuf'), [],
    'no mesh pass is built for a volume node')

  assert.ok(backend.programs.has('scene_volume_gbuf'), 'the volume fill program is compiled up front')

  const volumePasses = backend.passes.filter(p => p.program === 'scene_volume_gbuf')
  assert.strictEqual(volumePasses.length, 1, 'one pass per volume node')
  const pass = volumePasses[0]
  assert.strictEqual(pass.drawMode, 'triangles', 'triangles is what buys the depth attachment on both backends')
  assert.strictEqual(pass.cullMode, 'front',
    'back faces only: one fragment per pixel, and still drawn with the camera inside the box')
  assert.strictEqual(pass.drawBuffers, 4, 'writes the whole G-buffer')
  assert.strictEqual(pass.count, 36, 'a non-indexed unit box')
  assert.deepStrictEqual(pass.outputs, GBUF_OUTPUTS, 'the same four targets the mesh pass writes')
  assert.strictEqual(pass.inputs.u_volumeAtlas, 'global_vol3', 'binds the node\'s own atlas')
  assert.ok(/^global_scene_mesh_\d+_positions$/.test(pass.inputs.u_positions), 'box geometry from the shared cache')
  assert.ok(/^global_scene_mesh_\d+_normals$/.test(pass.inputs.u_normals), 'box normals bound')
  assert.ok(/^global_scene_mesh_\d+_uvs$/.test(pass.inputs.u_uvs), 'box uvs bound')
  assert.strictEqual(pass.uniforms.u_threshold, 0.4, 'the node\'s iso level reaches the marcher')
  assert.strictEqual(pass.uniforms.u_mode, 0, 'a node with no mode marches the smooth isosurface')
  assert.strictEqual(pass.uniforms.u_volumeSize, 64, 'the global vol atlases are 64 cubed')
  assert.strictEqual(pass.uniforms.u_invModelMatrix.length, 16, 'world -> local for the ray')
  assert.strictEqual(pass.uniforms.u_normalMatrix.length, 16, 'local -> world for the gradient')
  assert.deepStrictEqual(
    Array.from(pass.uniforms.u_cameraPos), [0, 0, 5],
    'the ray origin is the camera')

  // A volume-only scene must clear the G-buffer exactly once, and the volume
  // pass itself is what does it — clearTexture would land ahead of the frame's
  // recorded work on WebGPU.
  assert.strictEqual(pass.clear, true, 'the first content pass clears')
  assert.deepStrictEqual(backend.clearedTextures, [], 'no separate zero-content clear when a volume drew')

  assert.ok(backend.passes.some(p => p.id === 'scene_lighting'), 'the frame still completes')
  assert.ok(
    backend.passes.indexOf(pass) < backend.passes.findIndex(p => p.id === 'scene_lighting'),
    'the volume fills the G-buffer before lighting reads it')
}

// mode reaches the marcher as u_mode, and it is per NODE — not per program.
// Two volumes in one scene with different modes must produce two passes of the
// SAME program carrying different uniform values, or the second would silently
// march the first one's algorithm.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = volumeTree([
    { id: 'blocky', type: 'volume', surface: 'vol0', threshold: 0.5, mode: 'voxel', transform: {}, children: [], parent: null },
    { id: 'smooth', type: 'volume', surface: 'vol1', threshold: 0.5, mode: 'smooth', transform: {}, children: [], parent: null }
  ])
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')

  const volumePasses = backend.passes.filter(p => p.program === 'scene_volume_gbuf')
  assert.strictEqual(volumePasses.length, 2, 'one pass per volume node')
  assert.deepStrictEqual(
    volumePasses.map(p => p.program), ['scene_volume_gbuf', 'scene_volume_gbuf'],
    'mode is a uniform, not a second program')
  assert.deepStrictEqual(
    volumePasses.map(p => p.uniforms.u_mode), [1, 0],
    'each node carries its own mode into the uniform')

  // The pass-state reuse pattern is what makes that non-trivial: uniforms
  // objects are rewritten in place per frame, so a mode written once and never
  // rewritten would leak into the next node reusing the same state.
  const modes = new Set(volumePasses.map(p => p.uniforms))
  assert.strictEqual(modes.size, 2, 'the two nodes hold distinct uniform objects')
}

// An unknown mode string can only arrive from a hand-built tree — the compiler
// rejects it — and must not become an out-of-range uniform the shader branches
// on unpredictably.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = volumeTree([
    { id: 'odd', type: 'volume', surface: 'vol0', threshold: 0.5, mode: 'blocky', transform: {}, children: [], parent: null }
  ])
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  const pass = backend.passes.find(p => p.program === 'scene_volume_gbuf')
  assert.strictEqual(pass.uniforms.u_mode, 0, 'an unrecognized mode falls back to the smooth default')
}

// Volume passes run after mesh passes, and only the very first pass into the
// G-buffer clears it. Depth handles the real compositing; the order is fixed so
// the clear decision is deterministic.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = volumeTree([
    { id: 'ground', type: 'mesh', meshType: 'plane', meshParams: {}, transform: {}, children: [], parent: null },
    { id: 'cloud', type: 'volume', surface: 'vol1', threshold: 0.5, transform: {}, children: [], parent: null },
    { id: 'smoke', type: 'volume', surface: 'vol2', threshold: 0.5, transform: {}, children: [], parent: null }
  ])
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')

  const gbufPasses = backend.passes.filter(
    p => p.program === 'scene_mesh_gbuf' || p.program === 'scene_volume_gbuf'
  )
  assert.deepStrictEqual(
    gbufPasses.map(p => p.program),
    ['scene_mesh_gbuf', 'scene_volume_gbuf', 'scene_volume_gbuf'],
    'volumes execute after meshes into the same G-buffer')
  assert.deepStrictEqual(
    gbufPasses.map(p => p.clear), [true, false, false],
    'only the first content pass clears')
  assert.deepStrictEqual(
    gbufPasses.map(p => p.outputs), [GBUF_OUTPUTS, GBUF_OUTPUTS, GBUF_OUTPUTS],
    'one G-buffer, one depth attachment')
  // Not cosmetic: the WebGL2 backend keys its MRT framebuffer — and therefore
  // the depth renderbuffer attached to it — on `mrt_${pass.id}_${outputs}`.
  // Distinct ids over identical outputs gave mesh and volume passes separate
  // depth buffers, so the volume tested against depth the mesh never wrote and
  // vanished entirely on WebGL2 while rendering correctly on WebGPU (which keys
  // its depth texture by size).
  assert.strictEqual(
    new Set(gbufPasses.map(p => p.id)).size, 1,
    `mesh and volume passes must share one framebuffer: ${gbufPasses.map(p => p.id).join(', ')}`)
  assert.deepStrictEqual(
    gbufPasses.slice(1).map(p => p.inputs.u_volumeAtlas), ['global_vol1', 'global_vol2'],
    'each volume binds its own atlas')
  assert.deepStrictEqual(backend.clearedTextures, [], 'the mesh pass already cleared')
}

// A volume belongs in the planar reflection: the mirrored G-buffer is a second
// view of the whole scene, not a mesh-only one. Same mirrored camera, same
// planar targets, same clip plane — and the SAME pass id the planar mesh passes
// use, because the WebGL2 MRT framebuffer (and the depth renderbuffer hanging
// off it) is keyed on `mrt_${pass.id}_${outputs}`.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = reflectedVolumeTree([
    { id: 'box', type: 'mesh', meshType: 'box', meshParams: {}, transform: { position: [0, 1.5, 0] }, children: [], parent: null }
  ])
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')

  const mainVolume = backend.passes.filter(
    p => p.program === 'scene_volume_gbuf' && p.outputs.color0 === GBUF_OUTPUTS.color0
  )
  assert.strictEqual(mainVolume.length, 1, 'still exactly one volume pass into the main G-buffer')

  const planarPasses = backend.passes.filter(p => p.id === PLANAR_PASS_ID)
  const planarVolume = planarPasses.filter(p => p.program === 'scene_volume_gbuf')
  assert.strictEqual(planarVolume.length, 1, 'the volume is drawn into the mirrored G-buffer too')
  const pass = planarVolume[0]
  assert.deepStrictEqual(pass.outputs, PLANAR_GBUF_OUTPUTS, 'into the planar targets')
  assert.strictEqual(pass.id, PLANAR_PASS_ID,
    'the planar volume pass shares the planar mesh pass id, or it gets its own depth buffer')
  assert.strictEqual(
    new Set(planarPasses.map(p => p.id)).size, 1,
    'one framebuffer, one depth buffer, for the whole mirrored G-buffer group')
  assert.strictEqual(pass.uniforms.u_clipEnabled, 1, 'the reflector plane clips the march')
  assert.strictEqual(pass.uniforms.u_clipPlane, renderer._clipPlane, 'and it is the reflector\'s own plane')
  assert.deepStrictEqual(
    Array.from(pass.uniforms.u_cameraPos),
    Array.from(renderer._reflectionCamera._position),
    'the marched ray starts at the mirrored eye')
  // Derived, not copied from the mesh path: the reflection camera is built by
  // lookAt from mirrored position/target/up, which is a proper rigid transform
  // (det +1), so nothing about the mirrored view flips triangle winding. Back
  // faces stay back faces, and 'front' remains both one-fragment-per-pixel and
  // robust to the mirrored eye landing inside the box.
  assert.strictEqual(pass.cullMode, 'front', 'the mirrored view does not flip the box winding')

  // Exactly one clear across the whole mirrored group, and it is a draw, not a
  // clearTexture — the mesh drew first here.
  assert.deepStrictEqual(
    planarPasses.map(p => p.clear), [true, false],
    'the first planar pass clears and no other does')
  assert.ok(
    !backend.clearedTextures.some(id => id.startsWith('scene_planar_')),
    'no separate zero-content clear when the mirrored group drew')
}

// The mirrored group's clear is a property of the GROUP, not of the mesh list:
// a reflector with nothing but a volume above it must still clear exactly once,
// and the volume pass is what does it.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  await renderer.render(reflectedVolumeTree(), { elapsed: 0 }, 'scene_color')

  const planarPasses = backend.passes.filter(p => p.id === PLANAR_PASS_ID)
  assert.strictEqual(planarPasses.length, 1, 'the reflector itself is excluded, so only the volume is mirrored')
  assert.strictEqual(planarPasses[0].program, 'scene_volume_gbuf')
  assert.strictEqual(planarPasses[0].clear, true, 'the volume pass is the first into the mirrored G-buffer')
  assert.ok(
    !backend.clearedTextures.some(id => id.startsWith('scene_planar_')),
    'a volume that drew must suppress the zero-content clear')
}

// ...and with neither, the zero-content branch still fires exactly once.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = volumeTree([
    { id: 'mirror', type: 'mesh', meshType: 'plane', meshParams: {}, transform: {}, planarReflection: true, children: [], parent: null }
  ])
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  assert.deepStrictEqual(
    backend.clearedTextures.filter(id => id.startsWith('scene_planar_')),
    Object.values(PLANAR_GBUF_OUTPUTS),
    'nothing mirrored, so the four planar targets are zeroed directly')
}

// The probe is six views of the scene. Volumes come along on every face, into
// that face's own G-buffer group.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = volumeTree(
    [
      { id: 'ground', type: 'mesh', meshType: 'plane', meshParams: {}, transform: {}, children: [], parent: null },
      { id: 'cloud', type: 'volume', surface: 'vol0', threshold: 0.5, transform: {}, children: [], parent: null }
    ],
    {},
    { reflectionProbe: [0, 1, 0], reflectionProbeSize: 64 }
  )
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')

  for (let face = 0; face < 6; face++) {
    const id = `scene_probe_gbuf_face_${face}`
    const facePasses = backend.passes.filter(p => p.id === id)
    assert.deepStrictEqual(
      facePasses.map(p => p.program), ['scene_mesh_gbuf', 'scene_volume_gbuf'],
      `face ${face} fills its G-buffer from meshes AND volumes`)
    assert.deepStrictEqual(facePasses[1].outputs, PROBE_GBUF_OUTPUTS, `face ${face} volume writes the probe targets`)
    assert.strictEqual(facePasses[1].uniforms.u_clipEnabled, 0, `face ${face} has no clip plane`)
    assert.deepStrictEqual(facePasses.map(p => p.clear), [true, false], `face ${face} clears exactly once`)
  }
  assert.ok(
    !backend.clearedTextures.some(id => id.startsWith('scene_probe_')),
    'no separate zero-content clear when a face drew')

  // Amortization is unchanged: after priming, one face per frame, volumes
  // included.
  backend.passes.length = 0
  await renderer.render(tree, { elapsed: 0.016 }, 'scene_color')
  const drawnFaces = backend.passes.filter(p => /^scene_probe_gbuf_face_\d+$/.test(p.id))
  assert.deepStrictEqual(
    drawnFaces.map(p => p.program), ['scene_mesh_gbuf', 'scene_volume_gbuf'],
    'one face per frame after priming, still carrying the volume')
}

// A probe face with only a volume in front of it clears from the volume pass.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = volumeTree(
    [{ id: 'cloud', type: 'volume', surface: 'vol0', threshold: 0.5, transform: {}, children: [], parent: null }],
    {},
    { reflectionProbe: [0, 0, 0], reflectionProbeSize: 32 }
  )
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  for (let face = 0; face < 6; face++) {
    const facePasses = backend.passes.filter(p => p.id === `scene_probe_gbuf_face_${face}`)
    assert.deepStrictEqual(facePasses.map(p => p.clear), [true], `face ${face}: the volume pass clears`)
  }
  assert.ok(
    !backend.clearedTextures.some(id => id.startsWith('scene_probe_')),
    'a volume that drew must suppress the zero-content clear')
}

// A scene with a reflector, a probe and a volume builds all three G-buffer
// groups, and each group is internally consistent.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = reflectedVolumeTree(
    [{ id: 'ball', type: 'mesh', meshType: 'sphere', meshParams: {}, transform: { position: [2, 1, 0] }, children: [], parent: null }],
    { reflectionProbe: [0, 1.5, 0], reflectionProbeSize: 32 }
  )
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')

  const volumePasses = backend.passes.filter(p => p.program === 'scene_volume_gbuf')
  assert.strictEqual(volumePasses.length, 8, 'main + planar + six probe faces')
  const byOutputs = new Map()
  for (const pass of volumePasses) {
    const key = pass.outputs.color0
    byOutputs.set(key, (byOutputs.get(key) || 0) + 1)
  }
  assert.strictEqual(byOutputs.get(GBUF_OUTPUTS.color0), 1)
  assert.strictEqual(byOutputs.get(PLANAR_GBUF_OUTPUTS.color0), 1)
  assert.strictEqual(byOutputs.get(PROBE_GBUF_OUTPUTS.color0), 6)

  // Each variant is a distinct, reused pass object: one pass mutated across
  // variants would carry the last variant's outputs into every earlier one.
  assert.strictEqual(new Set(volumePasses).size, 8, 'one pass object per variant, not one object reused across variants')
  assert.strictEqual(new Set(volumePasses.map(p => p.id)).size, 8, 'and one pass id per variant')
}

// Material uniforms on a volume are the mesh material set. surface() albedo is
// rejected upstream, so a volume never carries an albedo texture.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = volumeTree(
    [{ id: 'cloud', type: 'volume', surface: 'vol0', threshold: 0.5, material: 'mat0', transform: {}, children: [], parent: null }],
    { mat0: { baseColor: [0.2, 0.7, 0.3], pbr: { metallic: 0.4, roughness: 0.25 }, emission: 1.5 } }
  )
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')

  const pass = backend.passes.find(p => p.program === 'scene_volume_gbuf')
  assert.deepStrictEqual(pass.uniforms.u_baseColor, [0.2, 0.7, 0.3, 1], 'solid() colour')
  assert.strictEqual(pass.uniforms.u_metallic, 0.4)
  assert.strictEqual(pass.uniforms.u_roughness, 0.25)
  assert.strictEqual(pass.uniforms.u_emissionStrength, 1.5)
  assert.strictEqual(pass.uniforms.u_hasMaterial, 1, 'the material replaces the atlas-derived albedo')
  assert.strictEqual(pass.inputs.u_albedoTexture, undefined, 'a volume has no UVs and no albedo texture')
}

// Without a material the marcher falls back to the atlas RGB, so the shader
// needs to know which case it is in.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = volumeTree([
    { id: 'cloud', type: 'volume', surface: 'vol0', threshold: 0.5, transform: {}, children: [], parent: null }
  ])
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')

  const pass = backend.passes.find(p => p.program === 'scene_volume_gbuf')
  assert.strictEqual(pass.uniforms.u_hasMaterial, 0, 'no material: atlas RGB drives albedo')
  assert.strictEqual(pass.uniforms.u_metallic, 0, 'internMaterial defaults')
  assert.strictEqual(pass.uniforms.u_roughness, 1)
  assert.strictEqual(pass.uniforms.u_emissionStrength, 0)
}

// Volume passes follow the mesh convention: built once per node and rewritten
// in place. Rebuilding them per frame allocated matrices, texture-name strings
// and three object literals per volume per frame.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = volumeTree([
    { id: 'a', type: 'volume', surface: 'vol0', threshold: 0.5, transform: {}, children: [], parent: null },
    { id: 'b', type: 'volume', surface: 'vol1', threshold: 0.6, transform: {}, children: [], parent: null }
  ])
  const volumeNodes = tree.getVolumeNodes()
  const camera = cameraNodeOf(tree)

  // Snapshotted for the same reason as the mesh case: the list is reused, so
  // the array itself must not stand in for the passes it held.
  const first = [...renderer.volumeRenderer.buildVolumePasses(volumeNodes, {}, camera, 320, 240, {})]
  const second = [...renderer.volumeRenderer.buildVolumePasses(volumeNodes, {}, camera, 320, 240, {})]

  assert.strictEqual(first.length, 2, 'two volume passes')
  for (let i = 0; i < first.length; i++) {
    assert.strictEqual(first[i], second[i], `pass ${i} must be reused between frames, not rebuilt`)
    assert.strictEqual(first[i].uniforms, second[i].uniforms, `pass ${i} uniforms must be reused`)
    assert.strictEqual(first[i].inputs, second[i].inputs, `pass ${i} inputs must be reused`)
    assert.strictEqual(first[i].uniforms.u_invModelMatrix, second[i].uniforms.u_invModelMatrix,
      `pass ${i} inverse world matrix must be written into a reused buffer`)
    assert.strictEqual(first[i].uniforms.u_normalMatrix, second[i].uniforms.u_normalMatrix,
      `pass ${i} normal matrix must be written into a reused buffer`)
    assert.strictEqual(first[i].uniforms.u_baseColor, second[i].uniforms.u_baseColor,
      `pass ${i} base colour must be written into a reused buffer`)
  }
  assert.notStrictEqual(first[0], first[1], 'each node gets its own pass object')
}

// One box for every volume in the program: the geometry cache is shared with
// the mesh renderer, so N volumes upload three textures, not 3N.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = volumeTree([
    { id: 'a', type: 'volume', surface: 'vol0', threshold: 0.5, transform: {}, children: [], parent: null },
    { id: 'b', type: 'volume', surface: 'vol1', threshold: 0.5, transform: {}, children: [], parent: null },
    { id: 'c', type: 'volume', surface: 'vol2', threshold: 0.5, transform: {}, children: [], parent: null }
  ])
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')

  const geometryTextures = [...backend.textures.keys()].filter(id => /_positions$|_normals$|_uvs$/.test(id))
  assert.strictEqual(geometryTextures.length, 3, `one shared box, got ${geometryTextures.join(', ')}`)

  const passes = backend.passes.filter(p => p.program === 'scene_volume_gbuf')
  const positionInputs = new Set(passes.map(p => p.inputs.u_positions))
  assert.strictEqual(positionInputs.size, 1, 'all three volumes draw the same box')

  renderer.dispose()
  const leaked = [...backend.textures.keys()].filter(id => /_positions$|_normals$|_uvs$/.test(id))
  assert.deepStrictEqual(leaked, [], `dispose() left the volume box geometry behind: ${leaked.join(', ')}`)
}

// A degenerate scale makes the world matrix singular, and mat4.invert then
// returns null WITHOUT touching its output. For a volume the inverse IS the ray
// transform, so an untouched output means frame 1 marches through a zeroed
// matrix and every later frame silently marches through the PREVIOUS frame's
// transform — a stale image with no signal at all. Fall back to identity and
// say so, once per node, since this sits on the per-frame path.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = volumeTree([
    { id: 'flat', type: 'volume', surface: 'vol0', threshold: 0.5,
      transform: { scale: [2, 4, 8] }, children: [], parent: null }
  ])
  const volumeNodes = tree.getVolumeNodes()

  // Frame 1 is healthy, so the reused buffer holds a REAL inverse. Only then
  // does a stale carry-over differ from the identity mat4.create() left there,
  // which is what makes this assertion mean anything.
  const first = renderer.volumeRenderer.buildVolumePasses(volumeNodes, {}, cameraNodeOf(tree), 320, 240, {})[0]
  assert.strictEqual(first.uniforms.u_invModelMatrix[0], 0.5, 'precondition: frame 1 inverted cleanly')

  volumeNodes[0].scale = [1, 1, 0]

  const warnings = []
  const realWarn = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    renderer.volumeRenderer.buildVolumePasses(volumeNodes, {}, cameraNodeOf(tree), 320, 240, {})
    renderer.volumeRenderer.buildVolumePasses(volumeNodes, {}, cameraNodeOf(tree), 320, 240, {})
  } finally {
    console.warn = realWarn
  }

  const pass = renderer.volumeRenderer.buildVolumePasses(volumeNodes, {}, cameraNodeOf(tree), 320, 240, {})[0]
  const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  assert.deepStrictEqual(
    Array.from(pass.uniforms.u_invModelMatrix), IDENTITY,
    'a singular volume transform falls back to identity, not an untouched buffer')
  assert.deepStrictEqual(
    Array.from(pass.uniforms.u_normalMatrix), IDENTITY,
    'the normal matrix follows the same fallback')
  assert.strictEqual(warnings.length, 1, `warn once per node across frames, got ${warnings.length}`)
  assert.ok(warnings[0].includes('flat'), `the warning names the node: ${warnings[0]}`)
  assert.ok(warnings[0].includes('1,1,0') || warnings[0].includes('1, 1, 0'),
    `the warning names the degenerate scale: ${warnings[0]}`)
}

// Same hazard on the mesh side: a singular world matrix leaves the normal
// matrix untouched, so lighting reads the previous frame's normals.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = SceneTree.fromIR({
    camera: { fov: 60, near: 0.1, far: 100, position: [0, 0, 5], target: [0, 0, 0] },
    lights: [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    materials: {},
    settings: {},
    nodes: [{ id: 'squashed', type: 'mesh', meshType: 'box', meshParams: {},
      transform: { scale: [2, 4, 8] }, children: [], parent: null }]
  })
  const meshNodes = tree.getMeshNodes()

  const healthy = renderer.meshRenderer.buildMeshPasses(meshNodes, {}, cameraNodeOf(tree), 320, 240, {})[0]
  assert.strictEqual(healthy.uniforms.u_normalMatrix[0], 0.5, 'precondition: frame 1 inverted cleanly')
  meshNodes[0].scale = [1, 1, 0]

  const warnings = []
  const realWarn = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    renderer.meshRenderer.buildMeshPasses(meshNodes, {}, cameraNodeOf(tree), 320, 240, {})
    renderer.meshRenderer.buildMeshPasses(meshNodes, {}, cameraNodeOf(tree), 320, 240, {})
  } finally {
    console.warn = realWarn
  }

  const pass = renderer.meshRenderer.buildMeshPasses(meshNodes, {}, cameraNodeOf(tree), 320, 240, {})[0]
  assert.deepStrictEqual(
    Array.from(pass.uniforms.u_normalMatrix), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    'a singular mesh transform falls back to an identity normal matrix')
  assert.strictEqual(warnings.length, 1, `warn once per node across frames, got ${warnings.length}`)
  assert.ok(warnings[0].includes('squashed'), `the warning names the node: ${warnings[0]}`)
}

// The no-material path must not allocate. `mat.pbr || {}` and
// `materials[id] || {}` each minted a fresh object per node per frame; shared
// frozen empties cost nothing and cannot be written through.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = volumeTree([
    { id: 'a', type: 'volume', surface: 'vol0', threshold: 0.5, transform: {}, children: [], parent: null }
  ])
  const volumeNodes = tree.getVolumeNodes()

  for (const source of [
    readFileSync(new URL('../src/rendering/volume-renderer.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../src/rendering/mesh-renderer.js', import.meta.url), 'utf8')
  ]) {
    assert.ok(source.includes('const EMPTY_MATERIAL = Object.freeze({})'),
      'a module-level frozen empty material')
    assert.ok(source.includes('const EMPTY_PBR = Object.freeze({})'),
      'a module-level frozen empty pbr block')
    assert.ok(!/const mat = .*\|\|\s*\{\}/.test(source),
      'the material fallback is the shared frozen empty, not a fresh literal')
    assert.ok(!/const pbr = .*\|\|\s*\{\}/.test(source),
      'the pbr fallback is the shared frozen empty, not a fresh literal')
  }

  // And the defaults the frozen empties feed through are unchanged.
  const pass = renderer.volumeRenderer.buildVolumePasses(volumeNodes, {}, cameraNodeOf(tree), 320, 240, {})[0]
  assert.strictEqual(pass.uniforms.u_hasMaterial, 0)
  assert.strictEqual(pass.uniforms.u_metallic, 0)
  assert.strictEqual(pass.uniforms.u_roughness, 1)
  assert.deepStrictEqual(Array.from(pass.uniforms.u_baseColor), [1, 1, 1, 1])
}

// An empty scene still clears the G-buffer exactly once — the zero-content
// branch now covers meshes AND volumes.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  await renderer.render(volumeTree([]), { elapsed: 0 }, 'scene_color')
  assert.deepStrictEqual(
    backend.clearedTextures, Object.values(GBUF_OUTPUTS),
    'nothing drew, so the four targets are zeroed directly')
}

// --- Tiled hi-res export: the sub-frustum ---
//
// Pipeline.setTileRegion drives 2D effects by handing them tileOffset /
// fullResolution so gl_FragCoord + tileOffset reconstructs a full-image pixel.
// A scene has no such coordinate to shift: its geometry is projected, not
// sampled. The equivalent for a projected view is an off-centre (asymmetric)
// frustum restricted to the tile's sub-rectangle, which renders exactly that
// tile at full per-tile resolution with no shader change at all.
//
// Tile offsets follow the 2D path's convention exactly: pixels from the
// BOTTOM-LEFT of the full image (gl_FragCoord.y is bottom-up, and
// test_tiling_parity crops full frames from the bottom-left on both backends).

/** Assert two 16-element matrices agree to `eps`. */
function assertMatrixClose(actual, expected, label, eps = 1e-5) {
  assert.ok(actual, `${label}: no matrix`)
  for (let i = 0; i < 16; i++) {
    assert.ok(Math.abs(actual[i] - expected[i]) <= eps,
      `${label}[${i}]: ${actual[i]} != ${expected[i]}`)
  }
}

/** A mesh + volume + reflector scene whose camera has hand-checkable numbers. */
function tileTree({ fov = 90, near = 1, far = 1000, reflector = false, settings = {} } = {}) {
  const nodes = [
    { id: 'box', type: 'mesh', meshType: 'box', meshParams: {}, transform: {}, children: [], parent: null },
    { id: 'cloud', type: 'volume', surface: 'vol0', threshold: 0.5, transform: {}, children: [], parent: null }
  ]
  if (reflector) {
    nodes.unshift({
      id: 'mirror',
      type: 'mesh',
      meshType: 'plane',
      meshParams: { width: 16, height: 16 },
      transform: { position: [0, -2, 0] },
      planarReflection: true,
      children: [],
      parent: null
    })
  }
  return SceneTree.fromIR({
    camera: { fov, near, far, position: [0, 0, 5], target: [0, 0, 0] },
    lights: [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    settings,
    materials: {},
    nodes
  })
}

/** Snapshot the projection uniform of the first pass running `program`. */
function projectionOf(backend, program, passId) {
  const pass = backend.passes.find(p =>
    p.program === program && (passId === undefined || p.id === passId))
  assert.ok(pass, `no ${program} pass${passId ? ` with id ${passId}` : ''}`)
  return Array.from(pass.uniforms.u_projectionMatrix)
}

// Regression pin: with NO tile, every projection is byte-identical to the
// plain perspective matrix it has always been. mat4.frustum and mat4.perspective
// agree mathematically but not always to the last ulp, so the untiled path must
// keep calling perspective rather than routing through the tile helper.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  await renderer.render(tileTree(), { elapsed: 0 }, 'scene_color')

  const expected = perspectiveMatrix(mat4.create(), 90, 320 / 240, 1, 1000)
  assert.deepStrictEqual(projectionOf(backend, 'scene_mesh_gbuf'), Array.from(expected),
    'untiled mesh projection must be bit-identical to the pre-tiling perspective matrix')
  assert.deepStrictEqual(projectionOf(backend, 'scene_volume_gbuf'), Array.from(expected),
    'untiled volume projection must be bit-identical to the pre-tiling perspective matrix')
}

// Without screen-space passes the work frustum is exactly the requested tile.
const unpadded = { settings: { ssao: 0, reflections: 0 } }
//
// Hand derivation, fov 90 / near 1 / far 1000, full image 100x100 (aspect 1),
// tile 50x50 at bottom-left offset [50, 50] (the top-right quadrant):
//   top   = near * tan(fov/2) = 1,  right = top * fullAspect = 1
//   left   = -1 + 2 * (50 / 100)  = 0     right = -1 + 2 * (100 / 100) = 1
//   bottom = -1 + 2 * (50 / 100)  = 0     top   = -1 + 2 * (100 / 100) = 1
// frustum(0, 1, 0, 1, 1, 1000):
//   m0 = 2n/(r-l) = 2   m5 = 2n/(t-b) = 2
//   m8 = (r+l)/(r-l) = 1   m9 = (t+b)/(t-b) = 1
//   m10 = (f+n)/(n-f) = -1001/999   m14 = 2fn/(n-f) = -2000/999
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(50, 50)
  await renderer.render(tileTree(unpadded), { elapsed: 0 }, 'scene_color',
    { offset: [50, 50], fullResolution: [100, 100] })

  const meshProjection = projectionOf(backend, 'scene_mesh_gbuf')
  const handDerived = [
    2, 0, 0, 0,
    0, 2, 0, 0,
    1, 1, -1001 / 999, -1,
    0, 0, -2000 / 999, 0
  ]
  assertMatrixClose(meshProjection, handDerived,
    'tile [50,50] of a 100x100 frame is the top-right sub-frustum')

  // The volume's bounding box is rasterized with the same vertex stage, so it
  // must carry the identical matrix or volumes would drift against meshes.
  assert.deepStrictEqual(projectionOf(backend, 'scene_volume_gbuf'), meshProjection,
    'the volume pass carries the same sub-frustum as the mesh pass')
}

// An off-centre tile of a non-square image, checked against mat4.frustum built
// from independently derived bounds.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(50, 50)
  await renderer.render(tileTree(unpadded), { elapsed: 0 }, 'scene_color',
    { offset: [50, 25], fullResolution: [200, 100] })

  // top = 1, right = top * (200/100) = 2
  //   left = -2 + 4 * (50/200) = -1     right = -2 + 4 * (100/200) = 0
  //   bottom = -1 + 2 * (25/100) = -0.5 top   = -1 + 2 * (75/100) = 0.5
  const expected = mat4.frustum(mat4.create(), -1, 0, -0.5, 0.5, 1, 1000)
  assertMatrixClose(projectionOf(backend, 'scene_mesh_gbuf'), expected,
    'a non-square full image slices on the full-image aspect, not the tile aspect')
}

// The union of the four tiles of a 2x2 split must reconstruct the full frustum:
// each tile's near-plane rectangle is a quadrant of the untiled one.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(64, 64)
  const seen = []
  for (const offset of [[0, 0], [64, 0], [0, 64], [64, 64]]) {
    backend.passes.length = 0
    await renderer.render(tileTree(unpadded), { elapsed: 0 }, 'scene_color',
      { offset, fullResolution: [128, 128] })
    seen.push(projectionOf(backend, 'scene_mesh_gbuf'))
  }
  // m8 = (r+l)/(r-l): -1 for a left column, +1 for a right one. m9 likewise
  // for bottom/top. Four distinct quadrants, no duplicates.
  assert.deepStrictEqual(seen.map(m => [m[8], m[9]]),
    [[-1, -1], [1, -1], [-1, 1], [1, 1]],
    'the four tiles occupy the four quadrants of the full frustum')
}

// A degenerate "tile" that covers the whole image is not a tile at all, and
// must take the untiled path so the regression pin above still describes it.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  await renderer.render(tileTree(), { elapsed: 0 }, 'scene_color',
    { offset: [0, 0], fullResolution: [320, 240] })
  assert.deepStrictEqual(
    projectionOf(backend, 'scene_mesh_gbuf'),
    Array.from(perspectiveMatrix(mat4.create(), 90, 320 / 240, 1, 1000)),
    'a full-frame tile region renders exactly as an untiled frame')
}

// SSAO and SSR reconstruct screen positions from the view-projection. A tile's
// view-projection must be the TILE's, or every reprojected sample lands in the
// full frame's UV space and the passes read the wrong texels.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(50, 50)
  await renderer.render(tileTree(), { elapsed: 0 }, 'scene_color',
    { offset: [50, 50], fullResolution: [100, 100] })

  const projection = projectionOf(backend, 'scene_mesh_gbuf')
  const view = lookAtMatrix(mat4.create(), [0, 0, 5], [0, 0, 0], [0, 1, 0])
  const expected = mat4.multiply(mat4.create(), projection, view)

  const ssao = backend.passes.find(p => p.id === 'scene_ssao_pass')
  assertMatrixClose(ssao.uniforms.u_viewProj, expected, 'SSAO reprojects through the tile view-projection')
  const ssr = backend.passes.find(p => p.id === 'scene_ssr_pass')
  assertMatrixClose(ssr.uniforms.u_viewProj, expected, 'SSR marches in the tile view-projection')
}

// The mirrored camera renders the SAME sub-rectangle of its own view, so it
// carries the same sub-frustum — the planar G-buffer is a tile too, and SSR
// projects the receiver into it with u_reflectionViewProj.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(50, 50)
  await renderer.render(tileTree({ reflector: true }), { elapsed: 0 }, 'scene_color',
    { offset: [50, 50], fullResolution: [100, 100] })

  const main = projectionOf(backend, 'scene_mesh_gbuf', 'scene_gbuf_pass')
  const planar = projectionOf(backend, 'scene_mesh_gbuf', 'scene_planar_gbuf_pass')
  assert.deepStrictEqual(planar, main,
    'the mirrored camera projects through the same sub-frustum as the main view')
  const planarVolume = projectionOf(backend, 'scene_volume_gbuf', 'scene_planar_gbuf_pass')
  assert.deepStrictEqual(planarVolume, main,
    'the mirrored volume pass carries it too')

  // u_reflectionViewProj is the mirrored camera's own view-projection, so it
  // must be built on the same sub-frustum.
  const ssr = backend.passes.find(p => p.id === 'scene_ssr_pass')
  const expected = mat4.multiply(mat4.create(), main, renderer._reflectionCamera.getViewMatrix())
  assertMatrixClose(ssr.uniforms.u_reflectionViewProj, expected,
    'the planar reprojection matrix is the mirrored sub-frustum view-projection')
}

// A tilted orthographic camera sees the opposite horizontal tile in the mirror.
// At the texture size limit there is no room to extend the work frustum.
// The reflected eye direction reverses its vertical component.
{
  const backend = stubBackend()
  backend.capabilities = { maxTextureSize: 50 }
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(50, 50)
  const tree = tileTree({ reflector: true })
  tree.projection = 'orthographic'
  tree.camera.set({ height: 4, pos: [0, 3, 4] })
  await renderer.render(tree, { elapsed: 0 }, 'scene_color',
    { offset: [50, 50], fullResolution: [100, 100] })

  const expected = [
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -2 / 999, 0, -1, -1, -1001 / 999, 1
  ]
  for (const id of ['scene_gbuf_pass', 'scene_planar_gbuf_pass']) {
    for (const program of ['scene_mesh_gbuf', 'scene_volume_gbuf']) {
      const projected = expected.slice()
      if (id === 'scene_planar_gbuf_pass') projected[12] = 1
      assertMatrixClose(projectionOf(backend, program, id), projected, id + ' ' + program)
    }
  }
  for (const id of ['scene_lighting', 'scene_planar_lighting', 'scene_ssao_pass', 'scene_ssr_pass']) {
    const eye = backend.passes.find(pass => pass.id === id).uniforms.u_orthoView
    const vertical = id === 'scene_planar_lighting' ? -0.6 : 0.6
    assert.ok(Math.hypot(eye[0], eye[1] - vertical, eye[2] - 0.8) < 1e-6, id)
  }
}

// The reflection probe is a world-space cubemap, not a view of the screen. Its
// six faces are captured at probe resolution with a 90-degree square frustum
// and are sampled by direction, so a tile must never reach them: tiling a probe
// face would capture a sixth of a sixth of the world and every reflection would
// be wrong.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(50, 50)
  const tree = tileTree()
  tree.settings.reflectionProbe = [0, 0, 0]
  tree.settings.reflectionProbeSize = 64
  await renderer.render(tree, { elapsed: 0 }, 'scene_color',
    { offset: [50, 50], fullResolution: [100, 100] })

  const probeProjection = projectionOf(backend, 'scene_mesh_gbuf', 'scene_probe_gbuf_face_0')
  assert.deepStrictEqual(probeProjection, Array.from(perspectiveMatrix(mat4.create(), 90, 1, 0.1, 1000)),
    'probe faces keep the untiled 90-degree square frustum')
  for (let face = 0; face < 6; face++) {
    assert.deepStrictEqual(
      projectionOf(backend, 'scene_mesh_gbuf', `scene_probe_gbuf_face_${face}`),
      probeProjection,
      `probe face ${face} is untiled`)
  }
}

// A tile set on one frame must not leak into the next. The scene renderer is
// handed the region on every render entry, so passing nothing means untiled.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = tileTree()
  await renderer.render(tree, { elapsed: 0 }, 'scene_color',
    { offset: [160, 120], fullResolution: [320, 240] })
  backend.passes.length = 0
  await renderer.render(tree, { elapsed: 0.016 }, 'scene_color')
  assert.deepStrictEqual(
    projectionOf(backend, 'scene_mesh_gbuf'),
    Array.from(perspectiveMatrix(mat4.create(), 90, 320 / 240, 1, 1000)),
    'a frame rendered without a tile region is untiled, whatever the previous frame did')
}

// =============================================================================
// Cubemap export
// =============================================================================

/** A mesh + volume scene whose camera sits somewhere unmistakable. */
function cubeExportTree(settings = {}) {
  return SceneTree.fromIR({
    camera: { fov: 35, near: 0.25, far: 900, position: [1, 2, -3], target: [4, 2, -3] },
    lights: [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    settings,
    materials: {},
    nodes: [
      { id: 'box', type: 'mesh', meshType: 'box', meshParams: {}, transform: {}, children: [], parent: null },
      { id: 'cloud', type: 'volume', surface: 'vol0', threshold: 0.5, transform: {}, children: [], parent: null }
    ]
  })
}

/**
 * The world direction the face camera sends an NDC point down.
 *
 * Recovered from the view-projection the passes were actually given, so it
 * measures what the GPU sees rather than what the camera was asked for.
 */
function rayThroughNDC(viewProj, eye, ndcX, ndcY) {
  const inv = mat4.invert(mat4.create(), viewProj)
  assert.ok(inv, 'view-projection must be invertible')
  const w = inv[3] * ndcX + inv[7] * ndcY + inv[11] * 0 + inv[15]
  const point = [
    (inv[0] * ndcX + inv[4] * ndcY + inv[8] * 0 + inv[12]) / w,
    (inv[1] * ndcX + inv[5] * ndcY + inv[9] * 0 + inv[13]) / w,
    (inv[2] * ndcX + inv[6] * ndcY + inv[10] * 0 + inv[14]) / w
  ]
  const d = [point[0] - eye[0], point[1] - eye[1], point[2] - eye[2]]
  const length = Math.hypot(d[0], d[1], d[2])
  return [d[0] / length, d[1] / length, d[2] / length]
}

/**
 * The direction the 2D cubemap renderers march for the same NDC point:
 * `normalize(cubeBasis * vec3(uv.x, -uv.y, 1.0))`, verbatim from
 * renderCubemapSurface.glsl / renderCubemap3d.glsl.
 */
function shaderRay(face, ndcX, ndcY) {
  const m = faceBasisMat3(face) // columns [right | up | forward]
  const d = [
    ndcX * m[0] - ndcY * m[3] + m[6],
    ndcX * m[1] - ndcY * m[4] + m[7],
    ndcX * m[2] - ndcY * m[5] + m[8]
  ]
  const length = Math.hypot(d[0], d[1], d[2])
  return [d[0] / length, d[1] / length, d[2] / length]
}

/** Render all six export faces, handing each face's passes to `inspect`. */
async function exportCubemap(renderer, backend, tree, inspect, clock = { elapsed: 0 }) {
  renderer.beginCubemapExport()
  try {
    for (let face = 0; face < 6; face++) {
      backend.passes.length = 0
      await renderer.renderCubemapFace(tree, clock, face, 'scene_color')
      // Inspected INSIDE the loop on purpose: mesh pass objects and the
      // renderer's view-projection scratch buffer are reused between faces, so
      // anything kept for later has to be copied out now.
      inspect(face, backend.passes)
    }
  } finally {
    renderer.endCubemapExport()
  }
}

{
  const renderer = new SceneRenderer(stubBackend(), null)
  await renderer.initialize(64, 64)
  const reflectionProbe = [0, 1, 2]
  delete reflectionProbe[1]
  Object.setPrototypeOf(reflectionProbe, Object.assign(Object.create(Array.prototype), { 1: 1 }))
  assert.strictEqual(renderer._prepareReflectionProbe({ reflectionProbe }), false)
  assert.strictEqual(renderer._prepareReflectionProbe({ reflectionProbe: new Array(3) }), false)
  assert.strictEqual(renderer._prepareReflectionProbe({ reflectionProbe: [0, 1, 2] }), true)
  const context = renderer.viewContext.latch(320, 240, null)
  const before = [...context.position]
  const tree = cubeExportTree()
  await exportCubemap(renderer, renderer.backend, tree, () => {
    assert.strictEqual(renderer.viewContext, context)
    assert.strictEqual(context.width, 320)
    assert.strictEqual(context.height, 240)
    assert.deepStrictEqual(context.position, before)
  })
  renderer.dispose()
}

// A scene exports a cubemap the way the 2D path does: six faces in GL order,
// each a square 90-degree view from the SCENE camera's position, each through
// the full pass stack and presented tonemapped into the target.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(64, 64)
  const tree = cubeExportTree()
  const seen = []

  await exportCubemap(renderer, backend, tree, (face, passes) => {
    const ids = passes.map(p => p.id)
    for (const required of ['scene_ssao_pass', 'scene_lighting', 'scene_ssr_pass', 'scene_tonemap_present']) {
      assert.ok(ids.includes(required), `face ${face} runs ${required}`)
    }
    assert.ok(passes.some(p => p.program === 'scene_mesh_gbuf'), `face ${face} rasterizes meshes`)
    assert.ok(passes.some(p => p.program === 'scene_volume_gbuf'), `face ${face} marches volumes`)

    const present = passes.find(p => p.id === 'scene_tonemap_present')
    assert.strictEqual(present.outputs.color, 'scene_color',
      `face ${face} presents into the export target`)
    const lighting = passes.find(p => p.id === 'scene_lighting')
    assert.deepStrictEqual(Array.from(lighting.uniforms.u_cameraPos), [1, 2, -3],
      `face ${face} renders from the scene camera's position`)

    const mesh = passes.find(p => p.program === 'scene_mesh_gbuf')
    seen.push({
      projection: Array.from(mesh.uniforms.u_projectionMatrix),
      viewProj: Array.from(passes.find(p => p.id === 'scene_ssao_pass').uniforms.u_viewProj)
    })
  })

  assert.strictEqual(seen.length, 6, 'six faces')
  const square90 = Array.from(perspectiveMatrix(mat4.create(), 90, 1, 0.25, 900))
  for (let face = 0; face < 6; face++) {
    assert.deepStrictEqual(seen[face].projection, square90,
      `face ${face} projects through a square 90-degree frustum, not the scene camera's 35`)
  }
  const distinct = new Set(seen.map(s => s.viewProj.join(',')))
  assert.strictEqual(distinct.size, 6, 'all six faces look somewhere different')

  // The scene's own camera is untouched: the export drives a camera of the
  // renderer's own, so the live view is exactly where the export found it.
  assert.strictEqual(tree.camera.fov, 35, 'scene camera fov preserved')
  assert.deepStrictEqual(tree.camera.target, [4, 2, -3], 'scene camera target preserved')
}

// ORIENTATION CONTRACT. Scene faces and 2D faces feed the same consumers — the
// horizontal cross in cubeExport.js, the six px/nx/py/ny/pz/nz PNGs — so a
// scene face must carry the same world direction in the same texel as a
// renderCubemapSurface face would. The 2D renderers march
// `normalize(cubeBasis * vec3(uv.x, -uv.y, 1.0))`; unprojecting the scene face
// camera's own view-projection has to reproduce that ray, which pins the face
// ORDER, the roll of each face and both flips at once.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(64, 64)
  const tree = cubeExportTree()
  const eye = [1, 2, -3]
  // Corners, edge midpoints and the centre: enough to catch a transpose, a
  // mirrored axis or a 90-degree roll, none of which move the centre.
  const samples = [[0, 0], [-1, 1], [1, 1], [-1, -1], [1, -1], [0, 1], [0, -1], [-1, 0], [1, 0], [0.5, -0.25]]

  await exportCubemap(renderer, backend, tree, (face, passes) => {
    const viewProj = Array.from(passes.find(p => p.id === 'scene_ssao_pass').uniforms.u_viewProj)
    for (const [ndcX, ndcY] of samples) {
      const actual = rayThroughNDC(viewProj, eye, ndcX, ndcY)
      const expected = shaderRay(face, ndcX, ndcY)
      for (let i = 0; i < 3; i++) {
        assert.ok(Math.abs(actual[i] - expected[i]) < 1e-5,
          `face ${face} ray at NDC (${ndcX}, ${ndcY}) component ${i}: ` +
          `${actual[i]} != ${expected[i]} — scene export does not match the 2D cubemap convention`)
      }
    }
  })
}

// The probe inside a cubemap export is captured once and then frozen. It is a
// world-space cube from a fixed point, so it does not change between export
// faces; re-capturing it per face would re-render the same six views five more
// times. The live amortization state is saved and restored, so exporting can
// never perturb a running loop's rotation.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(64, 64)
  const tree = cubeExportTree({ reflectionProbe: [0, 1, 0], reflectionProbeSize: 32 })

  // Prime, then two amortized frames, so the rotation sits somewhere an export
  // could visibly disturb.
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  await renderer.render(tree, { elapsed: 0.016 }, 'scene_color')
  await renderer.render(tree, { elapsed: 0.032 }, 'scene_color')
  const nextFaceBeforeExport = renderer._probeNextFace
  assert.strictEqual(nextFaceBeforeExport, 2, 'two amortized frames advanced the rotation')

  const probeCaptures = []
  await exportCubemap(renderer, backend, tree, (face, passes) => {
    probeCaptures.push(passes.filter(p => p.id.startsWith('scene_probe_lighting_face_')).length)
    const lighting = passes.find(p => p.id === 'scene_lighting')
    assert.strictEqual(lighting.inputs.u_reflectionProbe, 'scene_reflection_probe',
      `face ${face} still samples the probe cube`)
    assert.strictEqual(lighting.uniforms.u_probeEnabled, 1, `face ${face} keeps probe specular on`)
  }, { elapsed: 0.032 })

  assert.deepStrictEqual(probeCaptures, [6, 0, 0, 0, 0, 0],
    'the first export face primes all six probe faces; the rest reuse that cube')

  backend.passes.length = 0
  await renderer.render(tree, { elapsed: 0.048 }, 'scene_color')
  const resumed = backend.passes.filter(p => p.id.startsWith('scene_probe_lighting_face_'))
  assert.strictEqual(resumed.length, 1, 'the live loop still amortizes to one face after an export')
  assert.strictEqual(resumed[0].cubeFace, nextFaceBeforeExport,
    'an export leaves the live probe rotation where it found it')
}

// A cubemap export is never tiled. A face is a 90-degree view of the world
// sampled by direction, so restricting it to a screen tile would capture a
// fraction of it and leave every direction outside that fraction wrong.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(64, 64)
  const tree = cubeExportTree()
  await renderer.render(tree, { elapsed: 0 }, 'scene_color',
    { offset: [32, 32], fullResolution: [128, 128] })

  const square90 = Array.from(perspectiveMatrix(mat4.create(), 90, 1, 0.25, 900))
  await exportCubemap(renderer, backend, tree, (face, passes) => {
    const mesh = passes.find(p => p.program === 'scene_mesh_gbuf')
    assert.deepStrictEqual(Array.from(mesh.uniforms.u_projectionMatrix), square90,
      `face ${face} ignores a tile region left over from the live view`)
  })
}

// REGRESSION PIN for the probe's own face cameras, which the export path
// shares. Each face looks from the probe position along the cube face's
// forward axis with the face's own up — the cube-texture convention, which is
// NOT the readback convention the export uses.
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(64, 64)
  const probePosition = [0, 1, 0]
  const tree = cubeExportTree({ reflectionProbe: probePosition, reflectionProbeSize: 32 })
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')

  for (let face = 0; face < 6; face++) {
    const pass = backend.passes.find(p =>
      p.id === `scene_probe_gbuf_face_${face}` && p.program === 'scene_mesh_gbuf')
    assert.ok(pass, `probe face ${face} rasterizes the mesh`)
    const { forward, up } = CUBE_FACES[face]
    const expected = lookAtMatrix(
      mat4.create(),
      probePosition,
      [probePosition[0] + forward[0], probePosition[1] + forward[1], probePosition[2] + forward[2]],
      up
    )
    assertMatrixClose(pass.uniforms.u_viewMatrix, expected, `probe face ${face} view matrix`)
  }
}

// releaseGeometry() frees the cached geometry textures but not the render
// targets, and the next render re-uploads what the tree declares
{
  const textures = new Map()
  const destroyed = []
  const uploads = []
  const mockBackend = {
    type: 'webgl2',
    createTexture(id, spec) { textures.set(id, spec) },
    destroyTexture(id) { destroyed.push(id); textures.delete(id) },
    async compileProgram() {},
    executePasses: Backend.prototype.executePasses,
    executePass() {},
    beginFrame() {},
    endFrame() {},
    uploadMeshData(meshId, p, n, u, w, h, c) { uploads.push(meshId); return { success: true, vertexCount: c } }
  }
  const renderer = new SceneRenderer(mockBackend, null)
  await renderer.initialize(64, 64)
  const ir = {
    camera: { fov: 60, near: 0.1, far: 1000, position: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0] },
    lights: [],
    nodes: [
      { id: 'b', type: 'mesh', parent: null, meshType: 'box', meshParams: {}, material: null,
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } }
    ],
    materials: {},
    settings: {}
  }
  await renderer.render(SceneTree.fromIR(ir), { delta: 0.016, elapsed: 0, frame: 0 })
  assert.strictEqual(uploads.length, 1, 'the first render uploads the box once')

  renderer.releaseGeometry()
  const geometryDestroys = destroyed.filter(id => /_(positions|normals|uvs)$/.test(id))
  assert.strictEqual(geometryDestroys.length, 3, 'release destroys the three geometry textures')
  assert.ok(textures.has('scene_gbuf_albedo_metallic'), 'release leaves the G-buffer alone')
  assert.ok(textures.has('scene_lit_color'), 'release leaves the work textures alone')

  await renderer.render(SceneTree.fromIR(ir), { delta: 0.016, elapsed: 0.016, frame: 1 })
  assert.strictEqual(uploads.length, 2, 'the next render re-uploads the geometry')
}

// =============================================================================
// Steady-state allocation
// =============================================================================

/**
 * Deep snapshot of a pass, taken at execute time.
 *
 * The descriptors are reused and rewritten in place, so reading one after the
 * frame shows the LAST frame's values. Comparing what two frames actually
 * submitted needs a copy taken as each pass goes by.
 */
function snapshotPass(value) {
  if (ArrayBuffer.isView(value)) return Array.from(value)
  if (Array.isArray(value)) return value.map(snapshotPass)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value)) out[key] = snapshotPass(value[key])
    return out
  }
  return value
}

/**
 * Every object reachable from a submitted pass, for counting how many of them
 * are new. Typed arrays are leaves: their identity is what matters, not their
 * contents.
 */
function collectObjects(value, into, depth = 0) {
  if (depth > 5 || value === null || typeof value !== 'object') return
  if (into.has(value)) return
  into.add(value)
  if (ArrayBuffer.isView(value)) return
  for (const key of Object.keys(value)) collectObjects(value[key], into, depth + 1)
}

/**
 * Count the scene math constructors the scene path calls.
 *
 * `mat4` and `vec3` are the shared scene math objects, and
 * every call this codebase makes goes through them by property lookup, so
 * wrapping the two allocating entry points measures exactly the matrices and
 * vectors a frame mints. Restored in a finally.
 * @param {Function} body - Called with counting armed
 * @returns {Promise<number>} Typed arrays allocated during body()
 */
async function countMatrixAllocations(body) {
  const realCreate = mat4.create
  const realFromValues = vec3.fromValues
  let count = 0
  mat4.create = function (...args) { count++; return realCreate.apply(this, args) }
  vec3.fromValues = function (...args) { count++; return realFromValues.apply(this, args) }
  try {
    await body()
  } finally {
    mat4.create = realCreate
    vec3.fromValues = realFromValues
  }
  return count
}

/** A scene exercising every pass group: meshes, a volume, a planar reflector. */
function allocationTree(settings = {}) {
  return SceneTree.fromIR({
    camera: { fov: 55, near: 0.2, far: 800, position: [0.1, 1.7, 5.3], target: [0.4, 0.6, -0.2] },
    lights: [
      { type: 'directional', direction: [0.3, -1, 0.2], color: [1, 0.95, 0.9], intensity: 1.3 },
      { type: 'spot', position: [-1.5, 4, 2], direction: [0, -1, 0], color: [0.4, 0.6, 1], intensity: 3 }
    ],
    settings,
    materials: { m0: { baseColor: [0.8, 0.2, 0.2], pbr: { metallic: 0.25, roughness: 0.6 } } },
    nodes: [
      { id: 's', type: 'mesh', parent: null, meshType: 'sphere', meshParams: {}, material: 'm0',
        transform: { position: [0, 0.5, 0], rotation: [10, 20, 30], scale: [1, 1, 1] } },
      { id: 'floor', type: 'mesh', parent: null, meshType: 'plane', meshParams: {}, material: null,
        planarReflection: true, transform: { position: [0, -1, 0], rotation: [0, 0, 0], scale: [6, 1, 6] } },
      { id: 'v', type: 'volume', parent: null, surface: 'vol0', threshold: 0.42, mode: 'voxel', material: null,
        transform: { position: [2.2, 0.3, -0.4], rotation: [0, 15, 0], scale: [1, 1, 1] } }
    ]
  })
}

/** stubBackend, plus a deep snapshot of every pass as it is submitted. */
function recordingBackend() {
  const backend = stubBackend()
  backend.snapshots = []
  backend.executePass = function (pass, state) {
    this.passes.push(pass)
    this.snapshots.push(snapshotPass(pass))
    this.lastFrameState = state
  }
  return backend
}

// A steady frame allocates nothing the backend can see.
//
// The project bans per-frame allocation in render loops and _renderPasses says
// so, yet the frame rebuilt its five fullscreen pass descriptors (and one more
// per probe face) with their inputs, outputs and uniform blocks, a frame state,
// the sky/ground/background default arrays, and — through
// camera.getViewMatrix()/getProjectionMatrix() — a mat4 plus three vec3s for
// every pass group, every tick. Measured on this scene before the fix: 36 new
// descriptor objects and 30 scene math typed arrays per frame, 66 allocations a
// frame, ~3960/s at 60fps.
{
  const backend = recordingBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = allocationTree({ ambient: 0.13, ssao: 0.8, reflections: 0.7, exposure: 1.4 })

  // Two warm-up frames: the first uploads geometry and interns the pass
  // descriptors, the second settles anything built lazily behind them.
  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  await renderer.render(tree, { elapsed: 0.016 }, 'scene_color')

  backend.passes.length = 0
  backend.snapshots.length = 0
  await renderer.render(tree, { elapsed: 0.032 }, 'scene_color')
  const firstPasses = [...backend.passes]
  const firstSnapshots = [...backend.snapshots]

  backend.passes.length = 0
  backend.snapshots.length = 0
  const allocations = await countMatrixAllocations(
    () => renderer.render(tree, { elapsed: 0.048 }, 'scene_color'))
  const secondPasses = [...backend.passes]
  const secondSnapshots = [...backend.snapshots]

  assert.ok(firstPasses.length >= 7, `precondition: a full frame submits several passes (${firstPasses.length})`)
  assert.strictEqual(secondPasses.length, firstPasses.length, 'the same passes run every frame')
  for (let i = 0; i < firstPasses.length; i++) {
    assert.strictEqual(secondPasses[i].id, firstPasses[i].id, `pass ${i} keeps its id`)
    assert.strictEqual(secondPasses[i], firstPasses[i],
      `pass ${i} ('${firstPasses[i].id}') must be the SAME object next frame, not a rebuilt one`)
    assert.strictEqual(secondPasses[i].uniforms, firstPasses[i].uniforms,
      `pass ${i} ('${firstPasses[i].id}') uniform block must be rewritten in place`)
    assert.strictEqual(secondPasses[i].inputs, firstPasses[i].inputs,
      `pass ${i} ('${firstPasses[i].id}') inputs must be rewritten in place`)
    assert.strictEqual(secondPasses[i].outputs, firstPasses[i].outputs,
      `pass ${i} ('${firstPasses[i].id}') outputs must be rewritten in place`)
    // Same object, and the same VALUES: reuse must not have dropped or stalled
    // anything the pass carries.
    assert.deepStrictEqual(secondSnapshots[i], firstSnapshots[i],
      `pass ${i} ('${firstPasses[i].id}') submits identical contents on both frames`)
  }

  assert.strictEqual(allocations, 0,
    `a steady frame must allocate no scene math vectors or matrices, got ${allocations}`)

  // The frame state is reused too — it carries the global uniforms every pass
  // reads, and used to be rebuilt with a fresh u_resolution array each tick.
  const state = backend.lastFrameState
  await renderer.render(tree, { elapsed: 0.064 }, 'scene_color')
  assert.strictEqual(backend.lastFrameState, state, 'the frame state is reused')
  assert.strictEqual(backend.lastFrameState.globalUniforms, state.globalUniforms,
    'so is its global uniform block')
  assert.strictEqual(backend.lastFrameState.globalUniforms.u_resolution, state.globalUniforms.u_resolution,
    'and the resolution it carries')
  assert.deepStrictEqual(Array.from(state.globalUniforms.u_resolution), [320, 240])
  assert.strictEqual(state.time, 0.064, 'while still tracking the clock')
}

// Nothing NEW reaches the backend on a settled frame, probe included.
//
// The probe amortizes to one cube face per frame, so each face's descriptors
// are new relative to the frame before it and only settle once the rotation has
// been all the way round. Counted cumulatively across a full cycle. Before the
// fix this scene minted 44 descriptor objects and 40 scene math typed arrays on
// every settled frame.
{
  const backend = recordingBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = allocationTree({
    ambient: 0.13, ssao: 1, reflections: 1,
    reflectionProbe: [0, 1.5, 0], reflectionProbeSize: 32
  })

  const seen = new Set()
  // Six faces prime on frame 1, then one face per frame: eight frames covers
  // the prime plus a full rotation with room to spare.
  for (let frame = 0; frame < 8; frame++) {
    backend.passes.length = 0
    await renderer.render(tree, { elapsed: frame * 0.016 }, 'scene_color')
    for (const pass of backend.passes) collectObjects(pass, seen)
    collectObjects(backend.lastFrameState, seen)
  }
  const settled = seen.size
  assert.ok(settled > 20, `precondition: the frame graph is more than a couple of objects (${settled})`)

  for (let frame = 8; frame < 11; frame++) {
    backend.passes.length = 0
    const allocations = await countMatrixAllocations(
      () => renderer.render(tree, { elapsed: frame * 0.016 }, 'scene_color'))
    for (const pass of backend.passes) collectObjects(pass, seen)
    collectObjects(backend.lastFrameState, seen)
    assert.strictEqual(seen.size, settled,
      `frame ${frame} handed the backend ${seen.size - settled} object(s) it had never seen`)
    assert.strictEqual(allocations, 0,
      `frame ${frame} allocated ${allocations} scene math typed array(s)`)
  }
}

// Dropping a light must not leave its uniform slots behind in the reused block.
{
  const backend = recordingBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const tree = allocationTree({ ambient: 0.2 })
  const bothLights = tree.lights

  await renderer.render(tree, { elapsed: 0 }, 'scene_color')
  assert.ok('u_lights[1].position' in backend.passes.find(p => p.id === 'scene_lighting').uniforms,
    'precondition: the second light has uniforms')

  tree.lights = bothLights.slice(0, 1)
  backend.passes.length = 0
  await renderer.render(tree, { elapsed: 0.016 }, 'scene_color')
  const lighting = backend.passes.find(p => p.id === 'scene_lighting').uniforms
  assert.ok('u_lights[0].position' in lighting, 'the remaining light keeps its slot')
  for (const suffix of ['position', 'color', 'intensity', 'lightType', 'direction', 'cosInner', 'cosOuter', 'falloff']) {
    assert.ok(!(`u_lights[1].${suffix}` in lighting),
      `the dropped light's ${suffix} is gone, not left in the reused block`)
  }

  tree.lights = bothLights
  backend.passes.length = 0
  await renderer.render(tree, { elapsed: 0.032 }, 'scene_color')
  assert.deepStrictEqual(
    backend.passes.find(p => p.id === 'scene_lighting').uniforms['u_lights[1].color'],
    [0.4, 0.6, 1], 'and comes back when the light does')

  // Dropping from 2 lights directly to 0 lights overwrites slot 0 with an inert
  // zero-intensity directional light and removes slot 1.
  tree.lights = []
  backend.passes.length = 0
  await renderer.render(tree, { elapsed: 0.048 }, 'scene_color')
  const zeroAfterTwo = backend.passes.find(p => p.id === 'scene_lighting').uniforms
  assert.strictEqual(zeroAfterTwo['u_lights[0].intensity'], 0, 'slot 0 intensity is explicitly zeroed')
  assert.deepStrictEqual(zeroAfterTwo['u_lights[0].color'], [0, 0, 0], 'slot 0 color is explicitly zeroed')
  assert.strictEqual(zeroAfterTwo['u_lights[0].lightType'], 1, 'slot 0 uses directional type so origin fragments skip point-light math')
  assert.deepStrictEqual(zeroAfterTwo['u_lights[0].direction'], [0, -1, 0], 'slot 0 direction stays unit-length')
  assert.deepStrictEqual(zeroAfterTwo['u_lights[0].position'], [0, 0, 0], 'slot 0 position is explicitly populated')
  assert.strictEqual(zeroAfterTwo['u_lights[0].cosInner'], 1, 'slot 0 cosInner is explicitly populated')
  assert.strictEqual(zeroAfterTwo['u_lights[0].cosOuter'], 1, 'slot 0 cosOuter is explicitly populated')
  assert.strictEqual(zeroAfterTwo['u_lights[0].falloff'], 0, 'slot 0 falloff is explicitly populated')
  for (const suffix of ['position', 'color', 'intensity', 'lightType', 'direction', 'cosInner', 'cosOuter', 'falloff']) {
    assert.ok(!(`u_lights[1].${suffix}` in zeroAfterTwo),
      `dropping from 2 lights to 0 removes u_lights[1].${suffix}`)
  }
}

// Transitioning from 1 light to 0 lights reuses the NUM_LIGHTS=1 lighting
// shader, so slot 0 uniforms must be explicitly overwritten on WebGL2 rather
// than deleted, and initial 0-light scenes must populate the same inert slot 0.
{
  const glUniformState = new Map()
  let lightingCompiles = 0
  const backend = stubBackend()
  const baseCompile = backend.compileProgram.bind(backend)
  backend.compileProgram = async (id, spec) => {
    if (id.split('@')[0] === 'scene_lighting') {
      lightingCompiles++
      glUniformState.clear()
    }
    return baseCompile(id, spec)
  }
  const baseExecute = backend.executePass.bind(backend)
  backend.executePass = (pass, state) => {
    if (pass.id === 'scene_lighting') {
      for (const [k, v] of Object.entries(pass.uniforms || {})) {
        glUniformState.set(k, Array.isArray(v) ? [...v] : v)
      }
    }
    return baseExecute(pass, state)
  }

  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(64, 64)
  const clock = { elapsed: 0 }
  const tree = treeWithLights([
    { type: 'point', position: [2, 3, 4], color: [1, 0.5, 0.25], intensity: 4.0, falloff: 0.5 }
  ])
  await renderer.render(tree, clock, 'scene_color')
  assert.strictEqual(lightingCompiles, 1, '1-light render compiles scene_lighting once')
  assert.strictEqual(glUniformState.get('u_lights[0].intensity'), 4.0)
  assert.deepStrictEqual(glUniformState.get('u_lights[0].color'), [1, 0.5, 0.25])
  assert.strictEqual(glUniformState.get('u_lights[0].lightType'), 0)

  tree.lights = []
  backend.passes.length = 0
  await renderer.render(tree, { elapsed: 0.016 }, 'scene_color')
  assert.strictEqual(lightingCompiles, 1, '1-to-0 light transition reuses NUM_LIGHTS=1 shader')
  assert.strictEqual(glUniformState.get('u_lights[0].intensity'), 0, 'persistent GL slot 0 intensity is overwritten to 0')
  assert.deepStrictEqual(glUniformState.get('u_lights[0].color'), [0, 0, 0], 'persistent GL slot 0 color is overwritten to black')
  assert.strictEqual(glUniformState.get('u_lights[0].lightType'), 1, 'persistent GL slot 0 lightType is overwritten to directional')
  assert.deepStrictEqual(glUniformState.get('u_lights[0].direction'), [0, -1, 0], 'persistent GL slot 0 direction is unit-length')
  assert.deepStrictEqual(glUniformState.get('u_lights[0].position'), [0, 0, 0], 'persistent GL slot 0 position is reset')
  assert.strictEqual(glUniformState.get('u_lights[0].falloff'), 0, 'persistent GL slot 0 falloff is reset')

  // Fresh renderer starting directly at 0 lights populates the same inert slot 0.
  const freshBackend = stubBackend()
  const freshRenderer = new SceneRenderer(freshBackend, null)
  await freshRenderer.initialize(64, 64)
  await freshRenderer.render(treeWithLights([]), clock, 'scene_color')
  const freshUniforms = freshBackend.passes.find(p => p.id === 'scene_lighting').uniforms
  assert.strictEqual(freshUniforms['u_lights[0].intensity'], 0)
  assert.deepStrictEqual(freshUniforms['u_lights[0].color'], [0, 0, 0])
  assert.strictEqual(freshUniforms['u_lights[0].lightType'], 1)
  assert.deepStrictEqual(freshUniforms['u_lights[0].direction'], [0, -1, 0])
}

// =============================================================================
// G-buffer colour-attachment budget
// =============================================================================

// The scene G-buffer is three rgba16f plus an r32f — 28 bytes per sample —
// created here rather than declared in the pipeline's graph, so
// Pipeline.applyMrtFormatBudget never sees it. A device that cannot host that
// used to fail as a per-frame FRAMEBUFFER_UNSUPPORTED warn with a blank canvas
// and no explanation. It now refuses at initialize(), where compile() can
// surface it.
{
  const backend = stubBackend()
  backend.capabilities = { maxColorBytesPerSample: 16 }
  const renderer = new SceneRenderer(backend, null)
  await assert.rejects(
    () => renderer.initialize(320, 240),
    (err) => {
      assert.ok(err instanceof Error, 'a real Error, not a thrown object')
      assert.ok(err.message.includes('scene_gbuf_pass'), `names the pass: ${err.message}`)
      assert.ok(/\b28\b/.test(err.message), `names the bytes needed: ${err.message}`)
      assert.ok(/\b16\b/.test(err.message), `names the device limit: ${err.message}`)
      return true
    },
    'a 16-byte budget cannot host the G-buffer')
  assert.strictEqual(backend.textures.size, 0, 'and nothing was allocated on the way out')
}

// 28 fits in 32, which is what WebGPU reports by default and what Apple GPUs
// enforce on WebGL2 — the platform this check exists for still runs.
{
  const backend = stubBackend()
  backend.capabilities = { maxColorBytesPerSample: 32 }
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  assert.ok(backend.textures.has('scene_gbuf_albedo_metallic'), 'the G-buffer is allocated')
  assert.ok(backend.textures.has('scene_gbuf_depth'), 'including its depth target')
  await renderer.render(
    treeWithLights([{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }]),
    { elapsed: 0 },
    'scene_color'
  )
  assert.ok(backend.passes.some(p => p.id === 'scene_lighting'), 'and the frame runs')
}

// Formats are never demoted to fit. The deferred shaders reconstruct world
// position and depth out of these targets, so a narrower G-buffer is not a
// degraded render, it is a wrong one — which is why the budget is refused
// rather than trimmed. The 28 in the error message is these four attachments.
{
  const backend = stubBackend()
  backend.capabilities = { maxColorBytesPerSample: 32 }
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  const bytesPerSample = { rgba16f: 8, r32f: 4 }
  const gbuffer = [
    'scene_gbuf_albedo_metallic',
    'scene_gbuf_normal_roughness',
    'scene_gbuf_position_emission',
    'scene_gbuf_depth'
  ].map(id => backend.textureSpecs.get(id))
  assert.deepStrictEqual(gbuffer.map(spec => spec.format),
    ['rgba16f', 'rgba16f', 'rgba16f', 'r32f'],
    'the G-buffer keeps its HDR formats under a tight budget')
  assert.strictEqual(
    gbuffer.reduce((total, spec) => total + bytesPerSample[spec.format], 0), 28,
    'and costs the 28 bytes per sample the budget check reports')
}

// A backend that reports no budget at all is left alone — every other test in
// this file runs on one.
{
  const backend = stubBackend()
  assert.strictEqual(backend.capabilities, undefined, 'precondition: no capabilities reported')
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(320, 240)
  assert.ok(backend.textures.has('scene_gbuf_albedo_metallic'), 'initialization proceeds')
}

// GAP-106: initialize() rolls back created textures and compiled programs on error,
// dispose() releases all scene programs and resets lifecycle state, and
// _ensureReflectionProbeResources() rolls back partial probe textures on error.
{
  const makeLifecycleBackend = ({ failProgram = null, failCube = null } = {}) => {
    const textures = new Map()
    const programs = new Map()
    const released = []
    return {
      textures,
      programs,
      released,
      createTexture(id, spec) { textures.set(id, spec) },
      createCubeTexture(id, spec) {
        if (failCube === id) throw new Error(`cube ${id} failed`)
        textures.set(id, spec)
      },
      destroyTexture(id) { textures.delete(id) },
      async compileProgram(id, spec) {
        if (failProgram === id) throw new Error(`program ${id} failed`)
        programs.set(id, { id, spec })
      },
      releaseProgram(program) { released.push(program.id) }
    }
  }

  for (const probe of [false, true]) {
    for (const method of ['createTexture', 'createCubeTexture']) {
      const backend = makeLifecycleBackend()
      const renderer = new SceneRenderer(backend, null)
      if (probe) await renderer.initialize(64, 64)
      const before = new Map(backend.textures)
      const create = backend[method]
      const failure = new Error('texture initialization failed after registration')
      backend[method] = (id, spec) => {
        create(id, spec)
        throw failure
      }
      if (probe) {
        assert.throws(() => renderer._ensureReflectionProbeResources(64), error => error === failure)
        assert.strictEqual(renderer._probeSize, 0)
      } else {
        await assert.rejects(() => renderer.initialize(64, 64), error => error === failure)
        assert.strictEqual(renderer._initialized, false)
      }
      assert.deepStrictEqual(backend.textures, before)
      backend[method] = create
      if (probe) renderer._ensureReflectionProbeResources(64)
      else await renderer.initialize(64, 64)
      assert.ok(backend.textures.size > before.size)
      renderer.dispose()
    }
  }

  // 1. Mid-initialize failure cleans up all created textures and compiled programs.
  {
    const backend = makeLifecycleBackend({ failProgram: 'scene_present' })
    const renderer = new SceneRenderer(backend, null)
    await assert.rejects(() => renderer.initialize(64, 64), /program scene_present failed/)
    assert.strictEqual(backend.textures.size, 0, 'mid-init failure must destroy all created textures')
    assert.strictEqual(backend.programs.size, 0, 'mid-init failure must delete compiled scene programs')
    assert.deepStrictEqual(
      backend.released.sort(),
      ['scene_mesh_gbuf', 'scene_volume_gbuf'],
      'mid-init failure must release already-compiled scene programs'
    )
    assert.strictEqual(renderer._initialized, false, 'mid-init failure must leave _initialized false')
  }

  // 2. dispose() releases all 7 scene programs and resets lifecycle flags.
  {
    const backend = makeLifecycleBackend()
    const renderer = new SceneRenderer(backend, null)
    await renderer.initialize(64, 64)
    const programs = await renderer.prepare({ getMeshNodes: () => [], getVolumeNodes: () => [], lights: [{}, {}] })
    programs.install()
    renderer._ensureReflectionProbeResources(32)
    renderer.dispose()
    assert.strictEqual(backend.textures.size, 0, 'dispose must destroy all scene and probe textures')
    assert.strictEqual(backend.programs.size, 0, 'dispose must remove all scene programs from backend')
    assert.deepStrictEqual(
      backend.released.map(id => id.split('@')[0]).sort(),
      [
        'scene_lighting',
        'scene_mesh_gbuf',
        'scene_present',
        'scene_ssao',
        'scene_ssr',
        'scene_tonemap_present',
        'scene_volume_gbuf'
      ],
      'dispose must release all 7 scene programs'
    )
    assert.strictEqual(renderer._initialized, false, 'dispose must reset _initialized')
    assert.strictEqual(renderer._probeSize, 0, 'dispose must reset _probeSize')
    assert.strictEqual(renderer._probeInitialized, false, 'dispose must reset _probeInitialized')
    assert.strictEqual(renderer._probeNextFace, 0, 'dispose must reset _probeNextFace')
    assert.strictEqual(renderer._lastLightCount, undefined, 'dispose must reset _lastLightCount')
  }

  // 3. _ensureReflectionProbeResources() rolls back partial probe textures on initial and resize failure.
  {
    let failCube = null
    const backend = makeLifecycleBackend()
    const origCreateCube = backend.createCubeTexture.bind(backend)
    backend.createCubeTexture = (id, spec) => {
      if (failCube === id) throw new Error(`cube ${id} failed`)
      return origCreateCube(id, spec)
    }
    const renderer = new SceneRenderer(backend, null)
    await renderer.initialize(64, 64)

    // Initial probe allocation fails at cubemap creation.
    failCube = 'scene_reflection_probe'
    assert.throws(() => renderer._ensureReflectionProbeResources(64), /cube scene_reflection_probe failed/)
    assert.deepStrictEqual(
      [...backend.textures.keys()].filter(k => k.startsWith('scene_probe_') || k === 'scene_reflection_probe'),
      [],
      'initial probe failure must destroy partially created probe G-buffer textures'
    )
    assert.strictEqual(renderer._probeSize, 0, 'initial probe failure must leave _probeSize at 0')

    // Succeed at 64, then fail resizing to 128.
    failCube = null
    renderer._ensureReflectionProbeResources(64)
    assert.strictEqual(renderer._probeSize, 64)
    failCube = 'scene_reflection_probe'
    assert.throws(() => renderer._ensureReflectionProbeResources(128), /cube scene_reflection_probe failed/)
    assert.deepStrictEqual(
      [...backend.textures.keys()].filter(k => k.startsWith('scene_probe_') || k === 'scene_reflection_probe'),
      [],
      'probe resize failure must leave no orphaned probe textures'
    )
    assert.strictEqual(renderer._probeSize, 0, 'probe resize failure must reset _probeSize to 0')
  }
}

// MeshRenderer geometry cache keying & null-backend dispose (GAP-107).
{
  const uploaded = []
  const destroyed = []
  const backend = {
    uploadMeshData(meshId, pos, norm, uv, w, h, count) {
      uploaded.push({ meshId, count })
    },
    destroyTexture(id) {
      destroyed.push(id)
    }
  }
  const meshRenderer = new MeshRenderer(backend)
  const sharedEmpty = Object.freeze({})

  const box = meshRenderer.getGeometry('box', sharedEmpty)
  const sphere = meshRenderer.getGeometry('sphere', sharedEmpty)
  const plane = meshRenderer.getGeometry('plane', sharedEmpty)
  assert.notStrictEqual(box, sphere, 'sharing a meshParams object across box and sphere must not collide')
  assert.notStrictEqual(box.meshId, sphere.meshId)
  assert.notStrictEqual(box.vertexCount, sphere.vertexCount)
  assert.notStrictEqual(box, plane)
  assert.notStrictEqual(sphere, plane)
  assert.strictEqual(uploaded.length, 3, 'each distinct primitive type must upload once')

  // Repeated lookups for the same (meshType, params) reuse the cached handle.
  assert.strictEqual(meshRenderer.getGeometry('box', sharedEmpty), box)
  assert.strictEqual(meshRenderer.getGeometry('sphere', sharedEmpty), sphere)
  assert.strictEqual(meshRenderer.getGeometry('box', null), box, 'null meshParams must normalize to empty params without throwing')
  assert.strictEqual(meshRenderer.getGeometry('box', undefined), box, 'undefined meshParams must normalize to empty params without throwing')
  assert.strictEqual(meshRenderer.getGeometry('box', {}), box, 'equivalent empty object must hit the same box cache entry')
  assert.strictEqual(uploaded.length, 3, 'cache hits must not re-upload mesh textures')

  // Shared non-empty params object across different primitive types.
  const sharedSegmented = Object.freeze({ segments: 8 })
  const segSphere = meshRenderer.getGeometry('sphere', sharedSegmented)
  const segCylinder = meshRenderer.getGeometry('cylinder', sharedSegmented)
  assert.notStrictEqual(segSphere, segCylinder)
  assert.notStrictEqual(segSphere.meshId, segCylinder.meshId)
  assert.strictEqual(uploaded.length, 5)

  // dispose() destroys all three uploaded textures per cached geometry.
  meshRenderer.dispose()
  assert.strictEqual(destroyed.length, 15, 'dispose must destroy positions, normals, and uvs for every cached geometry')
  assert.strictEqual(meshRenderer._geometryCache.size, 0)

  // Null backend: getGeometry() and dispose() both succeed without throwing.
  const headless = new MeshRenderer(null)
  const headlessBox = headless.getGeometry('box', null)
  const headlessSphere = headless.getGeometry('sphere', sharedEmpty)
  assert.ok(headlessBox && headlessSphere && headlessBox !== headlessSphere)
  headless.dispose()
  assert.strictEqual(headless._geometryCache.size, 0)
  assert.strictEqual(headless._passStates.size, 0)
  assert.strictEqual(headless._variantStates.size, 0)
}

// Spotlight cone uniforms clamp outerRad to PI and preserve cosOuter <= cosInner
// across the full validated angle (0..180) and penumbra (0..1) domain.
{
  const renderer = new SceneRenderer(null, null)
  const lights = [
    { lightType: 'spot', position: [0, 0, 4], direction: [0, 0, -1], color: [1, 1, 1], intensity: 1, falloff: 0, angle: 170, penumbra: 0.5 },
    { lightType: 'spot', position: [0, 0, 4], direction: [0, 0, -1], color: [1, 1, 1], intensity: 1, falloff: 0, angle: 180, penumbra: 0.1 },
    { lightType: 'spot', position: [0, 0, 4], direction: [0, 0, -1], color: [1, 1, 1], intensity: 1, falloff: 0, angle: 45, penumbra: 0 },
    { lightType: 'spot', position: [0, 0, 4], direction: [0, 0, -1], color: [1, 1, 1], intensity: 1, falloff: 0, angle: 0, penumbra: 0.5 },
    { lightType: 'spot', position: [0, 0, 4], direction: [0, 0, -1], color: [1, 1, 1], intensity: 1, falloff: 0, angle: 45, penumbra: 0.1 }
  ]
  const state = { pass: { uniforms: {} }, lightCount: -1 }
  renderer._buildLightingUniforms(state, [0, 0, 5], lights, [0, 0, 0], [0.1, 0.1, 0.1], [0.1, 0.1, 0.1], 0, 0, 0, 0)

  const u = state.pass.uniforms
  for (let i = 0; i < lights.length; i++) {
    const ci = u[`u_lights[${i}].cosInner`]
    const co = u[`u_lights[${i}].cosOuter`]
    assert.ok(co <= ci, `light[${i}] angle=${lights[i].angle} penumbra=${lights[i].penumbra}: expected cosOuter (${co}) <= cosInner (${ci})`)
    assert.ok(co >= -1 && co <= 1 && ci >= -1 && ci <= 1, `light[${i}] cosines must remain in [-1, 1]`)
  }
  // angle=170, penumbra=0.5 clamps outerRad to PI (cosOuter === -1 < cosInner).
  assert.strictEqual(u['u_lights[0].cosOuter'], -1)
  assert.ok(Math.abs(u['u_lights[0].cosInner'] - Math.cos(170 * Math.PI / 180)) < 1e-12)
  assert.ok(u['u_lights[0].cosOuter'] < u['u_lights[0].cosInner'])
  // angle=180, penumbra=0.1 clamps both to PI (-1).
  assert.strictEqual(u['u_lights[1].cosInner'], -1)
  assert.strictEqual(u['u_lights[1].cosOuter'], -1)
  // angle=45, penumbra=0 yields equal edges at cos(45 deg).
  assert.strictEqual(u['u_lights[2].cosOuter'], u['u_lights[2].cosInner'])
  assert.ok(Math.abs(u['u_lights[2].cosInner'] - Math.cos(45 * Math.PI / 180)) < 1e-12)
  // angle=0, penumbra=0.5 yields equal edges at cos(0) = 1.
  assert.strictEqual(u['u_lights[3].cosInner'], 1)
  assert.strictEqual(u['u_lights[3].cosOuter'], 1)
  // Standard spot (angle=45, penumbra=0.1) retains strict ordering and exact angles.
  assert.ok(Math.abs(u['u_lights[4].cosInner'] - Math.cos(45 * Math.PI / 180)) < 1e-12)
  assert.ok(Math.abs(u['u_lights[4].cosOuter'] - Math.cos(49.5 * Math.PI / 180)) < 1e-12)
  assert.ok(u['u_lights[4].cosOuter'] < u['u_lights[4].cosInner'])
}

// VolumeRenderer.buildVolumePasses refreshes u_volumeAtlas when VolumeNode.surface
// changes while preserving per-node pass state object reuse across frames and variants.
{
  const stubMeshRenderer = {
    getGeometry: () => ({ meshId: 'box_1', texWidth: 16, vertexCount: 36 })
  }
  const volumeRenderer = new VolumeRenderer(stubMeshRenderer)
  const node = new VolumeNode({ surface: 'vol0', mode: 'smooth', threshold: 0.4 })
  const cam = new CameraNode()

  const main1 = volumeRenderer.buildVolumePasses([node], {}, cam, 640, 480)[0]
  const planar1 = volumeRenderer.buildVolumePasses([node], {}, cam, 640, 480, { passId: 'scene_planar_gbuf' })[0]
  assert.strictEqual(main1.inputs.u_volumeAtlas, 'global_vol0')
  assert.strictEqual(planar1.inputs.u_volumeAtlas, 'global_vol0')
  assert.strictEqual(main1.uniforms.u_mode, 0)
  assert.strictEqual(main1.uniforms.u_threshold, 0.4)

  // Unchanged frame reuses pass, inputs, and cached atlas binding string.
  const mainSame = volumeRenderer.buildVolumePasses([node], {}, cam, 640, 480)[0]
  assert.strictEqual(mainSame, main1, 'unchanged frame must reuse pass object')
  assert.strictEqual(mainSame.inputs, main1.inputs, 'unchanged frame must reuse inputs object')
  assert.strictEqual(mainSame.inputs.u_volumeAtlas, 'global_vol0')

  // Mutating node.surface refreshes u_volumeAtlas in place on every variant.
  node.surface = 'vol1'
  node.mode = 'voxel'
  node.threshold = 0.7
  const main2 = volumeRenderer.buildVolumePasses([node], {}, cam, 640, 480)[0]
  const planar2 = volumeRenderer.buildVolumePasses([node], {}, cam, 640, 480, { passId: 'scene_planar_gbuf' })[0]
  assert.strictEqual(main2, main1, 'surface update must preserve main pass object identity')
  assert.strictEqual(main2.inputs, main1.inputs, 'surface update must preserve main inputs object identity')
  assert.strictEqual(main2.inputs.u_volumeAtlas, 'global_vol1', 'main pass must track updated node.surface')
  assert.strictEqual(main2.uniforms.u_mode, 1)
  assert.strictEqual(main2.uniforms.u_threshold, 0.7)
  assert.strictEqual(planar2, planar1, 'surface update must preserve secondary variant pass identity')
  assert.strictEqual(planar2.inputs, planar1.inputs, 'surface update must preserve secondary variant inputs identity')
  assert.strictEqual(planar2.inputs.u_volumeAtlas, 'global_vol1', 'secondary variant must track updated node.surface')

  // Switching back to the original surface updates in place again.
  node.surface = 'vol0'
  const main3 = volumeRenderer.buildVolumePasses([node], {}, cam, 640, 480)[0]
  assert.strictEqual(main3, main1)
  assert.strictEqual(main3.inputs.u_volumeAtlas, 'global_vol0')
}

// Host LightNode zero-length or float32-underflow light directions fall back
// to DEFAULT_LIGHT_DIRECTION ([0, -1, 0]), and float32-overflowing vectors normalize safely.
{
  const renderer = new SceneRenderer(null, null)
  const lights = [
    { lightType: 'directional', direction: [0, 0, 0], color: [1, 1, 1], intensity: 1 },
    { lightType: 'spot', position: [0, 3, 3], direction: [0, 0, 0], color: [1, 1, 1], intensity: 1 },
    { lightType: 'directional', direction: [1e-25, 0, 0], color: [1, 1, 1], intensity: 1 },
    { lightType: 'directional', direction: [1e20, 0, 0], color: [1, 1, 1], intensity: 1 },
    { lightType: 'directional', direction: [1, -1, 0], color: [1, 1, 1], intensity: 1 }
  ]
  const state = { pass: { uniforms: {} }, lightCount: -1 }
  renderer._buildLightingUniforms(state, [0, 0, 5], lights, [0, 0, 0], [0.1, 0.1, 0.1], [0.1, 0.1, 0.1], 0, 0, 0, 0)
  const u = state.pass.uniforms
  assert.deepStrictEqual(u['u_lights[0].direction'], [0, -1, 0], 'zero directional dir falls back to default')
  assert.deepStrictEqual(u['u_lights[1].direction'], [0, -1, 0], 'zero spot dir falls back to default')
  assert.deepStrictEqual(u['u_lights[2].direction'], [0, -1, 0], 'float32-underflow dir falls back to default')
  assert.deepStrictEqual(u['u_lights[3].direction'], [1, 0, 0], 'float32-overflow dir normalizes safely')
  assert.deepStrictEqual(u['u_lights[4].direction'], [1, -1, 0], 'valid non-zero dir preserved')
}

// VolumeRenderer and MeshRenderer own-property mode/materialId lookups and null materials tolerance.
{
  const meshRenderer = new MeshRenderer(null)
  const volumeRenderer = new VolumeRenderer(meshRenderer)
  const cam = new CameraNode()

  for (const protoKey of ['toString', 'constructor', 'valueOf']) {
    const volNode = new VolumeNode({ surface: 'vol0', mode: protoKey, material: protoKey, threshold: 0.5 })
    const pass = volumeRenderer.buildVolumePasses([volNode], {}, cam, 64, 64)[0]
    assert.strictEqual(pass.uniforms.u_mode, 0, `VolumeRenderer prototype mode '${protoKey}' must fall back to 0`)
    assert.strictEqual(pass.uniforms.u_hasMaterial, 0, `VolumeRenderer prototype materialId '${protoKey}' must leave u_hasMaterial at 0`)
    assert.deepStrictEqual(Array.from(pass.uniforms.u_baseColor), [1, 1, 1, 1], 'VolumeRenderer must fall back to EMPTY_MATERIAL baseColor')
  }

  const inheritedMats = Object.create({
    mat1: { baseColor: [0.2, 0.4, 0.6], pbr: { metallic: 0.9, roughness: 0.2 }, emission: 2 }
  })
  const volInherited = new VolumeNode({ surface: 'vol0', mode: 'voxel', material: 'mat1', threshold: 0.5 })
  const vInheritedPass = volumeRenderer.buildVolumePasses([volInherited], inheritedMats, cam, 64, 64)[0]
  assert.strictEqual(vInheritedPass.uniforms.u_mode, 1, 'valid voxel mode preserved')
  assert.strictEqual(vInheritedPass.uniforms.u_hasMaterial, 0, 'VolumeRenderer must ignore inherited material properties')

  const vNullPass = volumeRenderer.buildVolumePasses([volInherited], null, cam, 64, 64)[0]
  assert.strictEqual(vNullPass.uniforms.u_hasMaterial, 0, 'VolumeRenderer tolerates null materials')

  const ownMats = {
    mat1: { baseColor: [0.2, 0.4, 0.6], pbr: { metallic: 0.8, roughness: 0.25 }, emission: 1.5 }
  }
  const vOwnPass = volumeRenderer.buildVolumePasses([volInherited], ownMats, cam, 64, 64)[0]
  assert.strictEqual(vOwnPass.uniforms.u_hasMaterial, 1, 'VolumeRenderer resolves own material record')
  assert.strictEqual(vOwnPass.uniforms.u_metallic, 0.8)

  const meshNode = new MeshNode({ meshType: 'box', material: 'mat1' })
  for (const badMaterials of [null, undefined, inheritedMats]) {
    const mPass = meshRenderer.buildMeshPasses([meshNode], badMaterials, cam, 64, 64)[0]
    assert.deepStrictEqual(Array.from(mPass.uniforms.u_baseColor), [1, 1, 1, 1], 'MeshRenderer must fall back to EMPTY_MATERIAL for null/undefined/inherited materials')
    assert.strictEqual(mPass.uniforms.u_metallic, 0)
    assert.strictEqual(mPass.uniforms.u_roughness, 1)
  }

  for (const protoKey of ['toString', 'constructor', 'valueOf']) {
    const protoMesh = new MeshNode({ meshType: 'box', material: protoKey })
    const mPass = meshRenderer.buildMeshPasses([protoMesh], {}, cam, 64, 64)[0]
    assert.deepStrictEqual(Array.from(mPass.uniforms.u_baseColor), [1, 1, 1, 1], `MeshRenderer prototype materialId '${protoKey}' must fall back to EMPTY_MATERIAL`)
    assert.strictEqual(mPass.uniforms.u_metallic, 0)
  }

  const mOwnPass = meshRenderer.buildMeshPasses([meshNode], ownMats, cam, 64, 64)[0]
  assert.deepStrictEqual(Array.from(mOwnPass.uniforms.u_baseColor), [0.2, 0.4, 0.6, 1], 'MeshRenderer resolves own material record')
  assert.strictEqual(mOwnPass.uniforms.u_metallic, 0.8)
  assert.strictEqual(mOwnPass.uniforms.u_roughness, 0.25)
}

// SceneRenderer LIGHT_TYPE_CODE own-property lookup, finite light uniforms, cubemap face bounds, and resize validation (GAP-260).
{
  const sr = new SceneRenderer(null, null)
  const state = sr._lightingPassState
  sr._buildLightingUniforms(
    state,
    [0, 0, 5],
    [
      { lightType: 'toString', angle: NaN, penumbra: 0.1, intensity: NaN, falloff: Infinity },
      { lightType: 'constructor', angle: Infinity, penumbra: NaN, intensity: -Infinity, falloff: -Infinity },
      { lightType: 'spot', angle: 0, penumbra: Infinity, intensity: 0, falloff: 2 }
    ],
    [0, 0, 0],
    [0.1, 0.1, 0.1],
    [0.1, 0.1, 0.1],
    0,
    0,
    0,
    0
  )
  const u = state.pass.uniforms
  assert.strictEqual(u['u_lights[0].lightType'], 0, 'prototype lightType toString must fall back to 0')
  assert.strictEqual(u['u_lights[1].lightType'], 0, 'prototype lightType constructor must fall back to 0')
  assert.strictEqual(u['u_lights[2].lightType'], 2, 'valid spot lightType preserved')
  for (let i = 0; i < 3; i++) {
    assert.ok(Number.isFinite(u[`u_lights[${i}].cosInner`]), `u_lights[${i}].cosInner must be finite`)
    assert.ok(Number.isFinite(u[`u_lights[${i}].cosOuter`]), `u_lights[${i}].cosOuter must be finite`)
    assert.ok(Number.isFinite(u[`u_lights[${i}].intensity`]), `u_lights[${i}].intensity must be finite`)
    assert.ok(Number.isFinite(u[`u_lights[${i}].falloff`]), `u_lights[${i}].falloff must be finite`)
  }
  assert.strictEqual(u['u_lights[0].intensity'], 1, 'non-finite intensity falls back to 1')
  assert.strictEqual(u['u_lights[0].falloff'], 0, 'non-finite falloff falls back to 0')
  assert.strictEqual(u['u_lights[2].intensity'], 0, 'valid zero intensity preserved')
  assert.strictEqual(u['u_lights[2].falloff'], 2, 'valid finite falloff preserved')
  assert.strictEqual(u['u_lights[2].cosOuter'], 1, 'angle=0 with penumbra=Infinity must not produce NaN')

  await sr.initialize(64, 64)
  for (const [w, h] of [[0, 64], [64, 0], [-1, 64], [64, -1], [1.5, 64], [64, NaN], [Infinity, 64]]) {
    assert.throws(() => sr.resize(w, h), RangeError, `resize(${w}, ${h}) must throw RangeError`)
  }
  assert.strictEqual(sr._width, 64, 'failed resize must preserve _width')
  assert.strictEqual(sr._height, 64, 'failed resize must preserve _height')

  const tree = treeWithLights([{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }])
  for (const badFace of [-1, 6, 1.5, NaN, '0', null]) {
    await assert.rejects(
      () => sr.renderCubemapFace(tree, { elapsed: 0 }, badFace, 'scene_color'),
      RangeError,
      `renderCubemapFace(${String(badFace)}) must reject with RangeError`
    )
  }
}

// GAP-276: MeshRenderer.getGeometry handles cyclic meshParams, buildMeshPasses/buildVolumePasses guard null opts/lists, and invertOrIdentity guards null nodes
{
  const meshRenderer = new MeshRenderer(null)
  const volumeRenderer = new VolumeRenderer(meshRenderer)
  const cam = new CameraNode()

  const cyclicParams = { size: 2 }
  cyclicParams.self = cyclicParams
  const h1 = meshRenderer.getGeometry('box', cyclicParams)
  const h2 = meshRenderer.getGeometry('box', cyclicParams)
  assert.ok(h1 && h1.vertexCount > 0, 'getGeometry must succeed on cyclic meshParams')
  assert.strictEqual(h1, h2, 'getGeometry must reuse cached geometry for identical cyclic meshParams')

  assert.deepStrictEqual(meshRenderer.buildMeshPasses([], {}, cam, 100, 100, null), [])
  assert.deepStrictEqual(meshRenderer.buildMeshPasses(null, {}, cam, 100, 100), [])
  assert.deepStrictEqual(meshRenderer.buildMeshPasses(null, {}, cam, 100, 100, null), [])
  const singleMesh = [new MeshNode({ meshType: 'box' })]
  assert.strictEqual(meshRenderer.buildMeshPasses(singleMesh, {}, cam, 100, 100, null).length, 1)

  assert.deepStrictEqual(volumeRenderer.buildVolumePasses([], {}, cam, 100, 100, null), [])
  assert.deepStrictEqual(volumeRenderer.buildVolumePasses(null, {}, cam, 100, 100), [])
  assert.deepStrictEqual(volumeRenderer.buildVolumePasses(null, {}, cam, 100, 100, null), [])
  const singleVol = [new VolumeNode({ surface: 'vol0' })]
  assert.strictEqual(volumeRenderer.buildVolumePasses(singleVol, {}, cam, 100, 100, null).length, 1)

  const out = new Float32Array(16)
  const singular = new Float32Array(16)
  const inverted = invertOrIdentity(out, singular, null, 'mesh')
  assert.strictEqual(inverted, false, 'invertOrIdentity on singular matrix with null node returns false')
  assert.strictEqual(out[0], 1)
  assert.strictEqual(out[5], 1)
  assert.strictEqual(out[10], 1)
  assert.strictEqual(out[15], 1)
}

// GAP-320: MeshRenderer.getGeometry handles BigInt meshParams and non-string/Symbol meshType, and buildMeshPasses/buildVolumePasses validate camera and meshRenderer
{
  const meshRenderer = new MeshRenderer(null)
  const volumeRenderer = new VolumeRenderer(meshRenderer)
  const cam = new CameraNode()

  const bigParams1 = { size: [1, 1, 1], tag: 1n }
  const bigParams1Copy = { size: [1, 1, 1], tag: 1n }
  const bigParams2 = { size: [1, 1, 1], tag: 2n }
  const strParams = { size: [1, 1, 1], tag: '1n' }
  const hBig1 = meshRenderer.getGeometry('box', bigParams1)
  const hBig1Copy = meshRenderer.getGeometry('box', bigParams1Copy)
  const hBig2 = meshRenderer.getGeometry('box', bigParams2)
  const hStr = meshRenderer.getGeometry('box', strParams)
  assert.ok(hBig1 && hBig1.vertexCount > 0, 'getGeometry must succeed on BigInt meshParams')
  assert.strictEqual(hBig1, hBig1Copy, 'getGeometry must hit cache for structurally identical BigInt params')
  assert.notStrictEqual(hBig1, hBig2, 'getGeometry must distinguish different BigInt values')
  assert.notStrictEqual(hBig1, hStr, 'getGeometry must not collide BigInt 1n with string "1n"')

  const nestedCyclicBig = { size: [1, 1, 1], arr: [1n, 2n], nested: { id: 3n } }
  nestedCyclicBig.self = nestedCyclicBig
  const hNested = meshRenderer.getGeometry('box', nestedCyclicBig)
  assert.ok(hNested && hNested.vertexCount > 0, 'getGeometry must handle nested/array BigInt with cycle')

  for (const badType of [Symbol('box'), null, undefined, 123, {}]) {
    assert.strictEqual(meshRenderer.getGeometry(badType, {}), null, `getGeometry must return null for non-string meshType ${String(badType)}`)
  }

  const singleMesh = [new MeshNode({ meshType: 'box' })]
  const singleVol = [new VolumeNode({ surface: 'vol0' })]
  for (const badCamera of [null, undefined, 42, {}, { getViewMatrix() {} }, { getProjectionMatrix() {} }]) {
    assert.throws(
      () => meshRenderer.buildMeshPasses(singleMesh, {}, badCamera, 64, 64),
      { name: 'TypeError', message: /camera/ },
      'buildMeshPasses must throw explicit TypeError on invalid camera'
    )
    assert.throws(
      () => volumeRenderer.buildVolumePasses(singleVol, {}, badCamera, 64, 64),
      { name: 'TypeError', message: /camera/ },
      'buildVolumePasses must throw explicit TypeError on invalid camera'
    )
  }

  for (const badMeshRenderer of [null, undefined, {}]) {
    const brokenVol = new VolumeRenderer(badMeshRenderer)
    assert.deepStrictEqual(brokenVol.buildVolumePasses([], {}, cam, 64, 64), [])
    assert.throws(
      () => brokenVol.buildVolumePasses(singleVol, {}, cam, 64, 64),
      { name: 'TypeError', message: /meshRenderer/ },
      'buildVolumePasses must throw explicit TypeError on missing/invalid meshRenderer'
    )
  }
}

// GAP-349: invertOrIdentity warning formatting and MeshRenderer/VolumeRenderer non-string materialId, mode, and surface guards
{
  const meshRenderer = new MeshRenderer(null)
  const volumeRenderer = new VolumeRenderer(meshRenderer)
  const cam = new CameraNode()
  const nullProto = Object.create(null)
  const toxic = Object.create(null)
  Object.defineProperty(toxic, Symbol.toStringTag, {
    get() { throw new Error('tag boom') }
  })

  // 1. invertOrIdentity resets out to identity and logs warning safely for Symbol, null-prototype, and toxic metadata
  const origWarn = console.warn
  const warnings = []
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    const singular = new Float32Array(16)
    for (const [node, kind] of [
      [{ id: Symbol('meshSym'), _scale: [Symbol('sx'), 0, 1] }, 'mesh'],
      [{ id: nullProto, _scale: [nullProto, 0, 1] }, nullProto],
      [{ id: toxic, _scale: [toxic, 0, 1] }, Symbol('volumeKind')]
    ]) {
      const out = new Float32Array(16).fill(9)
      const inverted = invertOrIdentity(out, singular, node, kind)
      assert.strictEqual(inverted, false)
      assert.strictEqual(out[0], 1)
      assert.strictEqual(out[5], 1)
      assert.strictEqual(out[10], 1)
      assert.strictEqual(out[15], 1)
    }
  } finally {
    console.warn = origWarn
  }
  assert.strictEqual(warnings.length, 3)

  // 2. MeshRenderer.buildMeshPasses guards null-prototype materialId and non-string albedoSurface
  for (const badMatId of [nullProto, Symbol('mat'), toxic]) {
    const node = new MeshNode({ meshType: 'box' })
    node.materialId = badMatId
    const passes = meshRenderer.buildMeshPasses([node], { ok: {} }, cam, 64, 64)
    assert.strictEqual(passes.length, 1)
  }

  for (const badSurface of [Symbol('o0'), nullProto, toxic]) {
    const node = new MeshNode({ meshType: 'box' })
    node.materialId = 'm1'
    const passes = meshRenderer.buildMeshPasses(
      [node],
      { m1: { albedoSurface: badSurface } },
      cam,
      64,
      64,
      { albedoFallbackTexture: 'scene_albedo_fallback' }
    )
    assert.strictEqual(passes.length, 1)
    assert.strictEqual(passes[0].uniforms.u_hasAlbedoTexture, 0)
    assert.strictEqual(passes[0].inputs.u_albedoTexture, 'scene_albedo_fallback')
  }

  // 3. VolumeRenderer.buildVolumePasses guards null-prototype materialId/mode and Symbol/null-prototype surface
  for (const badVal of [nullProto, Symbol('vol'), toxic]) {
    const node = new VolumeNode({ surface: badVal })
    node.materialId = badVal
    node.mode = badVal
    const passes = volumeRenderer.buildVolumePasses([node], { ok: {} }, cam, 64, 64)
    assert.strictEqual(passes.length, 1)
    assert.strictEqual(passes[0].uniforms.u_mode, 0)
    assert.strictEqual(passes[0].uniforms.u_hasMaterial, 0)
    assert.strictEqual(typeof passes[0].inputs.u_volumeAtlas, 'string')
  }
}

// GAP-308: SceneRenderer initialize rollback, nested beginCubemapExport, null sceneTree, null light entries
{
  const sr = new SceneRenderer(null, null)
  await sr.initialize(64, 64)
  const prevConfig = sr.gbufferConfig
  await assert.rejects(() => sr.initialize(0, 0), RangeError)
  assert.strictEqual(sr._width, 64, 'failed initialize must preserve _width')
  assert.strictEqual(sr._height, 64, 'failed initialize must preserve _height')
  assert.strictEqual(sr.gbufferConfig, prevConfig, 'failed initialize must preserve gbufferConfig')

  sr._probeInitialized = true
  sr._probeNextFace = 4
  sr.beginCubemapExport()
  sr.beginCubemapExport()
  sr.endCubemapExport()
  assert.strictEqual(sr._probeInitialized, true, 'nested beginCubemapExport must preserve _probeInitialized')
  assert.strictEqual(sr._probeNextFace, 4, 'nested beginCubemapExport must preserve _probeNextFace')

  const fb = {
    textures: new Map(),
    createTexture() {},
    destroyTexture() {},
    compileProgram: async () => {},
    beginFrame() {},
    endFrame() {},
    executePasses: Backend.prototype.executePasses,
    executePass() {},
    clearTexture() {},
  }
  const sr2 = new SceneRenderer(fb, null)
  await sr2.initialize(32, 32)
  await assert.rejects(
    () => sr2.render(null, null),
    (err) => err instanceof TypeError && err.message.includes('SceneRenderer.render') && !err.message.includes('Cannot read properties')
  )
  await assert.rejects(
    () => sr2.renderCubemapFace(null, null, 0, 'o0'),
    (err) => err instanceof TypeError && err.message.includes('SceneRenderer.renderCubemapFace') && !err.message.includes('Cannot read properties')
  )
  sr2._buildLightingUniforms(
    sr2._lightingPassState, [0, 0, 5], [null], [0, 0, 0], [0, 0, 0], [0, 0, 0], 0, 0, 0, 0
  )
  assert.strictEqual(sr2._lightingPassState.pass.uniforms['u_lights[0].intensity'], 0, 'null light entry should populate inert zero-intensity slot')
  assert.strictEqual(sr2._lightingPassState.pass.uniforms['u_lights[0].lightType'], 1, 'null light entry should default to inert directional light')
}

// GAP-354: SceneRenderer._buildLightingUniforms falls back to 0 on non-string lightType (e.g. null-prototype object, Symbol)
{
  const sr = new SceneRenderer()
  const state = { pass: { uniforms: {} }, lightCount: 4 }
  sr._buildLightingUniforms(
    state,
    [0, 0, 1],
    [
      { lightType: Object.create(null) },
      { lightType: Symbol('spot') },
      { lightType: 123 },
      { lightType: 'spot' }
    ],
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
    0,
    0
  )
  assert.strictEqual(state.pass.uniforms['u_lights[0].lightType'], 0)
  assert.strictEqual(state.pass.uniforms['u_lights[1].lightType'], 0)
  assert.strictEqual(state.pass.uniforms['u_lights[2].lightType'], 0)
  assert.strictEqual(state.pass.uniforms['u_lights[3].lightType'], 2)
}

// SceneRenderer render error abort, async lifecycle race, pre-init resize, and resilient dispose
{
  // 1. Mid-frame pass error calls abortFrame() instead of endFrame() and rethrows the pass error.
  let framesBegun = 0
  let framesEnded = 0
  let framesAborted = 0
  const errBackend = {
    textures: new Map(),
    programs: new Map(),
    createTexture(id) { this.textures.set(id, { id }) },
    destroyTexture(id) { this.textures.delete(id) },
    async compileProgram(id) { this.programs.set(id, { id }) },
    releaseProgram() {},
    beginFrame() { framesBegun++ },
    endFrame() { framesEnded++ },
    abortFrame() { framesAborted++ },
    executePasses: Backend.prototype.executePasses,
    executePass() { throw new Error('pass execution boom') },
    clearTexture() {},
    uploadMeshData() {},
  }
  const srAbort = new SceneRenderer(errBackend, null)
  await srAbort.initialize(32, 32)
  const simpleTree = SceneTree.fromIR({
    camera: { fov: 60, near: 0.1, far: 1000, position: [0, 0, 5], target: [0, 0, 0] },
    lights: [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
    settings: {},
    materials: {},
    nodes: [{ id: 'b0', type: 'mesh', meshType: 'box', meshParams: {}, transform: {}, children: [], parent: null }],
  })
  await assert.rejects(() => srAbort.render(simpleTree, { elapsed: 0 }, 'scene_color'), /pass execution boom/)
  assert.strictEqual(framesBegun, 1)
  assert.strictEqual(framesEnded, 0, 'aborted frame must not call endFrame()')
  assert.strictEqual(framesAborted, 1, 'aborted frame must call abortFrame()')
  srAbort.dispose()

  // 2. Concurrent dispose() while render() prepares lighting releases the compiled program and skips beginFrame().
  let releaseLightingCompile
  let raceFramesBegun = 0
  const raceReleased = []
  const raceBackend = {
    textures: new Map(),
    programs: new Map(),
    createTexture(id) { this.textures.set(id, { id }) },
    destroyTexture(id) { this.textures.delete(id) },
    compileProgram(id) {
      if (id.split('@')[0] === 'scene_lighting') {
        return new Promise((resolve) => {
          releaseLightingCompile = () => {
            this.programs.set(id, { id })
            resolve()
          }
        })
      }
      this.programs.set(id, { id })
      return Promise.resolve()
    },
    releaseProgram(prog) { raceReleased.push(prog.id) },
    beginFrame() { raceFramesBegun++ },
    endFrame() {},
    abortFrame() {},
    executePasses: Backend.prototype.executePasses,
    executePass() {},
    clearTexture() {},
    uploadMeshData() {},
  }
  const srRace = new SceneRenderer(raceBackend, null)
  await srRace.initialize(32, 32)
  const pendingRender = srRace.render(simpleTree, { elapsed: 0 }, 'scene_color')
  srRace.dispose()
  releaseLightingCompile()
  await pendingRender
  assert.strictEqual(raceFramesBegun, 0, 'render disposed during shader compile must not begin a frame')
  assert.strictEqual(raceBackend.programs.size, 0, 'late lighting shader must be released after dispose')
  assert.strictEqual(raceReleased.filter(id => id.split('@')[0] === 'scene_lighting').length, 1, 'late lighting shader must invoke releaseProgram')
  assert.strictEqual(srRace._lastLightCount, undefined, 'disposed renderer must not cache _lastLightCount')

  // 3. Concurrent dispose() during initialize() cleans up compiled programs and keeps _initialized false.
  let releaseSsrCompile
  const initRaceBackend = {
    textures: new Map(),
    programs: new Map(),
    createTexture(id) { this.textures.set(id, { id }) },
    destroyTexture(id) { this.textures.delete(id) },
    compileProgram(id) {
      if (id === 'scene_ssr') {
        return new Promise((resolve) => {
          releaseSsrCompile = () => {
            this.programs.set(id, { id })
            resolve()
          }
        })
      }
      this.programs.set(id, { id })
      return Promise.resolve()
    },
    releaseProgram() {},
  }
  const srInitRace = new SceneRenderer(initRaceBackend, null)
  const pendingInit = srInitRace.initialize(32, 32)
  await new Promise(resolve => setTimeout(resolve, 0))
  srInitRace.dispose()
  releaseSsrCompile()
  await pendingInit
  assert.strictEqual(srInitRace._initialized, false, 'disposed initialize() must not mark renderer initialized')
  assert.strictEqual(initRaceBackend.textures.size, 0, 'disposed initialize() must not strand textures')
  assert.strictEqual(initRaceBackend.programs.size, 0, 'disposed initialize() must not strand programs')

  // 4. resize() before initialize() updates dimensions without allocating backend textures.
  const preInitCreated = []
  const preInitBackend = {
    textures: new Map(),
    createTexture(id) { preInitCreated.push(id) },
    destroyTexture() {},
  }
  const srPreInit = new SceneRenderer(preInitBackend, null)
  srPreInit.resize(64, 48)
  assert.strictEqual(srPreInit._width, 64)
  assert.strictEqual(srPreInit._height, 48)
  assert.strictEqual(preInitCreated.length, 0, 'resize() before initialize() must not create backend textures')

  // 5. SceneRenderer.dispose() and MeshRenderer.dispose() survive throwing destroyTexture() and still clear programs and geometry caches.
  let throwOnce = true
  const resilientReleased = []
  const resilientDestroyed = []
  const resilientBackend = {
    textures: new Map(),
    programs: new Map(),
    createTexture(id) { this.textures.set(id, { id }) },
    destroyTexture(id) {
      resilientDestroyed.push(id)
      if (throwOnce) {
        throwOnce = false
        throw new Error('destroyTexture boom')
      }
      this.textures.delete(id)
    },
    async compileProgram(id) { this.programs.set(id, { id }) },
    releaseProgram(prog) { resilientReleased.push(prog.id) },
    uploadMeshData(meshId) {
      this.textures.set(`global_${meshId}_positions`, { id: `global_${meshId}_positions` })
      this.textures.set(`global_${meshId}_normals`, { id: `global_${meshId}_normals` })
      this.textures.set(`global_${meshId}_uvs`, { id: `global_${meshId}_uvs` })
    },
  }
  const srResilient = new SceneRenderer(resilientBackend, null)
  await srResilient.initialize(32, 32)
  srResilient.meshRenderer.getGeometry('box', {})
  assert.doesNotThrow(() => srResilient.dispose())
  assert.strictEqual(resilientBackend.programs.size, 0, 'all scene programs released despite destroyTexture throw')
  assert.ok(resilientReleased.length >= 6, 'releaseProgram invoked for all compiled scene programs')
  assert.strictEqual(srResilient.meshRenderer._geometryCache.size, 0, 'MeshRenderer geometry cache cleared')

  let meshThrowOnce = true
  const meshDestroyed = []
  const mrResilient = new MeshRenderer({
    uploadMeshData() {},
    destroyTexture(id) {
      meshDestroyed.push(id)
      if (meshThrowOnce) {
        meshThrowOnce = false
        throw new Error('mesh destroy boom')
      }
    },
  })
  mrResilient.getGeometry('box', {})
  assert.doesNotThrow(() => mrResilient.dispose())
  assert.strictEqual(meshDestroyed.length, 3, 'MeshRenderer.dispose attempts all three geometry textures despite first throw')
  assert.strictEqual(mrResilient._geometryCache.size, 0, 'MeshRenderer.dispose clears geometry cache')
}

// GAP-637: VolumeRenderer.buildVolumePasses guards malformed volume nodes and invalid camera/node matrices
{
  const stubMeshRenderer = { getGeometry: () => ({ meshId: 'box_m', vertexCount: 36, texWidth: 4 }) }
  const vr = new VolumeRenderer(stubMeshRenderer)
  const goodCam = { getViewMatrix: () => new Float32Array(16), getProjectionMatrix: () => new Float32Array(16) }

  // Malformed nodes without getWorldMatrix or returning non-matrix are skipped safely
  const skipped = vr.buildVolumePasses(
    [{}, { getWorldMatrix: () => null }, { getWorldMatrix: () => new Float32Array(4) }],
    {},
    goodCam,
    64,
    64
  )
  assert.strictEqual(skipped.length, 0)

  // Invalid camera view/projection matrices throw explicit TypeError
  const validNode = new VolumeNode({ surface: 'vol0' })
  assert.throws(
    () => vr.buildVolumePasses([validNode], {}, { getViewMatrix: () => null, getProjectionMatrix: () => new Float32Array(16) }, 64, 64),
    (err) => err instanceof TypeError && err.message.includes('getViewMatrix')
  )
  assert.throws(
    () => vr.buildVolumePasses([validNode], {}, { getViewMatrix: () => new Float32Array(16), getProjectionMatrix: () => new BigInt64Array(16) }, 64, 64),
    (err) => err instanceof TypeError && err.message.includes('getProjectionMatrix')
  )
}

// SceneRenderer formats Symbol/null-prototype resize/face inputs safely and normalizes non-array lights/nodes
{
  const backend = stubBackend()
  const renderer = new SceneRenderer(backend, null)
  await renderer.initialize(32, 32)

  for (const bad of [Symbol('d'), Object.create(null)]) {
    assert.throws(() => renderer.resize(bad, 10), RangeError)
    assert.throws(() => renderer.resize(10, bad), RangeError)
    await assert.rejects(() => renderer.renderCubemapFace({}, null, bad, 'screen'), RangeError)
  }

  // Non-convertible light direction entries fall back cleanly instead of throwing TypeError
  renderer._buildLightingUniforms(
    renderer._lightingPassState,
    [0, 0, 5],
    [{ direction: [Symbol('x'), 0, 0] }, { direction: [Object.create(null), 0, 0] }],
    [0, 0, 0], [0, 0, 0], [0, 0, 0], 0, 0
  )
  assert.deepStrictEqual([...renderer._lightingPassState.pass.uniforms['u_lights[0].direction']], [0, -1, 0])
  assert.deepStrictEqual([...renderer._lightingPassState.pass.uniforms['u_lights[1].direction']], [0, -1, 0])

  // Non-array lights / null mesh entries render without crashing
  await renderer.render({
    getMeshNodes: () => [null],
    getVolumeNodes: () => null,
    lights: {},
  }, null)
}

// A compile that ends after its lifecycle leaves the programs of the next one alone. Both backends hold programs
// by name, and register one when its compile ends.
{
  const scene = (lights, copies) => SceneTree.fromIR(compileScene(compile(`search synth
scene(${'light(type: "directional", dir: [0, -1, 0]), '.repeat(lights)}${copies ? 'iterate(i: 3, mesh("sphere", id: "beads", pos: [i.index * 2, 0, 0])), ' : ''}mesh("box", id: "crate")).write(o0)
render(o0)`)))
  const byName = lang => ({
    device: lang === 'wgsl' ? {} : undefined,
    textures: new Map(),
    programs: new Map(),
    passes: [],
    compiled: 0,
    released: new Set(),
    createTexture(id) { this.textures.set(id, { id }) },
    createCubeTexture(id) { this.textures.set(id, { id }) },
    destroyTexture(id) { this.textures.delete(id) },
    uploadMeshData(id) {
      for (const part of ['positions', 'normals', 'uvs']) this.createTexture(`global_${id}_${part}`)
      return { success: true }
    },
    uploadDataTexture(id) { this.createTexture(id) },
    async compileProgram(id, spec) {
      const program = { vertex: spec.vertex ?? spec.vertexWGSL, fragment: spec.fragment }
      this.compiled++
      if (this.programs.has(id)) this.releaseProgram(this.programs.get(id))
      this.programs.set(id, program)
      return program
    },
    releaseProgram(program) {
      assert.ok(!this.released.has(program), 'a program is released once')
      this.released.add(program)
    },
    executePasses: Backend.prototype.executePasses,
    executePass(pass) { this.passes.push([pass.id, this.programs.get(pass.program)]) },
    copyTexture() {}, clearTexture() {}, generateSceneSpecularMipmaps() {}, beginFrame() {}, endFrame() {}, abortFrame() {}
  })
  const draw = async (backend, renderer, tree) => {
    backend.passes.length = 0
    await renderer.render(tree, { elapsed: 0 }, 'scene_color')
    return [...backend.passes]
  }
  const next = {
    'the same renderer after disposal': (backend, renderer) => { renderer.dispose(); return renderer },
    'the same renderer without disposal': (backend, renderer) => renderer,
    'another renderer': (backend, renderer) => { renderer.dispose(); return new SceneRenderer(backend, null) }
  }
  for (const lang of ['glsl', 'wgsl']) {
    const fresh = byName(lang)
    const alone = new SceneRenderer(fresh, null)
    await alone.initialize(32, 32)
    const wanted = await draw(fresh, alone, scene(1, true))
    assert.ok(wanted.length > 3 && wanted.every(([, program]) => program))

    for (const late of ['scene_lighting', 'scene_mesh_instanced_gbuf']) for (const [who, begin] of Object.entries(next)) for (let turns = 0; turns < 16; turns++) {
      const name = `${lang}: ${late} ends ${turns} turns into the first frame of ${who}`
      const backend = byName(lang)
      const first = new SceneRenderer(backend, null)
      await first.initialize(32, 32)
      await draw(backend, first, scene(1, false))
      const compileProgram = backend.compileProgram
      let end = null
      const started = new Promise(resolve => {
        backend.compileProgram = async function (id, spec) {
          if (id.split('@')[0] === late && !end) {
            await new Promise(go => { end = go; resolve() })
          }
          return compileProgram.call(this, id, spec)
        }
      })
      const dropped = first.render(scene(2, true), { elapsed: 0 }, 'scene_color')
      await started

      const second = begin(backend, first)
      await second.initialize(32, 32)
      const frame = draw(backend, second, scene(1, true))
      for (let i = 0; i < turns; i++) await null
      end()
      assert.deepStrictEqual(await frame, wanted, name)
      await dropped
      assert.deepStrictEqual(await draw(backend, second, scene(1, true)), wanted, `${name}, the frame after it`)
      second.dispose()
      assert.deepStrictEqual([backend.programs.size, backend.textures.size, backend.released.size], [0, 0, backend.compiled], name)
    }
  }
}

// Alternating draws of ordered multi-scene trees sharing one scene_color target:
// verify active draw surface bindings, bounded resources over repeated frames,
// recompile/dispose cleanup, single-scene compatibility, and current single-slot
// renderer limitations on asymmetric scene features.
{
  const makeAlternatingBackend = (lang) => ({
    type: lang === 'wgsl' ? 'webgpu' : 'webgl2',
    device: lang === 'wgsl' ? {} : undefined,
    textures: new Map(),
    textureSpecs: new Map(),
    cubeTextureSpecs: new Map(),
    programs: new Map(),
    passes: [],
    passSnapshots: [],
    copies: [],
    mipgenCalls: [],
    compiled: 0,
    released: new Set(),
    createdTextures: 0,
    destroyedTextures: 0,
    meshUploads: 0,
    dataUploads: 0,
    frames: 0,
    framesEnded: 0,
    createTexture(id, spec) {
      this.createdTextures++
      this.textures.set(id, { handle: id, width: spec?.width ?? 64, height: spec?.height ?? 64, format: spec?.format ?? 'rgba16f' })
      this.textureSpecs.set(id, spec)
    },
    createCubeTexture(id, spec) {
      this.createdTextures++
      this.textures.set(id, { handle: id, cube: true, size: spec?.size ?? 128, format: spec?.format ?? 'rgba16f' })
      this.cubeTextureSpecs.set(id, spec)
    },
    destroyTexture(id) {
      if (this.textures.delete(id)) this.destroyedTextures++
    },
    clearTexture() {},
    copyTexture(src, dst) { this.copies.push([src, dst]) },
    generateSceneSpecularMipmaps(id, first, count) { this.mipgenCalls.push([id, first, count]) },
    uploadMeshData(id) {
      this.meshUploads++
      for (const part of ['positions', 'normals', 'uvs']) this.createTexture(`global_${id}_${part}`, { width: 8, height: 8, format: 'rgba32f' })
      return { success: true }
    },
    uploadDataTexture(id, width, height) {
      this.dataUploads++
      if (!this.textures.has(id)) this.createTexture(id, { width, height, format: 'rgba32f' })
    },
    async compileProgram(id, spec) {
      const program = { id, vertex: spec.vertex ?? spec.vertexWGSL, fragment: spec.fragment }
      this.compiled++
      if (this.programs.has(id)) this.releaseProgram(this.programs.get(id))
      this.programs.set(id, program)
      return program
    },
    releaseProgram(program) {
      assert.ok(!this.released.has(program), 'each compiled program is released at most once')
      this.released.add(program)
    },
    executePasses: Backend.prototype.executePasses,
    executePass(pass, state) {
      this.passes.push(pass)
      this.passSnapshots.push({
        id: pass.id,
        program: pass.program,
        inputs: { ...(pass.inputs || {}) },
        outputs: { ...(pass.outputs || {}) },
        cameraPos: pass.uniforms?.u_cameraPos ? [...pass.uniforms.u_cameraPos] : null,
        fogMode: pass.uniforms?.u_fogMode,
        light0Intensity: pass.uniforms?.['u_lights[0].intensity'],
        lightUniforms: Object.fromEntries(
          Object.entries(pass.uniforms || {}).filter(([k]) => k.startsWith('u_lights['))
        ),
        envIntensity: pass.uniforms?.u_envIntensity,
        surfaceHandles: Object.fromEntries(Object.entries(state?.surfaces || {}).map(([k, v]) => [k, v?.handle]))
      })
    },
    beginFrame() { this.frames++ },
    endFrame() { this.framesEnded++ },
    abortFrame() {}
  })

  // 1. Bounded alternating draws for differing layouts (opaque + instanced producer
  // vs forward-transparent surface consumer with fog) sharing one scene_color target.
  const orderedSrc = [
    'search synth',
    'scene(camera(fov: 50, pos: [0, 1, 5], target: [0, 0, 0]), fog(mode: "linear", near: 2, far: 12), mesh("plane", id: "screen").material(surface(o2).blend(mode: "alpha", opacity: 0.5))).write(o0)',
    'read(o1).write(o2)',
    'scene(camera(fov: 65, pos: [1, 2, 4], target: [0, 0, 0]), light(type: "directional", dir: [0, -1, -1], intensity: 2), mesh("box", id: "crate").material(solid(color: [1, 0.2, 0.1])), iterate(i: 3, mesh("sphere", id: "beads", pos: [i.index * 2, 0, 0]))).write(o1)',
    'render(o0)'
  ].join('\n')
  const compiledOrdered = compile(orderedSrc)
  assert.throws(() => compileScene(compiledOrdered), /Only one scene/, 'public single-scene guard stays intact')
  const dep = analyzeSceneDependencies(compiledOrdered.plans)
  assert.deepStrictEqual(dep.diagnostics, [])
  assert.deepStrictEqual(dep.order, [2, 1, 0])
  assert.throws(() => compileGraph(orderedSrc), error =>
    error.code === 'ERR_COMPILATION_FAILED' && error.diagnostics.some(d => d.code === 'S001' && d.location.line === 4))
  const sceneEntries = compileScenes(compiledOrdered, { plans: compiledOrdered.plans, order: dep.order })
  assert.deepStrictEqual(sceneEntries.map(e => e.planIndex), [2, 0])

  for (const lang of ['glsl', 'wgsl']) {
    const backend = makeAlternatingBackend(lang)
    // Caller-owned pipeline target and rotating surface read handles.
    backend.textures.set('scene_color', { handle: 'scene_color', width: 64, height: 64, format: 'rgba16f' })
    backend.textures.set('o1_read_a', { handle: 'o1_read_a', width: 64, height: 64, format: 'rgba16f' })
    backend.textures.set('o2_read_a', { handle: 'o2_read_a', width: 64, height: 64, format: 'rgba16f' })
    backend.textures.set('o2_read_b', { handle: 'o2_read_b', width: 64, height: 64, format: 'rgba16f' })
    const pipeline = {
      surfaces: new Map([
        ['o1', { read: 'o1_read_a' }],
        ['o2', { read: 'o2_read_a' }]
      ]),
      graph: { gamut: null }
    }
    const renderer = new SceneRenderer(backend, pipeline)
    await renderer.initialize(64, 64)

    const treeA = SceneTree.fromIR(sceneEntries[0].ir)
    const treeB = SceneTree.fromIR(sceneEntries[1].ir)
    const clock = { elapsed: 0 }

    let warmSnapshot = null
    for (let frame = 0; frame < 6; frame++) {
      clock.elapsed = frame * 0.1
      // Draw A (producer, planIndex 2) into shared scene_color.
      backend.passes.length = 0
      backend.passSnapshots.length = 0
      await renderer.render(treeA, clock, 'scene_color')
      const presentA = backend.passSnapshots.at(-1)
      assert.strictEqual(presentA.id, 'scene_tonemap_present', `${lang} frame ${frame} A presents`)
      assert.strictEqual(presentA.outputs.color, 'scene_color', `${lang} frame ${frame} A writes shared scene_color`)
      const lightA = backend.passSnapshots.find(p => p.id === 'scene_lighting')
      assert.deepStrictEqual(lightA.cameraPos, [1, 2, 4], `${lang} frame ${frame} A uses producer camera`)
      assert.strictEqual(lightA.fogMode, 0, `${lang} frame ${frame} A has no fog`)
      assert.strictEqual(lightA.light0Intensity, 2, `${lang} frame ${frame} A keeps producer light`)
      assert.ok(backend.passSnapshots.some(p => p.program?.startsWith('scene_mesh_instanced_gbuf@')), `${lang} frame ${frame} A draws instanced meshes`)
      assert.ok(!backend.passSnapshots.some(p => p.id === 'scene_forward'), `${lang} frame ${frame} A has no forward transparent pass`)

      // Simulate intermediate filter publishing a fresh o2 read surface before Draw B.
      const o2Handle = frame % 2 === 0 ? 'o2_read_a' : 'o2_read_b'
      pipeline.surfaces.set('o2', { read: o2Handle })
      backend.passes.length = 0
      backend.passSnapshots.length = 0
      await renderer.render(treeB, clock, 'scene_color')
      const presentB = backend.passSnapshots.at(-1)
      assert.strictEqual(presentB.id, 'scene_tonemap_present', `${lang} frame ${frame} B presents`)
      assert.strictEqual(presentB.outputs.color, 'scene_color', `${lang} frame ${frame} B reuses shared scene_color`)
      const lightB = backend.passSnapshots.find(p => p.id === 'scene_lighting')
      assert.deepStrictEqual(lightB.cameraPos, [0, 1, 5], `${lang} frame ${frame} B uses consumer camera`)
      assert.strictEqual(lightB.fogMode, 1, `${lang} frame ${frame} B applies consumer linear fog`)
      assert.strictEqual(lightB.light0Intensity, 0, `${lang} frame ${frame} B does not inherit producer light`)
      const forwardB = backend.passSnapshots.find(p => p.id === 'scene_forward')
      assert.ok(forwardB, `${lang} frame ${frame} B submits forward transparent pass`)
      assert.strictEqual(forwardB.inputs.u_albedoTexture, 'global_o2', `${lang} frame ${frame} B binds o2 surface`)
      assert.strictEqual(forwardB.surfaceHandles.o2, o2Handle, `${lang} frame ${frame} B resolves current frame o2 read handle`)

      if (frame === 0) {
        warmSnapshot = {
          compiled: backend.compiled,
          createdTextures: backend.createdTextures,
          destroyedTextures: backend.destroyedTextures,
          meshUploads: backend.meshUploads,
          textureCount: backend.textures.size,
          programCount: backend.programs.size
        }
      } else {
        assert.strictEqual(backend.compiled, warmSnapshot.compiled, `${lang} steady-state frame ${frame} compiles zero extra programs`)
        assert.strictEqual(backend.createdTextures, warmSnapshot.createdTextures, `${lang} steady-state frame ${frame} creates zero extra textures`)
        assert.strictEqual(backend.destroyedTextures, warmSnapshot.destroyedTextures, `${lang} steady-state frame ${frame} destroys zero textures`)
        assert.strictEqual(backend.meshUploads, warmSnapshot.meshUploads, `${lang} steady-state frame ${frame} re-uploads zero meshes`)
        assert.strictEqual(backend.textures.size, warmSnapshot.textureCount, `${lang} steady-state frame ${frame} texture count stays bounded`)
        assert.strictEqual(backend.programs.size, warmSnapshot.programCount, `${lang} steady-state frame ${frame} program count stays bounded`)
      }
    }
    assert.strictEqual(backend.frames, 12, `${lang} brackets every alternating draw`)
    assert.strictEqual(backend.framesEnded, 12)
    assert.ok(backend.textures.has('scene_color'), `${lang} shared scene_color target survives alternating draws`)

    // Removing an unpublished surface drops it from frameState.surfaces on the next draw.
    pipeline.surfaces.delete('o1')
    backend.passSnapshots.length = 0
    await renderer.render(treeB, clock, 'scene_color')
    assert.strictEqual(backend.passSnapshots.at(-1).surfaceHandles.o1, undefined, `${lang} removed pipeline surface is cleared`)

    // Recompile cleanup via releaseGeometry() destroys geometry textures while preserving
    // shared scene_color and re-stabilizes without leaking on subsequent alternating draws.
    const destroyedBeforeRelease = backend.destroyedTextures
    renderer.releaseGeometry()
    assert.ok(backend.destroyedTextures > destroyedBeforeRelease, `${lang} releaseGeometry frees uploaded geometry textures`)
    assert.ok(backend.textures.has('scene_color'), `${lang} releaseGeometry preserves caller-owned scene_color`)
    await renderer.render(treeA, clock, 'scene_color')
    await renderer.render(treeB, clock, 'scene_color')
    const afterRewarm = { textures: backend.textures.size, compiled: backend.compiled, created: backend.createdTextures }
    await renderer.render(treeA, clock, 'scene_color')
    await renderer.render(treeB, clock, 'scene_color')
    assert.strictEqual(backend.textures.size, afterRewarm.textures, `${lang} post-recompile alternating draws stay bounded`)
    assert.strictEqual(backend.compiled, afterRewarm.compiled)
    assert.strictEqual(backend.createdTextures, afterRewarm.created)

    // Disposal frees all renderer-owned programs and textures while preserving caller pipeline textures.
    renderer.dispose()
    assert.strictEqual(backend.programs.size, 0, `${lang} dispose releases all renderer programs`)
    assert.strictEqual(backend.released.size, backend.compiled, `${lang} every compiled program released exactly once`)
    assert.deepStrictEqual(
      [...backend.textures.keys()].sort(),
      ['o1_read_a', 'o2_read_a', 'o2_read_b', 'scene_color'],
      `${lang} dispose leaves only caller-owned pipeline textures`
    )
  }

  // 2. Same-size environment surfaces across alternating scenes reuse scene_environment_filtered
  // without texture churn while copying each active scene's own read handle.
  {
    const envSrc = [
      'search synth',
      'scene(environment(o1, intensity: 0.8), mesh("box")).write(o3)',
      'scene(environment(o2, intensity: 0.4), mesh("sphere")).write(o0)',
      'render(o0)'
    ].join('\n')
    const envEntries = compileScenes(compile(envSrc))
    const envA = SceneTree.fromIR(envEntries[0].ir)
    const envB = SceneTree.fromIR(envEntries[1].ir)
    const backend = makeAlternatingBackend('glsl')
    backend.textures.set('scene_color', { handle: 'scene_color', width: 64, height: 64, format: 'rgba16f' })
    backend.textures.set('env_o1', { handle: 'env_o1', width: 32, height: 32, format: 'rgba8' })
    backend.textures.set('env_o2', { handle: 'env_o2', width: 32, height: 32, format: 'rgba8' })
    const pipeline = {
      surfaces: new Map([['o1', { read: 'env_o1' }], ['o2', { read: 'env_o2' }]]),
      graph: { gamut: null }
    }
    const renderer = new SceneRenderer(backend, pipeline)
    await renderer.initialize(64, 64)
    for (let f = 0; f < 4; f++) {
      backend.copies.length = 0
      backend.passSnapshots.length = 0
      await renderer.render(envA, { elapsed: f }, 'scene_color')
      assert.deepStrictEqual(backend.copies, [['env_o1', 'scene_environment_filtered']])
      assert.strictEqual(backend.passSnapshots.find(p => p.id === 'scene_lighting').envIntensity, 0.8)

      backend.copies.length = 0
      backend.passSnapshots.length = 0
      await renderer.render(envB, { elapsed: f }, 'scene_color')
      assert.deepStrictEqual(backend.copies, [['env_o2', 'scene_environment_filtered']])
      assert.strictEqual(backend.passSnapshots.find(p => p.id === 'scene_lighting').envIntensity, 0.4)
    }
    const createdAfterEnv = backend.createdTextures
    const destroyedAfterEnv = backend.destroyedTextures
    await renderer.render(envA, { elapsed: 5 }, 'scene_color')
    await renderer.render(envB, { elapsed: 5 }, 'scene_color')
    assert.strictEqual(backend.createdTextures, createdAfterEnv, 'same-size alternating environments reuse scene_environment_filtered')
    assert.strictEqual(backend.destroyedTextures, destroyedAfterEnv)
    renderer.dispose()
    assert.strictEqual(backend.programs.size, 0)
  }

  // 3. Documented current single-slot renderer limitations on asymmetric scene pairs
  // (requiring production caching/isolation before lifting public multi-scene admission):
  //   (b) asymmetric shadows tear down/rebuild shadow renderer & G-buffer depth shares each draw;
  //   (c) asymmetric gi() tears down/rebuilds GI targets/programs each draw;
  //   (d) asymmetric environment() destroys/recreates scene_environment_filtered each draw.

  // 3a. Unshadowed direct lighting compiles into a bounded LRU cache across
  // alternating light counts (glsl & wgsl): correct program choice & light slots,
  // zero steady-state compile churn on repeat frames, bounded retained programs,
  // stale/failed/discarded prepare() isolation, reset/dispose cleanup, and
  // unchanged single-scene semantics.
  for (const lang of ['glsl', 'wgsl']) {
    const numLightsOf = (backend, programId) => {
      const spec = backend.programs.get(programId)
      assert.ok(spec, `${lang} lighting program ${programId} must be live in backend.programs`)
      const match = /NUM_LIGHTS(?:: u32 =)? (\d+)/.exec(spec.fragment)
      assert.ok(match, `${lang} lighting shader must declare NUM_LIGHTS`)
      return Number(match[1])
    }
    const lightingIds = (backend) => [...backend.programs.keys()].filter(id => id.split('@')[0] === 'scene_lighting')
    const treeForCount = (count) => {
      const lightDecls = Array.from({ length: count }, (_, i) =>
        i === 0
          ? `light(type: "directional", dir: [0, -1, 0], intensity: ${count + 0.5})`
          : `light(type: "point", pos: [${i}, 2, 1], intensity: ${i + 1})`
      )
      const args = [...lightDecls, 'mesh("box")'].join(', ')
      return SceneTree.fromIR(compileScene(compile(`search synth\nscene(${args}).write(o0)\nrender(o0)`)))
    }
    const asymLights = compileScenes(compile([
      'search synth',
      'scene(light(type: "directional", dir: [0, -1, 0], intensity: 1.5), mesh("box")).write(o1)',
      'scene(light(type: "directional", dir: [0, -1, 0], intensity: 2), light(type: "point", pos: [1, 2, 1], intensity: 3.5), mesh("sphere")).write(o2)',
      'scene(mesh("plane")).write(o3)',
      'scene(light(type: "directional", dir: [0, -1, 0], intensity: 4), light(type: "point", pos: [1, 2, 1], intensity: 5), light(type: "point", pos: [-1, 2, 1], intensity: 6), mesh("box")).write(o0)',
      'render(o0)'
    ].join('\n')))
    const l1 = SceneTree.fromIR(asymLights[0].ir)
    const l2 = SceneTree.fromIR(asymLights[1].ir)
    const l0 = SceneTree.fromIR(asymLights[2].ir)
    const l3 = SceneTree.fromIR(asymLights[3].ir)

    const backend = makeAlternatingBackend(lang)
    backend.textures.set('scene_color', { handle: 'scene_color', width: 32, height: 32, format: 'rgba16f' })
    const renderer = new SceneRenderer(backend, null)
    await renderer.initialize(32, 32)

    const drawAndInspect = async (tree, elapsed) => {
      backend.passSnapshots.length = 0
      const before = backend.compiled
      await renderer.render(tree, { elapsed }, 'scene_color')
      const lit = backend.passSnapshots.find(p => p.id === 'scene_lighting')
      assert.ok(lit, `${lang} draw must execute scene_lighting`)
      return {
        compiledDelta: backend.compiled - before,
        program: lit.program,
        numLights: numLightsOf(backend, lit.program),
        lightUniforms: lit.lightUniforms
      }
    }

    // Warm distinct effective counts: 1 (for 1 & 0 lights), 2, and 3.
    const r1 = await drawAndInspect(l1, 0)
    assert.strictEqual(r1.numLights, 1)
    assert.strictEqual(r1.lightUniforms['u_lights[0].intensity'], 1.5)
    assert.strictEqual('u_lights[1].intensity' in r1.lightUniforms, false)

    const r2 = await drawAndInspect(l2, 0)
    assert.strictEqual(r2.numLights, 2)
    assert.notStrictEqual(r2.program, r1.program)
    assert.strictEqual(r2.lightUniforms['u_lights[0].intensity'], 2)
    assert.strictEqual(r2.lightUniforms['u_lights[1].intensity'], 3.5)
    assert.strictEqual('u_lights[2].intensity' in r2.lightUniforms, false)

    // 0-light scene reuses the NUM_LIGHTS=1 shader with inert slot 0 and deletes stale slot 1.
    const r0 = await drawAndInspect(l0, 0)
    assert.strictEqual(r0.compiledDelta, 0, `${lang} 0-light scene reuses cached NUM_LIGHTS=1 shader`)
    assert.strictEqual(r0.program, r1.program)
    assert.strictEqual(r0.numLights, 1)
    assert.strictEqual(r0.lightUniforms['u_lights[0].intensity'], 0)
    assert.strictEqual('u_lights[1].intensity' in r0.lightUniforms, false)

    const r3 = await drawAndInspect(l3, 0)
    assert.strictEqual(r3.numLights, 3)
    assert.strictEqual(r3.lightUniforms['u_lights[0].intensity'], 4)
    assert.strictEqual(r3.lightUniforms['u_lights[1].intensity'], 5)
    assert.strictEqual(r3.lightUniforms['u_lights[2].intensity'], 6)

    // Repeat frames alternating 1 -> 2 -> 0 -> 3 -> 1 -> 2 have zero steady-state compile churn.
    const compiledAfterWarm = backend.compiled
    assert.strictEqual(lightingIds(backend).length, 3, `${lang} retains one lighting shader per active count`)
    for (let frame = 1; frame <= 3; frame++) {
      const a = await drawAndInspect(l1, frame)
      const b = await drawAndInspect(l2, frame)
      const z = await drawAndInspect(l0, frame)
      const c = await drawAndInspect(l3, frame)
      assert.strictEqual(a.program, r1.program)
      assert.strictEqual(a.lightUniforms['u_lights[0].intensity'], 1.5)
      assert.strictEqual('u_lights[1].intensity' in a.lightUniforms, false)
      assert.strictEqual(b.program, r2.program)
      assert.strictEqual(b.lightUniforms['u_lights[1].intensity'], 3.5)
      assert.strictEqual('u_lights[2].intensity' in b.lightUniforms, false)
      assert.strictEqual(z.program, r1.program)
      assert.strictEqual(z.lightUniforms['u_lights[0].intensity'], 0)
      assert.strictEqual('u_lights[1].intensity' in z.lightUniforms, false)
      assert.strictEqual(c.program, r3.program)
      assert.strictEqual(c.lightUniforms['u_lights[2].intensity'], 6)
    }
    assert.strictEqual(backend.compiled, compiledAfterWarm, `${lang} repeat alternating frames have zero compile churn`)

    // Bounded retained resources (LRU bound = 8): fill counts 1..8, promote 1, then draw 9.
    for (let n = 4; n <= 8; n++) {
      const res = await drawAndInspect(treeForCount(n), 4)
      assert.strictEqual(res.numLights, n)
    }
    assert.strictEqual(lightingIds(backend).length, 8, `${lang} caches up to 8 distinct direct-lighting counts`)
    // Touch count 1 to promote it above count 2 (oldest remaining).
    const hit1 = await drawAndInspect(l1, 5)
    assert.strictEqual(hit1.compiledDelta, 0)
    assert.strictEqual(hit1.program, r1.program)
    const count2Program = r2.program
    assert.ok(backend.programs.has(count2Program))

    const r9 = await drawAndInspect(treeForCount(9), 6)
    assert.strictEqual(r9.compiledDelta, 1)
    assert.strictEqual(r9.numLights, 9)
    assert.strictEqual(lightingIds(backend).length, 8, `${lang} retained direct-lighting shaders stay bounded at 8`)
    assert.strictEqual(backend.programs.has(count2Program), false, `${lang} LRU eviction releases oldest count (2)`)
    assert.strictEqual(backend.programs.has(r1.program), true, `${lang} recently used count (1) survives eviction`)
    assert.strictEqual((await drawAndInspect(l1, 7)).compiledDelta, 0, `${lang} promoted count (1) still hits`)

    // Stale, failed, and discarded prepare() never mutate or evict live cached programs.
    const liveIdsBeforePrepare = new Set(lightingIds(backend))
    const liveActiveProgram = renderer._lightingProgram
    const liveLastCount = renderer._lastLightCount

    // Failed prepare(10) rolls back cleanly with zero eviction.
    const tree10 = treeForCount(10)
    const origCompile = backend.compileProgram.bind(backend)
    backend.compileProgram = async (id, spec) => {
      if (id.split('@')[0] === 'scene_lighting') throw new Error('direct lighting compile boom')
      return origCompile(id, spec)
    }
    await assert.rejects(() => renderer.prepare(tree10, [], false), /direct lighting compile boom/)
    backend.compileProgram = origCompile
    assert.deepStrictEqual(new Set(lightingIds(backend)), liveIdsBeforePrepare, `${lang} failed prepare preserves live cache`)
    assert.strictEqual(renderer._lightingProgram, liveActiveProgram)
    assert.strictEqual(renderer._lastLightCount, liveLastCount)

    // Discarded prepare(10) releases staged shader without evicting live programs.
    const discarded = await renderer.prepare(tree10, [], false)
    assert.strictEqual(discarded.current(), true)
    discarded.discard()
    assert.deepStrictEqual(new Set(lightingIds(backend)), liveIdsBeforePrepare, `${lang} discarded prepare releases staged shader and preserves live cache`)
    assert.strictEqual(renderer._lightingProgram, liveActiveProgram)
    assert.strictEqual(renderer._lastLightCount, liveLastCount)

    // Stale prepare(10) superseded by live render(11) reports current() === false and discards cleanly.
    const stale = await renderer.prepare(tree10, [], false)
    const r11 = await drawAndInspect(treeForCount(11), 8)
    assert.strictEqual(r11.numLights, 11)
    assert.strictEqual(stale.current(), false, `${lang} live compile marks earlier staged prepare stale`)
    stale.discard()
    assert.strictEqual(backend.programs.has(r11.program), true, `${lang} discarding stale prepare leaves live count 11 intact`)
    assert.strictEqual(lightingIds(backend).length, 8, `${lang} retained shaders remain bounded at 8 after stale discard`)

    // releaseGeometry() keeps compiled direct-lighting shaders; re-initialize() and dispose() release all.
    renderer.releaseGeometry()
    assert.strictEqual((await drawAndInspect(l1, 9)).compiledDelta, 0, `${lang} releaseGeometry retains cached direct-lighting shaders`)

    await renderer.initialize(32, 32)
    assert.strictEqual(lightingIds(backend).length, 0, `${lang} re-initialize releases all cached direct-lighting shaders`)
    assert.strictEqual(renderer._lightingProgram, null)
    assert.strictEqual(renderer._lastLightCount, undefined)
    const fresh1 = await drawAndInspect(l1, 10)
    assert.strictEqual(fresh1.compiledDelta, 1, `${lang} post-reset draw compiles a fresh direct-lighting shader`)
    assert.notStrictEqual(fresh1.program, r1.program)

    renderer.dispose()
    assert.strictEqual(renderer._lightingProgram, null)
    assert.strictEqual(renderer._lastLightCount, undefined)
    assert.strictEqual(backend.programs.size, 0)
    assert.strictEqual(backend.released.size, backend.compiled, `${lang} dispose releases every compiled program once`)
  }

  {
    const asymShadowGi = compileScenes(compile([
      'search synth',
      'scene(gi(mode: "screen"), light(type: "directional", dir: [0, -1, -1], shadow: true), mesh("box")).write(o1)',
      'scene(mesh("sphere")).write(o0)',
      'render(o0)'
    ].join('\n')))
    const sgA = SceneTree.fromIR(asymShadowGi[0].ir)
    const sgB = SceneTree.fromIR(asymShadowGi[1].ir)
    const backend = makeAlternatingBackend('glsl')
    backend.textures.set('scene_color', { handle: 'scene_color', width: 32, height: 32, format: 'rgba16f' })
    const renderer = new SceneRenderer(backend, null)
    await renderer.initialize(32, 32)
    await renderer.render(sgA, { elapsed: 0 }, 'scene_color')
    await renderer.render(sgB, { elapsed: 0 }, 'scene_color')
    const afterFirst = { compiled: backend.compiled, created: backend.createdTextures, destroyed: backend.destroyedTextures }
    await renderer.render(sgA, { elapsed: 1 }, 'scene_color')
    await renderer.render(sgB, { elapsed: 1 }, 'scene_color')
    assert.ok(backend.compiled > afterFirst.compiled, 'asymmetric shadow+gi pair recompiles torn-down shadow/gi programs per draw')
    assert.ok(backend.createdTextures > afterFirst.created && backend.destroyedTextures > afterFirst.destroyed,
      'asymmetric shadow+gi pair churns shadow/gi/depth textures per draw')
    renderer.dispose()
    assert.strictEqual(backend.programs.size, 0)
  }

  // 3b. Shared reflection probe isolates alternating same-size scene trees: full
  // 6-face refresh on every A -> B and B -> A switch over the single bounded
  // cubemap target, unchanged single-tree amortization, cleanup/reset, cross-tree
  // cubemap export safety, and no strong SceneTree retention.
  for (const lang of ['glsl', 'wgsl']) {
    const dualProbe = compileScenes(compile([
      'search synth',
      'scene(reflectionProbe: [0, 1, 0], mesh("box")).write(o1)',
      'scene(reflectionProbe: [5, 2, -3], mesh("sphere")).write(o0)',
      'render(o0)'
    ].join('\n')))
    const pA = SceneTree.fromIR(dualProbe[0].ir)
    const pB = SceneTree.fromIR(dualProbe[1].ir)
    const backend = makeAlternatingBackend(lang)
    backend.textures.set('scene_color', { handle: 'scene_color', width: 32, height: 32, format: 'rgba16f' })
    const renderer = new SceneRenderer(backend, null)
    await renderer.initialize(32, 32)

    const captureFaces = async (tree, elapsed) => {
      backend.mipgenCalls.length = 0
      backend.passSnapshots.length = 0
      await renderer.render(tree, { elapsed }, 'scene_color')
      const faces = backend.passSnapshots
        .filter(p => p.id.startsWith('scene_probe_lighting_face_'))
        .map(p => Number(p.id.slice('scene_probe_lighting_face_'.length)))
      const positions = backend.passSnapshots
        .filter(p => p.id.startsWith('scene_probe_lighting_face_'))
        .map(p => p.cameraPos)
      return { faces, positions, mipgen: [...backend.mipgenCalls] }
    }

    // Alternating A -> B -> A -> B refreshes all 6 faces on every switch while
    // reusing the single bounded reflection probe cubemap with zero extra allocation.
    const firstA = await captureFaces(pA, 0)
    assert.deepStrictEqual(firstA.faces, [0, 1, 2, 3, 4, 5], `${lang} initial scene A primes all 6 faces`)
    assert.strictEqual(firstA.mipgen[0][2], 6)
    assert.ok(firstA.positions.every(pos => pos[0] === 0 && pos[1] === 1 && pos[2] === 0))
    const cubeHandle = backend.textures.get('scene_reflection_probe')
    assert.ok(cubeHandle, `${lang} reflection probe cube allocated once`)

    const firstB = await captureFaces(pB, 0)
    assert.deepStrictEqual(firstB.faces, [0, 1, 2, 3, 4, 5], `${lang} A -> B refreshes all 6 faces with zero stale faces`)
    assert.strictEqual(firstB.mipgen[0][2], 6)
    assert.ok(firstB.positions.every(pos => pos[0] === 5 && pos[1] === 2 && pos[2] === -3))
    assert.strictEqual(backend.textures.get('scene_reflection_probe'), cubeHandle, `${lang} reuses existing bounded cubemap target`)

    const afterWarm = {
      created: backend.createdTextures,
      destroyed: backend.destroyedTextures,
      textureCount: backend.textures.size
    }
    const secondA = await captureFaces(pA, 0.1)
    assert.deepStrictEqual(secondA.faces, [0, 1, 2, 3, 4, 5], `${lang} B -> A refreshes all 6 faces with zero stale faces`)
    assert.strictEqual(secondA.mipgen[0][2], 6)
    const secondB = await captureFaces(pB, 0.1)
    assert.deepStrictEqual(secondB.faces, [0, 1, 2, 3, 4, 5], `${lang} second A -> B refreshes all 6 faces`)
    assert.strictEqual(secondB.mipgen[0][2], 6)
    assert.strictEqual(backend.createdTextures, afterWarm.created, `${lang} alternating probe draws allocate zero extra textures`)
    assert.strictEqual(backend.destroyedTextures, afterWarm.destroyed)
    assert.strictEqual(backend.textures.size, afterWarm.textureCount)

    // Unchanged single-tree amortization: consecutive draws of pB rotate 1 face per frame.
    const amort1 = await captureFaces(pB, 0.2)
    assert.deepStrictEqual(amort1.faces, [0], `${lang} single-tree amortization resumes at face 0`)
    assert.strictEqual(amort1.mipgen[0][2], 1)
    const amort2 = await captureFaces(pB, 0.3)
    assert.deepStrictEqual(amort2.faces, [1], `${lang} single-tree amortization advances to face 1`)
    assert.strictEqual(amort2.mipgen[0][2], 1)

    // No retained dead SceneTree reference on the renderer instance.
    assert.strictEqual(typeof renderer._probeSourceToken, 'symbol', `${lang} probe owner tracked by Symbol token`)
    assert.ok(!Object.values(renderer).includes(pA) && !Object.values(renderer).includes(pB),
      `${lang} renderer retains no strong reference to any SceneTree`)

    // Cross-tree cubemap export invalidates live amortization so resuming pB refreshes all 6 faces.
    renderer.beginCubemapExport()
    await renderer.renderCubemapFace(pA, { elapsed: 0.4 }, 0, 'scene_color')
    renderer.endCubemapExport()
    const resumedB = await captureFaces(pB, 0.4)
    assert.deepStrictEqual(resumedB.faces, [0, 1, 2, 3, 4, 5], `${lang} resuming pB after exporting pA refreshes all 6 faces`)

    // Cleanup/reset: releaseGeometry forces full 6-face refresh on same tree; dispose clears token & resources.
    renderer.releaseGeometry()
    assert.strictEqual(renderer._probeSourceToken, null, `${lang} releaseGeometry clears probe source token`)
    const afterRelease = await captureFaces(pB, 0.5)
    assert.deepStrictEqual(afterRelease.faces, [0, 1, 2, 3, 4, 5], `${lang} post-releaseGeometry draw refreshes all 6 faces`)
    assert.strictEqual(backend.textures.get('scene_reflection_probe'), cubeHandle, `${lang} releaseGeometry keeps bounded cubemap target`)

    renderer.dispose()
    assert.strictEqual(renderer._probeSourceToken, null, `${lang} dispose clears probe source token`)
    assert.strictEqual(backend.programs.size, 0)
    assert.deepStrictEqual([...backend.textures.keys()], ['scene_color'])
  }

  {
    const asymEnv = compileScenes(compile([
      'search synth',
      'scene(environment(o1, intensity: 0.7), mesh("box")).write(o2)',
      'scene(mesh("sphere")).write(o0)',
      'render(o0)'
    ].join('\n')))
    const eA = SceneTree.fromIR(asymEnv[0].ir)
    const eB = SceneTree.fromIR(asymEnv[1].ir)
    const backend = makeAlternatingBackend('glsl')
    backend.textures.set('scene_color', { handle: 'scene_color', width: 32, height: 32, format: 'rgba16f' })
    backend.textures.set('env_o1', { handle: 'env_o1', width: 32, height: 32, format: 'rgba8' })
    const pipeline = { surfaces: new Map([['o1', { read: 'env_o1' }]]), graph: { gamut: null } }
    const renderer = new SceneRenderer(backend, pipeline)
    await renderer.initialize(32, 32)
    await renderer.render(eA, { elapsed: 0 }, 'scene_color')
    await renderer.render(eB, { elapsed: 0 }, 'scene_color')
    const afterFirst = { created: backend.createdTextures, destroyed: backend.destroyedTextures }
    assert.ok(backend.textures.has('scene_environment_filtered'), 'asymmetric ordered draw keeps bounded scene_environment_filtered across no-env draw')
    for (let frame = 1; frame < 4; frame++) {
      backend.copies.length = 0
      backend.passSnapshots.length = 0
      await renderer.render(eA, { elapsed: frame }, 'scene_color')
      assert.deepStrictEqual(backend.copies, [['env_o1', 'scene_environment_filtered']])
      const lightA = backend.passSnapshots.find(p => p.id === 'scene_lighting')
      assert.strictEqual(lightA.inputs.u_envTexture, 'scene_environment_filtered')
      assert.strictEqual(lightA.envIntensity, 0.7)

      backend.copies.length = 0
      backend.passSnapshots.length = 0
      await renderer.render(eB, { elapsed: frame }, 'scene_color')
      assert.deepStrictEqual(backend.copies, [], 'no-environment draw copies no environment texture')
      const lightB = backend.passSnapshots.find(p => p.id === 'scene_lighting')
      assert.strictEqual(lightB.inputs.u_envTexture, 'scene_albedo_fallback', 'no-environment draw never binds retained scene_environment_filtered')
      assert.strictEqual(lightB.envIntensity, 0)
      assert.ok(
        !backend.passSnapshots.some(p => Object.values(p.inputs || {}).includes('scene_environment_filtered')),
        'no pass on a no-environment draw samples scene_environment_filtered'
      )
    }
    assert.strictEqual(backend.createdTextures, afterFirst.created, 'asymmetric ordered draws reuse scene_environment_filtered without recreating it')
    assert.strictEqual(backend.destroyedTextures, afterFirst.destroyed, 'asymmetric ordered draws do not destroy scene_environment_filtered on the non-env draw')
    renderer.dispose()
    assert.strictEqual(backend.textures.has('scene_environment_filtered'), false, 'dispose releases retained scene_environment_filtered')
    assert.strictEqual(backend.programs.size, 0)
  }

  // 4. Single-scene compatibility remains bounded and identical to standalone rendering.
  {
    const soloSrc = 'search synth\nscene(camera(fov: 65, pos: [1, 2, 4], target: [0, 0, 0]), light(type: "directional", dir: [0, -1, -1], intensity: 2), mesh("box", id: "crate").material(solid(color: [1, 0.2, 0.1]))).write(o0)\nrender(o0)'
    const soloTree = SceneTree.fromIR(compileScene(compile(soloSrc)))
    const backend = makeAlternatingBackend('glsl')
    backend.textures.set('scene_color', { handle: 'scene_color', width: 64, height: 64, format: 'rgba16f' })
    const renderer = new SceneRenderer(backend, null)
    await renderer.initialize(64, 64)
    await renderer.render(soloTree, { elapsed: 0 }, 'scene_color')
    const warm = { compiled: backend.compiled, created: backend.createdTextures, destroyed: backend.destroyedTextures, textures: backend.textures.size }
    for (let f = 1; f < 4; f++) {
      await renderer.render(soloTree, { elapsed: f * 0.1 }, 'scene_color')
      assert.strictEqual(backend.compiled, warm.compiled)
      assert.strictEqual(backend.createdTextures, warm.created)
      assert.strictEqual(backend.destroyedTextures, warm.destroyed)
      assert.strictEqual(backend.textures.size, warm.textures)
    }
    renderer.dispose()
    assert.strictEqual(backend.programs.size, 0)
    assert.deepStrictEqual([...backend.textures.keys()], ['scene_color'])
  }

  // 5. Joint program staging for compatible ordered scene trees (prepareSequence):
  // reproduce stale second independent prepare() and missing deform on first draw,
  // then verify one-batch staging, deduplication, conflict refusal, failure/discard,
  // live revision invalidation, previous-frame retention, direct lighting IDs,
  // LRU pinning, merged winding, disposal, and single-entry delegation.
  {
    const makePipelineBackend = (lang, { withWinding = false } = {}) => {
      const base = makeAlternatingBackend(lang)
      base.textures.set('scene_color', { handle: 'scene_color', width: 32, height: 32, format: 'rgba16f' })
      base.built = []
      base.discarded = []
      base.recycled = []
      base.extendedWinding = []
      base.failBuild = null
      base.buildProgram = async function (id, spec) {
        if (typeof this.failBuild === 'function') {
          const maybe = await this.failBuild(id, spec)
          if (maybe === false) throw new Error(`build failed for ${id}`)
        }
        const program = { id, vertex: spec.vertex ?? spec.vertexWGSL, fragment: spec.fragment, targets: spec.targets }
        this.compiled++
        this.built.push(program)
        return program
      }
      base.discardBuild = function (program) {
        assert.ok(!this.released.has(program), 'discarded program must be released once')
        this.released.add(program)
        this.discarded.push(program)
      }
      base.recycleProgram = function (program) {
        assert.ok(!this.released.has(program), 'recycled program must be released once')
        this.released.add(program)
        this.recycled.push(program)
      }
      base.compileProgram = async function (id, spec) {
        const program = await this.buildProgram(id, spec)
        if (this.programs.has(id)) this.releaseProgram(this.programs.get(id))
        this.programs.set(id, program)
        return program
      }
      if (withWinding) {
        base.prepareGeometryTargets = async function (id, program, needed) {
          this.extendedWinding.push({ id, program, cullModes: needed.map(t => t.cullMode).sort() })
          return () => {}
        }
      }
      return base
    }

    // Screen GI reuses the guide and view shader for each light layout.
    for (const lang of ['glsl', 'wgsl']) {
      for (const order of [[1, 2], [2, 1]]) {
        const backend = makePipelineBackend(lang)
        const pipeline = new Pipeline({ passes: [], programs: {}, textures: new Map() }, backend)
        const renderer = new SceneRenderer(backend, pipeline)
        await renderer.initialize(32, 32, true)
        const scene = (count, shadow = false) => {
          const lights = Array.from({ length: count }, (_, i) =>
            `light(type: "directional", dir: [0, -1, 0], shadow: ${shadow && i === 0})`)
          const source = `search synth\nscene(gi(mode: "screen"), ${lights.join(', ')}, mesh("box")).write(o0)\nrender(o0)`
          const tree = SceneTree.fromIR(compileScene(compile(source)))
          tree.updateWorldMatrices()
          return tree
        }
        const draw = async (count, shadow = false) => {
          backend.passSnapshots.length = 0
          await renderer.render(scene(count, shadow), { elapsed: 0 }, 'scene_color')
          const passes = backend.passSnapshots.filter(p => p.id === 'scene_lighting' || p.id === 'scene_gi_source')
          assert.strictEqual(passes.length, 2)
          const id = passes[0].program
          assert.strictEqual(passes[1].program, id)
          const program = backend.programs.get(id)
          assert.ok(program && !backend.released.has(program))
          assert.strictEqual(Number(/NUM_LIGHTS(?:: u32 =)? (\d+)/.exec(program.fragment)[1]), count)
          assert.strictEqual(program.fragment.includes('u_shadowLights'), shadow)
          return program
        }
        const [a, b] = order
        const first = await draw(a)
        const second = await draw(b)
        const steady = () => [backend.compiled, backend.released.size, renderer._programRevision]
        const warmed = steady()
        assert.strictEqual(await draw(a), first)
        assert.strictEqual(await draw(b), second)
        assert.deepStrictEqual(steady(), warmed, `${lang} cached lighting must not invalidate a staged scene`)

        for (let count = 3; count <= 8; count++) await draw(count)
        const active = renderer._gi.lightingProgram
        const pending = await renderer.prepare(scene(9), [], false)
        assert.strictEqual(renderer._gi.lightingProgram, active)
        pending.discard()
        backend.failBuild = id => !id.startsWith('scene_lighting_gi@')
        await assert.rejects(renderer.prepare(scene(9), [], false), /build failed/)
        backend.failBuild = null
        assert.strictEqual(renderer._gi.lightingProgram, active)
        assert.strictEqual(backend.programs.get(second.id), second)
        assert.strictEqual(await draw(a), first)
        await draw(9)
        assert.ok(backend.released.has(second), 'least recently used unshadowed layout retired')
        assert.strictEqual(await draw(a), first)
        // A handle dropped by the backend must not be selected on a cache hit.
        backend.programs.delete(first.id)
        backend.releaseProgram(first)
        const replacement = await draw(a)
        assert.notStrictEqual(replacement, first)

        const proposed = await renderer.prepare(scene(a, true), [], false)
        proposed.discard()
        assert.strictEqual(await draw(a), replacement)
        const shadowed = await draw(a, true)
        assert.ok(backend.released.has(replacement))
        const other = await draw(b, true)
        const withShadows = steady()
        assert.strictEqual(await draw(a, true), shadowed)
        assert.strictEqual(await draw(b, true), other)
        assert.deepStrictEqual(steady(), withShadows)
        await draw(b)
        assert.ok(backend.released.has(shadowed) && backend.released.has(other))
        renderer.dispose()
        assert.strictEqual(backend.programs.size, 0)
        assert.strictEqual(backend.released.size, backend.compiled)
      }
    }

    const pairTrees = (prodExtra = '', consExtra = '', reversed = false) => {
      const producer = `scene(${prodExtra}mesh("box", id: "prod")${prodExtra.includes('deform(') ? '' : ''}).write(o1)`
      const consumer = `scene(${consExtra}mesh("plane", id: "cons").material(surface(o2))).write(o0)`
      const lines = reversed
        ? ['search synth', consumer, 'read(o1).write(o2)', producer, 'render(o0)']
        : ['search synth', producer, 'read(o1).write(o2)', consumer, 'render(o0)']
      const compiled = compile(lines.join('\n'))
      const deps = analyzeSceneDependencies(compiled.plans)
      assert.strictEqual(deps.diagnostics.length, 0)
      const scenes = compileScenes(compiled, { plans: compiled.plans, order: deps.order })
      return scenes.map(s => {
        const tree = SceneTree.fromIR(s.ir)
        tree.updateWorldMatrices()
        return { tree, bindings: [] }
      })
    }

    const deformPair = (prodDeform, consDeform, reversed = false) => {
      const prod = `scene(mesh("box", id: "prod")${prodDeform ? `.deform(mode: ${prodDeform}, strength: 1)` : ''}).write(o1)`
      const cons = `scene(mesh("plane", id: "cons").material(surface(o2))${consDeform ? `.deform(mode: ${consDeform}, strength: 1)` : ''}).write(o0)`
      const lines = reversed
        ? ['search synth', cons, 'read(o1).write(o2)', prod, 'render(o0)']
        : ['search synth', prod, 'read(o1).write(o2)', cons, 'render(o0)']
      const compiled = compile(lines.join('\n'))
      const deps = analyzeSceneDependencies(compiled.plans)
      assert.strictEqual(deps.diagnostics.length, 0)
      const scenes = compileScenes(compiled, { plans: compiled.plans, order: deps.order })
      return scenes.map(s => {
        const tree = SceneTree.fromIR(s.ir)
        tree.updateWorldMatrices()
        return { tree, bindings: [] }
      })
    }

    // 5a. Baseline reproduction: independent prepare() of two ordered trees leaves
    // the second plan stale after the first installs, and dropping it forces the
    // second draw to compile scene_mesh_gbuf_deform_bend on frame 1.
    {
      const backend = makePipelineBackend('glsl')
      const pipeline = new Pipeline({ passes: [], programs: {}, textures: {} }, backend)
      const renderer = new SceneRenderer(backend, pipeline)
      await renderer.initialize(32, 32, true)
      const [first, second] = deformPair('"wave"', '"bend"', false)
      const p1 = await renderer.prepare(first.tree, first.bindings, false)
      const p2 = await renderer.prepare(second.tree, second.bindings, false)
      assert.strictEqual(p1.current(), true)
      assert.strictEqual(p2.current(), true)
      p1.install()
      assert.strictEqual(p2.current(), false, 'installing first independent plan invalidates second plan')
      p2.discard(true)
      const builtBeforeDraw = backend.built.length
      await renderer.render(first.tree, { elapsed: 0 }, 'scene_color')
      assert.strictEqual(backend.built.length, builtBeforeDraw, 'first draw needs no extra links')
      await renderer.render(second.tree, { elapsed: 0 }, 'scene_color')
      const missedIds = backend.built.slice(builtBeforeDraw).map(p => p.id)
      assert.ok(missedIds.includes('scene_mesh_gbuf_deform_bend'),
        'dropping stale independent second plan forces bend compilation on first draw')
      renderer.dispose()
      assert.strictEqual(backend.programs.size, 0)
    }

    // 5b. Joint prepareSequence across glsl & wgsl, both source orders, plain,
    // distinct wave/bend, overlapping wave/wave, and differing light counts.
    for (const lang of ['glsl', 'wgsl']) {
      for (const reversed of [false, true]) {
        // Plain overlapping pair: 5 unique links, 1 revision increment, 0 links on frames 1 & 2.
        {
          const backend = makePipelineBackend(lang)
          const pipeline = new Pipeline({ passes: [], programs: {}, textures: {} }, backend)
          const renderer = new SceneRenderer(backend, pipeline)
          await renderer.initialize(32, 32, true)
          const entries = deformPair('', '', reversed)
          const revBefore = renderer._programRevision
          const staged = await renderer.prepareSequence(entries, false)
          assert.strictEqual(staged.current(), true)
          assert.strictEqual(backend.built.length, 5, `${lang} plain pair builds 5 unique programs`)
          assert.strictEqual(renderer._programRevision, revBefore, `${lang} staging alone does not bump revision`)
          staged.install()
          assert.strictEqual(renderer._programRevision, revBefore + 1, `${lang} atomic install bumps revision once`)
          const afterInstall = backend.built.length
          for (let frame = 0; frame < 2; frame++) {
            await renderer.render(entries[0].tree, { elapsed: frame }, 'scene_color')
            await renderer.render(entries[1].tree, { elapsed: frame }, 'scene_color')
          }
          assert.strictEqual(backend.built.length, afterInstall, `${lang} plain rev=${reversed} zero extra links on frames 1 & 2`)
          renderer.dispose()
          assert.strictEqual(backend.programs.size, 0)
        }

        // Distinct wave + bend pair: 7 unique links, 1 revision increment, 0 links on frames 1 & 2.
        {
          const backend = makePipelineBackend(lang)
          const pipeline = new Pipeline({ passes: [], programs: {}, textures: {} }, backend)
          const renderer = new SceneRenderer(backend, pipeline)
          await renderer.initialize(32, 32, true)
          const entries = deformPair('"wave"', '"bend"', reversed)
          const revBefore = renderer._programRevision
          const staged = await renderer.prepareSequence(entries, false)
          assert.strictEqual(staged.current(), true)
          assert.strictEqual(backend.built.length, 7, `${lang} wave+bend rev=${reversed} builds 7 unique programs`)
          const ids = backend.built.map(p => p.id.split('@')[0]).sort()
          assert.deepStrictEqual(ids, [
            'scene_lighting',
            'scene_mesh_gbuf',
            'scene_mesh_gbuf_deform_bend',
            'scene_mesh_gbuf_deform_wave',
            'scene_ssao',
            'scene_ssr',
            'scene_tonemap_present'
          ])
          staged.install()
          assert.strictEqual(renderer._programRevision, revBefore + 1)
          const afterInstall = backend.built.length
          for (let frame = 0; frame < 2; frame++) {
            await renderer.render(entries[0].tree, { elapsed: frame }, 'scene_color')
            await renderer.render(entries[1].tree, { elapsed: frame }, 'scene_color')
          }
          assert.strictEqual(backend.built.length, afterInstall, `${lang} wave+bend rev=${reversed} zero extra links on frames 1 & 2`)
          renderer.dispose()
          assert.strictEqual(backend.programs.size, 0)
        }

        // Overlapping wave + wave pair: 6 unique links (deduplicates shared wave deform).
        {
          const backend = makePipelineBackend(lang)
          const pipeline = new Pipeline({ passes: [], programs: {}, textures: {} }, backend)
          const renderer = new SceneRenderer(backend, pipeline)
          await renderer.initialize(32, 32, true)
          const entries = deformPair('"wave"', '"wave"', reversed)
          const staged = await renderer.prepareSequence(entries, false)
          assert.strictEqual(backend.built.length, 6, `${lang} wave+wave rev=${reversed} deduplicates to 6 unique programs`)
          staged.install()
          const afterInstall = backend.built.length
          for (let frame = 0; frame < 2; frame++) {
            await renderer.render(entries[0].tree, { elapsed: frame }, 'scene_color')
            await renderer.render(entries[1].tree, { elapsed: frame }, 'scene_color')
          }
          assert.strictEqual(backend.built.length, afterInstall, `${lang} wave+wave rev=${reversed} zero extra links on frames 1 & 2`)
          renderer.dispose()
          assert.strictEqual(backend.programs.size, 0)
        }

        // Distinct direct-lighting counts (1 light vs 2 lights) share one batch with distinct lighting IDs.
        {
          const backend = makePipelineBackend(lang)
          const pipeline = new Pipeline({ passes: [], programs: {}, textures: {} }, backend)
          const renderer = new SceneRenderer(backend, pipeline)
          await renderer.initialize(32, 32, true)
          const entries = pairTrees(
            'light(type: "directional", dir: [0, -1, 0], intensity: 1.5), ',
            'light(type: "directional", dir: [0, -1, 0], intensity: 2), light(type: "point", pos: [1, 2, 1], intensity: 3), ',
            reversed
          )
          const staged = await renderer.prepareSequence(entries, false)
          const builtLighting = backend.built.filter(p => p.id.split('@')[0] === 'scene_lighting')
          assert.strictEqual(builtLighting.length, 2, `${lang} distinct light counts stage 2 unique lighting shaders`)
          assert.notStrictEqual(builtLighting[0].id, builtLighting[1].id)
          assert.strictEqual(backend.built.length, 6, `${lang} 1+2 light pair builds 6 unique programs`)
          staged.install()
          const afterInstall = backend.built.length
          for (let frame = 0; frame < 2; frame++) {
            await renderer.render(entries[0].tree, { elapsed: frame }, 'scene_color')
            await renderer.render(entries[1].tree, { elapsed: frame }, 'scene_color')
          }
          assert.strictEqual(backend.built.length, afterInstall, `${lang} 1+2 lights rev=${reversed} zero extra links on frames 1 & 2`)
          renderer.dispose()
          assert.strictEqual(backend.programs.size, 0)
        }
      }
    }

    // 5c. Failure discard, idempotent double-discard, live revision invalidation, and previous-frame retention.
    {
      const backend = makePipelineBackend('glsl')
      const pipeline = new Pipeline({ passes: [], programs: {}, textures: {} }, backend)
      const renderer = new SceneRenderer(backend, pipeline)
      await renderer.initialize(32, 32, true)
      const liveTree = SceneTree.fromIR(compileScene(compile('search synth\nscene(mesh("box")).write(o0)\nrender(o0)')))
      liveTree.updateWorldMatrices()
      const liveStaged = await renderer.prepare(liveTree, [], false)
      liveStaged.install()
      await renderer.render(liveTree, { elapsed: 0 }, 'scene_color')
      const livePrograms = new Map(backend.programs)
      const revLive = renderer._programRevision

      // Force bend to fail: fulfilled wave candidate discarded once; live programs & redraw untouched.
      const entries = deformPair('"wave"', '"bend"', false)
      backend.failBuild = (id) => id !== 'scene_mesh_gbuf_deform_bend'
      await assert.rejects(() => renderer.prepareSequence(entries, false), /build failed for scene_mesh_gbuf_deform_bend/)
      backend.failBuild = null
      assert.strictEqual(backend.discarded.filter(p => p.id === 'scene_mesh_gbuf_deform_wave').length, 1,
        'failed batch discards fulfilled wave candidate once')
      assert.strictEqual(renderer._programRevision, revLive)
      for (const [id, prog] of livePrograms) {
        assert.strictEqual(backend.programs.get(id), prog, `live program ${id} retained by identity after failure`)
      }
      assert.strictEqual(backend.programs.size, livePrograms.size)
      const builtBeforeRedraw = backend.built.length
      await renderer.render(liveTree, { elapsed: 1 }, 'scene_color')
      assert.strictEqual(backend.built.length, builtBeforeRedraw, 'live redraw needs zero new links after failed sequence')

      // Live twist edit invalidates waiting wave+bend batch; double discard(true) recycles wave/bend once and keeps twist.
      const waiting = await renderer.prepareSequence(entries, false)
      assert.strictEqual(waiting.current(), true)
      const twistTree = SceneTree.fromIR(compileScene(compile('search synth\nscene(mesh("box").deform(mode: "twist", strength: 1)).write(o0)\nrender(o0)')))
      twistTree.updateWorldMatrices()
      const liveTwist = await renderer.prepare(twistTree, [], false)
      liveTwist.install()
      assert.strictEqual(waiting.current(), false, 'live revision advance invalidates waiting joint batch')
      waiting.discard(true)
      waiting.discard(true)
      waiting.install() // settled batch must be a no-op
      const recycledIds = backend.recycled.map(p => p.id).sort()
      assert.deepStrictEqual(recycledIds, ['scene_mesh_gbuf_deform_bend', 'scene_mesh_gbuf_deform_wave'],
        'double discard recycles only waiting wave/bend once each')
      assert.ok(backend.programs.has('scene_mesh_gbuf_deform_twist'), 'live twist program retained')
      const builtAfterTwist = backend.built.length
      await renderer.render(twistTree, { elapsed: 2 }, 'scene_color')
      await renderer.render(liveTree, { elapsed: 2 }, 'scene_color')
      assert.strictEqual(backend.built.length, builtAfterTwist, 'live frames need zero new links after stale discard')
      renderer.dispose()
      assert.strictEqual(backend.programs.size, 0)
    }

    // 5d. LRU pin-before-register: sequence needing cached oldest count (1) + new count (2) at capacity 8
    // pins count 1 before registering count 2 so neither tree compiles on frame 1.
    {
      const backend = makePipelineBackend('glsl')
      const pipeline = new Pipeline({ passes: [], programs: {}, textures: {} }, backend)
      const renderer = new SceneRenderer(backend, pipeline)
      await renderer.initialize(32, 32, true)
      const countTree = n => {
        const decls = Array.from({ length: n }, (_, i) => `light(type: "point", pos: [${i}, 2, 1])`).join(', ')
        const t = SceneTree.fromIR(compileScene(compile(`search synth\nscene(${decls}, mesh("box")).write(o0)\nrender(o0)`)))
        t.updateWorldMatrices()
        return t
      }
      const tree1 = countTree(1)
      const tree2 = countTree(2)
      await renderer.render(tree1, { elapsed: 0 }, 'scene_color')
      for (let n = 3; n <= 9; n++) await renderer.render(countTree(n), { elapsed: 0 }, 'scene_color')
      // Cache now holds [1, 3, 4, 5, 6, 7, 8, 9] with 1 as LRU.
      const staged = await renderer.prepareSequence([{ tree: tree1, bindings: [] }, { tree: tree2, bindings: [] }], false)
      staged.install()
      const builtAfterInstall = backend.built.length
      await renderer.render(tree1, { elapsed: 1 }, 'scene_color')
      await renderer.render(tree2, { elapsed: 1 }, 'scene_color')
      assert.strictEqual(backend.built.length, builtAfterInstall, 'pinned cached count 1 and new count 2 both draw with 0 extra links')
      assert.strictEqual([...backend.programs.keys()].filter(id => id.split('@')[0] === 'scene_lighting').length, 8)
      renderer.dispose()
      assert.strictEqual(backend.programs.size, 0)
    }

    // 5e. Merged WebGPU winding across ordered trees (back + mirrored front) with no overwrite.
    {
      const backend = makePipelineBackend('wgsl', { withWinding: true })
      const pipeline = new Pipeline({ passes: [], programs: {}, textures: {} }, backend)
      const renderer = new SceneRenderer(backend, pipeline)
      await renderer.initialize(32, 32, true)
      const normalTree = SceneTree.fromIR(compileScene(compile('search synth\nscene(mesh("box", scale: [1, 1, 1])).write(o0)\nrender(o0)')))
      const mirroredTree = SceneTree.fromIR(compileScene(compile('search synth\nscene(mesh("box", scale: [-1, 1, 1])).write(o0)\nrender(o0)')))
      normalTree.updateWorldMatrices()
      mirroredTree.updateWorldMatrices()
      const staged = await renderer.prepareSequence([
        { tree: normalTree, bindings: [] },
        { tree: mirroredTree, bindings: [] }
      ], false)
      const meshBuilt = backend.built.find(p => p.id === 'scene_mesh_gbuf')
      assert.deepStrictEqual(meshBuilt.targets.map(t => t.cullMode).sort(), ['back', 'front'],
        'merged winding builds both back and front cull targets in one batch')
      staged.install()
      assert.deepStrictEqual([...renderer._winding.get(backend.programs.get('scene_mesh_gbuf'))].sort(), ['back', 'front'])
      const builtAfterInstall = backend.built.length
      await renderer.render(normalTree, { elapsed: 0 }, 'scene_color')
      await renderer.render(mirroredTree, { elapsed: 0 }, 'scene_color')
      assert.strictEqual(backend.built.length, builtAfterInstall)
      assert.strictEqual(backend.extendedWinding.length, 0, 'both winding targets already staged, zero runtime extensions')
      renderer.dispose()
      assert.strictEqual(backend.programs.size, 0)
    }

    for (const lang of ['glsl', 'wgsl']) {
      for (const mode of ['screen', 'world', 'full']) {
        const backend = makePipelineBackend(lang)
        const pipeline = new Pipeline({ passes: [], programs: {}, textures: {} }, backend)
        const renderer = new SceneRenderer(backend, pipeline)
        await renderer.initialize(32, 32, true)
        const entry = (count, shadow = false) => {
          const lights = Array.from({ length: count }, (_, i) =>
            `light(type: "directional", dir: [0, -1, 0], shadow: ${shadow && i === 0})`)
          const gi = count ? `gi(mode: "${mode}"), ${lights.join(', ')}, ` : ''
          const tree = SceneTree.fromIR(compileScene(compile(`search synth\nscene(${gi}mesh("box")).write(o0)\nrender(o0)`)))
          tree.updateWorldMatrices()
          tree.loopBoxes = () => null
          return { tree, bindings: [] }
        }
        const shadow = mode === 'full'
        const a = entry(1, shadow)
        const b = entry(1, shadow)
        const c = entry(2, shadow)
        const plain = entry(0)
        c.tree.gi.intensity = 0
        c.bindings.push({ target: c.tree.gi, channel: 'intensity' })
        const stage = () => renderer.prepareSequence([a, plain, b, c], false)
        const discarded = await stage()
        discarded.discard()
        assert.strictEqual(renderer._gi, null)
        assert.strictEqual(renderer._giLighting, null)
        const ready = await stage()
        ready.install()
        const owner = renderer._gi
        const passes = renderer._giLighting
        const installed = backend.built.length
        const revision = renderer._programRevision
        assert.strictEqual(owner.mode, mode)
        const draw = async ({ tree }) => {
          backend.passSnapshots.length = 0
          await renderer.render(tree, { elapsed: 0 }, 'scene_color')
          return backend.passSnapshots.some(pass => pass.id === 'scene_world_trace_pass')
        }
        assert.strictEqual(await draw(a), Boolean(owner.world))
        assert.strictEqual(await draw(a), false)
        await draw(plain)
        assert.strictEqual(renderer._gi, owner)
        assert.strictEqual(await draw(b), Boolean(owner.world), 'equal numbers in a different tree need fresh world hits')
        await draw(c)
        c.tree.gi.intensity = 1
        await draw(c)
        await draw(a)
        assert.strictEqual(renderer._gi, owner)
        assert.strictEqual(renderer._giLighting, passes)
        assert.strictEqual(backend.built.length, installed)
        assert.strictEqual(renderer._programRevision, revision)
        await assert.rejects(() => renderer.prepareSequence([a, entry(1, !shadow)], false), /shadow/)
        const other = entry(1, shadow)
        other.tree.gi.mode = mode === 'screen' ? 'world' : 'screen'
        await assert.rejects(() => renderer.prepareSequence([a, other], false), /gi\(\) modes/)
        assert.strictEqual(renderer._gi, owner)
        assert.strictEqual(renderer._giLighting, passes)
        assert.strictEqual(backend.built.length, installed)
        await draw(entry(0))
        assert.strictEqual(renderer._gi, null)
        assert.strictEqual(renderer._giLighting, null)
        renderer.dispose()
        assert.strictEqual(backend.programs.size, 0)
      }
    }

    // 5f. Conflict refusal, unproven incompatible cases, disposal during staging, and single-entry delegation.
    {
      const backend = makePipelineBackend('glsl')
      const pipeline = new Pipeline({ passes: [], programs: {}, textures: {} }, backend)
      const renderer = new SceneRenderer(backend, pipeline)
      await renderer.initialize(32, 32, true)
      const entries = deformPair('', '', false)

      // Spec conflict on shared program ID refuses before compiling (no last-write-wins).
      const origMeshFrag = renderer.gbufferConfig.getMeshFragmentShader.bind(renderer.gbufferConfig)
      let meshFragCalls = 0
      renderer.gbufferConfig.getMeshFragmentShader = (lang, shadows) => {
        meshFragCalls++
        return `${origMeshFrag(lang, shadows)}\n// variant ${meshFragCalls}`
      }
      const revBefore = renderer._programRevision
      const builtBefore = backend.built.length
      await assert.rejects(() => renderer.prepareSequence(entries, false), /Incompatible scene program spec for 'scene_mesh_gbuf'/)
      renderer.gbufferConfig.getMeshFragmentShader = origMeshFrag
      assert.strictEqual(backend.built.length, builtBefore, 'spec conflict refuses before compiling any shader')
      assert.strictEqual(renderer._programRevision, revBefore)

      // Refuse unsupported layouts and malformed inputs before building any shader.
      const giTree = SceneTree.fromIR(compileScene(compile('search synth\nscene(gi(), mesh("box")).write(o0)\nrender(o0)')))
      const worldTree = SceneTree.fromIR(compileScene(compile('search synth\nscene(gi(mode: "world"), mesh("box")).write(o0)\nrender(o0)')))
      await assert.rejects(() => renderer.prepareSequence([{ tree: giTree }, { tree: worldTree }], false), /gi\(\) modes/)
      await assert.rejects(() => renderer.prepareSequence(entries, false, true), /cubemap export/)
      await assert.rejects(() => renderer.prepareSequence([], false), TypeError)
      const sparse = new Array(2)
      sparse[0] = entries[0]
      await assert.rejects(() => renderer.prepareSequence(sparse, false), TypeError)
      const nineEntries = Array.from({ length: 9 }, (_, i) => {
        const decls = Array.from({ length: i + 1 }, (__, j) => `light(type: "point", pos: [${j}, 2, 1])`).join(', ')
        return { tree: SceneTree.fromIR(compileScene(compile(`search synth\nscene(${decls}, mesh("box")).write(o0)\nrender(o0)`))), bindings: [] }
      })
      await assert.rejects(() => renderer.prepareSequence(nineEntries, false), /direct lighting shader cache limit/)
      const shadowEntries = nineEntries.map((_, i) => {
        const lights = ['light(type: "directional", dir: [0, -1, -1], shadow: true)',
          ...Array.from({ length: i }, (__, j) => `light(type: "point", pos: [${j}, 2, 1])`)]
        return { tree: SceneTree.fromIR(compileScene(compile(`search synth\nscene(${lights.join(', ')}, mesh("box")).write(o0)\nrender(o0)`))) }
      })
      await assert.rejects(() => renderer.prepareSequence(shadowEntries, false), /shadow lighting shader cache limit/)
      await assert.rejects(() => renderer.prepareSequence([shadowEntries[0], { tree: giTree }, { tree: worldTree }], false), /gi\(\) modes/)
      assert.strictEqual(backend.built.length, builtBefore, 'all incompatible refusals perform zero builds')
      assert.strictEqual(renderer._shadows, null)

      // Direct and shadowed layouts have independent limits. An outside draw ends retention.
      const mixed = [...nineEntries.slice(0, 8), shadowEntries[8]]
      const prepared = await renderer.prepareSequence(mixed, false)
      prepared.install()
      const owner = renderer._shadows
      assert.ok(owner)
      const installed = backend.built.length
      for (const { tree } of [shadowEntries[8], nineEntries[0], shadowEntries[8]]) {
        await renderer.render(tree, { elapsed: 0 }, 'scene_color')
        assert.strictEqual(renderer._shadows, owner)
      }
      assert.strictEqual(backend.built.length, installed)
      await renderer.render(entries[0].tree, { elapsed: 0 }, 'scene_color')
      assert.strictEqual(renderer._shadows, null)

      // Single-entry prepareSequence delegates directly to single-tree prepare() (including gi()/shadow).
      const soloGi = await renderer.prepareSequence([{ tree: giTree, bindings: [] }], false)
      assert.strictEqual(soloGi.current(), true)
      soloGi.discard(true)

      // Disposal during awaiting standalone prepareSequence discards built programs and returns null.
      const soloBackend = makePipelineBackend('glsl')
      const soloRenderer = new SceneRenderer(soloBackend, null)
      await soloRenderer.initialize(32, 32, true)
      let releaseCompile
      soloBackend.failBuild = (id) => {
        if (id === 'scene_mesh_gbuf_deform_bend') {
          return new Promise(resolve => { releaseCompile = () => resolve(true) })
        }
        return true
      }
      const pendingSeq = soloRenderer.prepareSequence(deformPair('"wave"', '"bend"', false), false)
      while (!releaseCompile) await null
      soloRenderer.dispose()
      releaseCompile()
      assert.strictEqual(await pendingSeq, null, 'disposed prepareSequence returns null')
      assert.strictEqual(soloBackend.programs.size, 0, 'disposed prepareSequence leaves zero live backend programs')

      renderer.dispose()
      assert.strictEqual(backend.programs.size, 0)
    }
  }

  // 6. Explicit previous-frame surface binding isolates prior and current reads of the same
  // oN output across ordinary, instanced, forward blend, and SDR/P3 environment paths.
  {
    const parseGlobal = (lang, texId) => lang === 'wgsl'
      ? WebGPUBackend.prototype.parseGlobalName(texId)
      : WebGL2Backend.prototype.parseGlobalName(texId)

    const resolveBoundHandle = (lang, texId, surfaceHandles) => {
      const key = parseGlobal(lang, texId)
      assert.ok(key, `${lang}: expected global_ surface input, got ${texId}`)
      return surfaceHandles[key]
    }

    const makeHistoryBackend = (lang) => {
      const base = makeAlternatingBackend(lang)
      const origExecutePass = base.executePass.bind(base)
      base.executePass = (pass, state) => {
        origExecutePass(pass, state)
        const snap = base.passSnapshots.at(-1)
        snap.instanceCount = pass.instanceCount
        snap.instanceOffset = pass.instanceOffset
      }
      return base
    }

    const prevKey = surfaceBindingKey('o2', true)
    assert.strictEqual(prevKey, `${PREVIOUS_SURFACE_PREFIX}o2`)
    assert.strictEqual(surfaceBindingKey('o2', false), 'o2')
    assert.strictEqual(surfaceBindingKey('', true), null)

    for (const lang of ['glsl', 'wgsl']) {
      // 6a. Mixed prior/current and swapped choices across SDR and P3 environments.
      for (const gamut of [null, 'p3']) {
        const backend = makeHistoryBackend(lang)
        backend.textures.set('scene_color', { handle: 'scene_color', width: 64, height: 64, format: 'rgba16f' })
        backend.textures.set('o2_cur', { handle: 'o2_cur', width: 32, height: 32, format: 'rgba8' })
        backend.textures.set('o2_prev', { handle: 'o2_prev', width: 32, height: 32, format: 'rgba8' })
        backend.textures.set('o2_next_cur', { handle: 'o2_next_cur', width: 32, height: 32, format: 'rgba8' })
        const o2Record = { read: 'o2_cur', write: 'o2_wr' }
        const pipeline = {
          surfaces: new Map([['o2', o2Record]]),
          graph: { gamut }
        }
        const renderer = new SceneRenderer(backend, pipeline)
        await renderer.initialize(64, 64)

        const writerLine = 'scene(mesh("box")).write(o2)'
        const matPrevProgram = compile(['search synth', 'scene(environment(o2, intensity: 0.75), mesh("plane", id: "quad").material(surface(previous(o2)))).write(o0)', writerLine, 'render(o0)'].join('\n'))
        const matPrevOrder = analyzeSceneDependencies(matPrevProgram.plans)
        assert.deepStrictEqual(matPrevOrder.diagnostics, [])
        const matPrevIr = compileScenes(matPrevProgram, { order: matPrevOrder.order })[1].ir
        const matPrevTree = SceneTree.fromIR(matPrevIr)
        assert.strictEqual(matPrevTree.materials.mat_0.albedoSurface, 'o2')
        assert.strictEqual(matPrevTree.materials.mat_0.previousFrame, true)
        assert.strictEqual(matPrevTree.environment.surface, 'o2')
        assert.strictEqual(matPrevTree.environment.previousFrame, undefined)

        const envPrevProgram = compile(['search synth', 'scene(environment(previous(o2), intensity: 0.75), mesh("plane", id: "quad").material(surface(o2))).write(o0)', writerLine, 'render(o0)'].join('\n'))
        const envPrevOrder = analyzeSceneDependencies(envPrevProgram.plans)
        assert.deepStrictEqual(envPrevOrder.diagnostics, [])
        const envPrevIr = compileScenes(envPrevProgram, { order: envPrevOrder.order })[1].ir
        const envPrevTree = SceneTree.fromIR(envPrevIr)
        assert.strictEqual(envPrevTree.materials.mat_0.albedoSurface, 'o2')
        assert.strictEqual(envPrevTree.materials.mat_0.previousFrame, undefined)
        assert.strictEqual(envPrevTree.environment.surface, 'o2')
        assert.strictEqual(envPrevTree.environment.previousFrame, true)

        const lookupCalls = []
        let activePrevId = 'o2_prev'
        const lookupPrev = (name) => {
          lookupCalls.push(name)
          return name === 'o2' ? activePrevId : undefined
        }

        // Mixed: material reads previous(o2), environment reads current o2.
        await renderer.render(matPrevTree, { elapsed: 0 }, 'scene_color', null, null, lookupPrev)
        assert.deepStrictEqual(lookupCalls, ['o2'])
        assert.strictEqual(pipeline.surfaces.get('o2'), o2Record)
        assert.deepStrictEqual(o2Record, { read: 'o2_cur', write: 'o2_wr' }, 'pipeline o2 entry is never mutated')
        assert.strictEqual(matPrevTree.materials.mat_0.albedoSurface, 'o2', 'material albedoSurface remains o2')
        assert.strictEqual(matPrevTree.environment.surface, 'o2', 'environment surface remains o2')

        const meshPass1 = backend.passSnapshots.find(p => p.program === 'scene_mesh_gbuf')
        assert.strictEqual(meshPass1.inputs.u_albedoTexture, `global_${prevKey}`)
        assert.strictEqual(resolveBoundHandle(lang, meshPass1.inputs.u_albedoTexture, meshPass1.surfaceHandles), 'o2_prev')
        assert.strictEqual(meshPass1.surfaceHandles.o2, 'o2_cur', 'current o2 stays untouched beside prior key')
        if (gamut === 'p3') {
          const envPass1 = backend.passSnapshots.find(p => p.id === 'scene_environment_linear')
          assert.strictEqual(envPass1.inputs.u_texture, 'global_o2')
          assert.strictEqual(resolveBoundHandle(lang, envPass1.inputs.u_texture, envPass1.surfaceHandles), 'o2_cur')
          assert.strictEqual(backend.copies.length, 0)
        } else {
          assert.deepStrictEqual(backend.copies, [['o2_cur', 'scene_environment_filtered']])
          assert.ok(backend.mipgenCalls.some(([id]) => id === 'scene_environment_filtered'))
        }
        const compiledAfterMixed = backend.compiled

        // Swapped: environment reads previous(o2), material reads current o2.
        backend.passSnapshots.length = 0
        backend.copies.length = 0
        backend.mipgenCalls.length = 0
        lookupCalls.length = 0
        await renderer.render(envPrevTree, { elapsed: 0.016 }, 'scene_color', null, null, lookupPrev)
        assert.deepStrictEqual(lookupCalls, ['o2'])
        assert.strictEqual(backend.compiled, compiledAfterMixed, `${lang}/${gamut ?? 'sdr'} swapped prior/current causes zero shader churn`)

        const meshPass2 = backend.passSnapshots.find(p => p.program === 'scene_mesh_gbuf')
        assert.strictEqual(meshPass2.inputs.u_albedoTexture, 'global_o2')
        assert.strictEqual(resolveBoundHandle(lang, meshPass2.inputs.u_albedoTexture, meshPass2.surfaceHandles), 'o2_cur')
        assert.strictEqual(meshPass2.surfaceHandles[prevKey], 'o2_prev')
        if (gamut === 'p3') {
          const envPass2 = backend.passSnapshots.find(p => p.id === 'scene_environment_linear')
          assert.strictEqual(envPass2.inputs.u_texture, `global_${prevKey}`)
          assert.strictEqual(resolveBoundHandle(lang, envPass2.inputs.u_texture, envPass2.surfaceHandles), 'o2_prev')
          assert.strictEqual(backend.copies.length, 0)
        } else {
          assert.deepStrictEqual(backend.copies, [['o2_prev', 'scene_environment_filtered']])
          assert.ok(backend.mipgenCalls.some(([id]) => id === 'scene_environment_filtered'))
        }

        // Handle rotation across frames: prior advances to previous frame's current handle.
        o2Record.read = 'o2_next_cur'
        activePrevId = 'o2_cur'
        backend.passSnapshots.length = 0
        backend.copies.length = 0
        lookupCalls.length = 0
        await renderer.render(envPrevTree, { elapsed: 0.032 }, 'scene_color', null, null, lookupPrev)
        assert.deepStrictEqual(lookupCalls, ['o2'])
        assert.strictEqual(backend.compiled, compiledAfterMixed, `${lang}/${gamut ?? 'sdr'} handle rotation causes zero shader churn`)
        const meshPass3 = backend.passSnapshots.find(p => p.program === 'scene_mesh_gbuf')
        assert.strictEqual(resolveBoundHandle(lang, meshPass3.inputs.u_albedoTexture, meshPass3.surfaceHandles), 'o2_next_cur')
        assert.strictEqual(meshPass3.surfaceHandles[prevKey], 'o2_cur')
        if (gamut === 'p3') {
          const envPass3 = backend.passSnapshots.find(p => p.id === 'scene_environment_linear')
          assert.strictEqual(resolveBoundHandle(lang, envPass3.inputs.u_texture, envPass3.surfaceHandles), 'o2_cur')
        } else {
          assert.deepStrictEqual(backend.copies, [['o2_cur', 'scene_environment_filtered']])
        }

        // Stale removal and single-scene compatibility: next draw uses only current o2.
        const curOnlySrc = 'search synth\nscene(environment(o2, intensity: 0.75), mesh("plane", id: "quad").material(surface(o2))).write(o0)\nrender(o0)'
        const curOnlyTree = SceneTree.fromIR(compileScene(compile(curOnlySrc)))
        const resolvedPlain = renderer.meshRenderer.resolveMaterial(curOnlyTree.getMeshNodes()[0], curOnlyTree.materials)
        assert.strictEqual(resolvedPlain.albedoSurface, 'o2')
        assert.strictEqual(Object.hasOwn(resolvedPlain, 'previousFrame'), false)
        backend.passSnapshots.length = 0
        backend.copies.length = 0
        lookupCalls.length = 0
        await renderer.render(curOnlyTree, { elapsed: 0.048 }, 'scene_color', null, null, lookupPrev)
        assert.deepStrictEqual(lookupCalls, [], 'current-only draw does not invoke previousSurface lookup')
        const meshPass4 = backend.passSnapshots.find(p => p.program === 'scene_mesh_gbuf')
        assert.strictEqual(Object.hasOwn(meshPass4.surfaceHandles, prevKey), false, 'stale prior key is removed from frameState.surfaces')
        assert.strictEqual(meshPass4.surfaceHandles.o2, 'o2_next_cur')
        assert.strictEqual(backend.compiled, compiledAfterMixed)

        renderer.dispose()
        assert.strictEqual(backend.programs.size, 0)
      }

      // 6b. Simultaneous current and prior materials across ordinary, instanced (iterate + per-record),
      // and forward blend() paths sharing o2 without batch coalescing or shader churn.
      {
        const combinedSrc = [
          'search synth',
          'scene(mesh("box")).write(o2)',
          'scene(',
          '  mesh("box", id: "ord_cur").material(surface(o2)),',
          '  mesh("plane", id: "ord_prev").material(surface(previous(o2))),',
          '  iterate(i: 2, mesh("sphere", id: "inst_cur", pos: [i.index, 0, 0]).material(surface(o2))),',
          '  iterate(i: 2, mesh("sphere", id: "inst_prev", pos: [i.index, 2, 0]).material(surface(previous(o2)))),',
          '  mesh("plane", id: "fwd_cur", pos: [0, 0, 1]).material(surface(o2).blend(mode: "alpha", opacity: 0.5)),',
          '  mesh("plane", id: "fwd_prev", pos: [0, 0, 2]).material(surface(previous(o2)).blend(mode: "alpha", opacity: 0.5)),',
          '  iterate(i: 2, mesh("box", id: "fwd_inst_cur", pos: [i.index, -2, 1]).material(surface(o2).blend(mode: "alpha", opacity: 0.5))),',
          '  iterate(i: 2, mesh("box", id: "fwd_inst_prev", pos: [i.index, -3, 1]).material(surface(previous(o2)).blend(mode: "alpha", opacity: 0.5)))',
          ').write(o0)',
          'render(o0)'
        ].join('\n')
        const ir = compileScenes(compile(combinedSrc))[1].ir
        // Replication plan must count current vs previous instanced leaves under distinct batch keys.
        const samePairIr = compileScene(compile('search synth\nscene(iterate(i: 2, mesh("sphere", id: "a").material(surface(o2))), iterate(i: 2, mesh("sphere", id: "b").material(surface(o2)))).write(o0)\nrender(o0)'))
        assert.strictEqual(createReplicationPlan(samePairIr).budget.batchKeyCount, 1)
        const splitPairIr = compileScenes(compile('search synth\nscene(mesh("box")).write(o2)\nscene(iterate(i: 2, mesh("sphere", id: "a").material(surface(o2))), iterate(i: 2, mesh("sphere", id: "b").material(surface(previous(o2))))).write(o0)\nrender(o0)'))[1].ir
        assert.strictEqual(createReplicationPlan(splitPairIr).budget.batchKeyCount, 2)

        const tree = SceneTree.fromIR(ir)
        const backend = makeHistoryBackend(lang)
        backend.textures.set('scene_color', { handle: 'scene_color', width: 64, height: 64, format: 'rgba16f' })
        backend.textures.set('o2_cur', { handle: 'o2_cur', width: 32, height: 32, format: 'rgba8' })
        backend.textures.set('o2_prev', { handle: 'o2_prev', width: 32, height: 32, format: 'rgba8' })
        const pipeline = { surfaces: new Map([['o2', { read: 'o2_cur' }]]), graph: { gamut: null } }
        const renderer = new SceneRenderer(backend, pipeline)
        await renderer.initialize(64, 64)

        const lookupPrev = (name) => name === 'o2' ? 'o2_prev' : undefined
        await renderer.render(tree, { elapsed: 0 }, 'scene_color', null, null, lookupPrev)

        const ordinaryOpaque = backend.passSnapshots.filter(p => p.program === 'scene_mesh_gbuf')
        assert.strictEqual(ordinaryOpaque.length, 2)
        assert.deepStrictEqual(
          ordinaryOpaque.map(p => resolveBoundHandle(lang, p.inputs.u_albedoTexture, p.surfaceHandles)),
          ['o2_cur', 'o2_prev'],
          `${lang} ordinary opaque meshes isolate current and prior o2`
        )

        const instancedOpaque = backend.passSnapshots.filter(p => p.program?.startsWith('scene_mesh_instanced_gbuf@'))
        assert.strictEqual(instancedOpaque.length, 2, `${lang} instanced current and prior o2 do not coalesce`)
        assert.deepStrictEqual(instancedOpaque.map(p => p.instanceCount), [2, 2])
        assert.deepStrictEqual(
          instancedOpaque.map(p => resolveBoundHandle(lang, p.inputs.u_albedoTexture, p.surfaceHandles)),
          ['o2_cur', 'o2_prev'],
          `${lang} instanced opaque draws resolve distinct current and prior o2`
        )

        const forwardPasses = backend.passSnapshots.filter(p => p.id === 'scene_forward')
        const forwardOrdinary = forwardPasses.filter(p => p.instanceCount === undefined)
        const forwardInstanced = forwardPasses.filter(p => p.instanceCount !== undefined)
        assert.strictEqual(forwardOrdinary.length, 2)
        assert.deepStrictEqual(
          forwardOrdinary.map(p => resolveBoundHandle(lang, p.inputs.u_albedoTexture, p.surfaceHandles)),
          ['o2_cur', 'o2_prev'],
          `${lang} forward blend ordinary meshes resolve distinct current and prior o2`
        )
        assert.strictEqual(forwardInstanced.length, 2, `${lang} forward blend instanced draws split current vs prior o2`)
        assert.deepStrictEqual(forwardInstanced.map(p => p.instanceCount), [2, 2])
        assert.deepStrictEqual(
          forwardInstanced.map(p => resolveBoundHandle(lang, p.inputs.u_albedoTexture, p.surfaceHandles)),
          ['o2_cur', 'o2_prev'],
          `${lang} forward blend instanced draws resolve distinct current and prior o2`
        )

        const compiledWarm = backend.compiled
        backend.passSnapshots.length = 0
        await renderer.render(tree, { elapsed: 0.016 }, 'scene_color', null, null, lookupPrev)
        assert.strictEqual(backend.compiled, compiledWarm, `${lang} steady-state mixed frame compiles zero extra shaders`)

        // Per-instance record previousFrame override on a single instanced node also splits cleanly.
        const overrideIr = compileScene(compile('search synth\nscene(mesh("box", id: "rec_inst").material(surface(o2))).write(o0)\nrender(o0)'))
        const overrideTree = SceneTree.fromIR(overrideIr)
        const recNode = overrideTree.getMeshNodes()[0]
        recNode.instances = [
          { indexPath: [0], position: [0, 0, 0], albedoSurface: 'o2', previousFrame: false },
          { indexPath: [1], position: [2, 0, 0], albedoSurface: 'o2', previousFrame: true }
        ]
        backend.passSnapshots.length = 0
        await renderer.render(overrideTree, { elapsed: 0.032 }, 'scene_color', null, null, lookupPrev)
        const recDraws = backend.passSnapshots.filter(p => p.program?.startsWith('scene_mesh_instanced_gbuf@'))
        assert.strictEqual(recDraws.length, 2)
        assert.deepStrictEqual(recDraws.map(p => p.instanceCount), [1, 1])
        assert.deepStrictEqual(
          recDraws.map(p => resolveBoundHandle(lang, p.inputs.u_albedoTexture, p.surfaceHandles)),
          ['o2_cur', 'o2_prev']
        )

        renderer.dispose()
        assert.strictEqual(backend.programs.size, 0)
      }

      // 6c. Fail safely on unavailable prior IDs across material, forward-only, instanced,
      // and environment reads without mutating current oN, falling back, or leaking stale keys.
      {
        const backend = makeHistoryBackend(lang)
        backend.textures.set('scene_color', { handle: 'scene_color', width: 64, height: 64, format: 'rgba16f' })
        backend.textures.set('o2_cur', { handle: 'o2_cur', width: 32, height: 32, format: 'rgba8' })
        backend.textures.set('o2_prev', { handle: 'o2_prev', width: 32, height: 32, format: 'rgba8' })
        const o2Record = { read: 'o2_cur', write: 'o2_wr' }
        const pipeline = { surfaces: new Map([['o2', o2Record]]), graph: { gamut: null } }
        const renderer = new SceneRenderer(backend, pipeline)
        await renderer.initialize(64, 64)

        const envTree = SceneTree.fromIR(compileScene(compile('search synth\nscene(environment(o2), mesh("box")).write(o0)\nrender(o0)')))
        envTree.environment.previousFrame = true

        const fwdOnlyTree = SceneTree.fromIR(compileScene(compile('search synth\nscene(mesh("plane").material(surface(o2).blend(mode: "alpha", opacity: 0.5))).write(o0)\nrender(o0)')))
        fwdOnlyTree.materials.mat_0.previousFrame = true

        const instTree = SceneTree.fromIR(compileScene(compile('search synth\nscene(iterate(i: 2, mesh("box", pos: [i.index, 0, 0]).material(surface(o2)))).write(o0)\nrender(o0)')))
        instTree.materials.mat_0.previousFrame = true

        const malformedEnvTree = SceneTree.fromIR(compileScene(compile('search synth\nscene(environment(o2), mesh("box")).write(o0)\nrender(o0)')))
        malformedEnvTree.environment.previousFrame = true
        malformedEnvTree.environment.surface = ''

        const multiPrevTree = SceneTree.fromIR(compileScenes(compile('search synth\nscene(mesh("box")).write(o2)\nscene(mesh("box").material(surface(previous(o2))), mesh("plane").material(surface(previous(o3)))).write(o0)\nrender(o0)'))[1].ir)

        // Prime renderer so scene_prev_o2 exists in frameState.surfaces before testing failure cleanup.
        await renderer.render(envTree, { elapsed: 0 }, 'scene_color', null, null, () => 'o2_prev')
        assert.strictEqual(renderer._frameState.surfaces[prevKey]?.handle, 'o2_prev')

        const failures = [
          [envTree, null, /requires a previousSurface lookup/],
          [envTree, () => undefined, /is unavailable/],
          [envTree, () => null, /is unavailable/],
          [envTree, () => '', /is unavailable/],
          [envTree, () => 'o2_missing', /is unavailable/],
          [fwdOnlyTree, () => 'o2_missing', /is unavailable/],
          [instTree, () => undefined, /is unavailable/],
          [multiPrevTree, (name) => name === 'o2' ? 'o2_prev' : undefined, /Previous-frame surface 'o3' is unavailable/],
          [envTree, () => { throw new Error('split inactive') }, /split inactive/],
          [malformedEnvTree, () => 'o2_prev', /requires a surface name/]
        ]
        for (const [failTree, lookup, pattern] of failures) {
          // Re-prime stale key before each check to prove every failure path prunes it.
          await renderer.render(envTree, { elapsed: 0.016 }, 'scene_color', null, null, () => 'o2_prev')
          assert.strictEqual(renderer._frameState.surfaces[prevKey]?.handle, 'o2_prev')
          const framesBefore = backend.frames
          const copiesBefore = backend.copies.length
          await assert.rejects(
            () => renderer.render(failTree, { elapsed: 0.032 }, 'scene_color', null, null, lookup),
            pattern
          )
          assert.strictEqual(backend.frames, framesBefore, 'unavailable prior ID aborts before beginFrame()')
          assert.strictEqual(backend.copies.length, copiesBefore, 'unavailable prior ID never copies current o2')
          assert.strictEqual(Object.hasOwn(renderer._frameState.surfaces, prevKey), false, 'stale prior key pruned on failure')
          assert.strictEqual(Object.hasOwn(renderer._frameState.surfaces, surfaceBindingKey('o3', true)), false, 'partial prior key pruned on failure')
          assert.strictEqual(renderer._frameState.surfaces.o2?.handle, 'o2_cur', 'current o2 remains intact on failure')
          assert.deepStrictEqual(o2Record, { read: 'o2_cur', write: 'o2_wr' })
        }

        renderer.dispose()
        assert.strictEqual(backend.programs.size, 0)
      }
    }
  }

  // 7. Bounded filtered environment reuse across asymmetric ordered sequences:
  // sequence lifecycle, SDR/P3, current + marked previous(oN), resize/format swap,
  // discarded candidate safety, switch back to single scene, live-edit release, and disposal.
  {
    const makeSeqBackend = (lang) => {
      const base = makeAlternatingBackend(lang)
      base.textures.set('scene_color', { handle: 'scene_color', width: 32, height: 32, format: 'rgba16f' })
      base.buildProgram = async function (id, spec) {
        return this.compileProgram(id, spec)
      }
      return base
    }

    for (const lang of ['glsl', 'wgsl']) {
      // 7a. Installed prepareSequence across 3 trees ([noEnvFirst, envTree, noEnvSecond]) in both SDR and P3,
      // covering current o1 and marked previous(o1), handle rotation, resize/format replacement,
      // discarded switch safety, and no stale environment sampling on no-environment draws.
      for (const gamut of [null, 'p3']) {
        const backend = makeSeqBackend(lang)
        backend.textures.set('o1_cur', { handle: 'o1_cur', width: 32, height: 32, format: 'rgba8' })
        backend.textures.set('o1_prev_a', { handle: 'o1_prev_a', width: 32, height: 32, format: 'rgba8' })
        backend.textures.set('o1_prev_b', { handle: 'o1_prev_b', width: 32, height: 32, format: 'rgba8' })
        backend.textures.set('o1_resized', { handle: 'o1_resized', width: 64, height: 64, format: 'rgba8' })
        const o1Record = { read: 'o1_cur' }
        const pipeline = {
          surfaces: new Map([['o1', o1Record]]),
          graph: { gamut }
        }
        const renderer = new SceneRenderer(backend, pipeline)
        await renderer.initialize(32, 32, true)

        const seqSrc = [
          'search synth',
          'scene(mesh("sphere", id: "pre")).write(o1)',
          'scene(environment(previous(o1), intensity: 0.6), mesh("box", id: "env_prev")).write(o2)',
          'scene(environment(o1, intensity: 0.4), mesh("box", id: "env_cur")).write(o3)',
          'scene(mesh("plane", id: "post")).write(o0)',
          'render(o0)'
        ].join('\n')
        const entries = compileScenes(compile(seqSrc)).map(e => ({ tree: SceneTree.fromIR(e.ir), bindings: [] }))
        const [noEnvFirst, envPrev, envCur, noEnvSecond] = entries.map(e => e.tree)
        const extended = gamut === 'p3'
        const staged = await renderer.prepareSequence(entries, extended)
        assert.ok(staged)
        staged.install()

        let activePrior = 'o1_prev_a'
        const lookupCalls = []
        const lookupPrev = (name) => {
          lookupCalls.push(name)
          return name === 'o1' ? activePrior : undefined
        }

        const assertNoEnvDrawClean = (label) => {
          assert.deepStrictEqual(backend.copies, [], `${label}: no SDR env copy`)
          assert.ok(!backend.mipgenCalls.some(([id]) => id === 'scene_environment_filtered'), `${label}: no env mipgen`)
          assert.ok(!backend.passSnapshots.some(p => p.id === 'scene_environment_linear'), `${label}: no P3 env linearize`)
          const light = backend.passSnapshots.find(p => p.id === 'scene_lighting')
          assert.strictEqual(light.inputs.u_envTexture, 'scene_albedo_fallback', `${label}: lighting uses fallback env`)
          assert.strictEqual(light.envIntensity, 0, `${label}: lighting envIntensity is 0`)
          assert.ok(
            !backend.passSnapshots.some(p => Object.values(p.inputs || {}).includes('scene_environment_filtered')),
            `${label}: no pass references retained scene_environment_filtered`
          )
        }

        // Frame 0: noEnvFirst (before allocation), envPrev (allocates), envCur (reuses), noEnvSecond (retains).
        backend.copies.length = 0
        backend.mipgenCalls.length = 0
        backend.passSnapshots.length = 0
        await renderer.render(noEnvFirst, { elapsed: 0 }, 'scene_color', null, null, lookupPrev)
        assertNoEnvDrawClean(`${lang}/${gamut ?? 'sdr'} frame 0 noEnvFirst`)
        assert.strictEqual(backend.textures.has('scene_environment_filtered'), false)

        backend.copies.length = 0
        backend.mipgenCalls.length = 0
        backend.passSnapshots.length = 0
        await renderer.render(envPrev, { elapsed: 0 }, 'scene_color', null, null, lookupPrev)
        assert.deepStrictEqual(lookupCalls, ['o1'])
        assert.ok(backend.textures.has('scene_environment_filtered'))
        if (extended) {
          const envPass = backend.passSnapshots.find(p => p.id === 'scene_environment_linear')
          assert.strictEqual(envPass.inputs.u_texture, 'global_scene_prev_o1')
          assert.strictEqual(envPass.surfaceHandles.scene_prev_o1, 'o1_prev_a')
        } else {
          assert.deepStrictEqual(backend.copies, [['o1_prev_a', 'scene_environment_filtered']])
        }

        const warmEnvTex = backend.textures.get('scene_environment_filtered')

        backend.copies.length = 0
        backend.mipgenCalls.length = 0
        backend.passSnapshots.length = 0
        await renderer.render(envCur, { elapsed: 0 }, 'scene_color', null, null, lookupPrev)
        if (extended) {
          const envPass = backend.passSnapshots.find(p => p.id === 'scene_environment_linear')
          assert.strictEqual(envPass.inputs.u_texture, 'global_o1')
          assert.strictEqual(envPass.surfaceHandles.o1, 'o1_cur')
        } else {
          assert.deepStrictEqual(backend.copies, [['o1_cur', 'scene_environment_filtered']])
        }
        assert.strictEqual(backend.textures.get('scene_environment_filtered'), warmEnvTex)

        // Two consecutive no-env draws across frame boundary (noEnvSecond -> noEnvFirst) still retain inside sequence.
        for (const [label, tree] of [['noEnvSecond', noEnvSecond], ['noEnvFirst', noEnvFirst]]) {
          lookupCalls.length = 0
          backend.copies.length = 0
          backend.mipgenCalls.length = 0
          backend.passSnapshots.length = 0
          await renderer.render(tree, { elapsed: 0.016 }, 'scene_color', null, null, lookupPrev)
          assert.deepStrictEqual(lookupCalls, [], `${label}: does not invoke previousSurface`)
          assertNoEnvDrawClean(`${lang}/${gamut ?? 'sdr'} ${label}`)
          assert.strictEqual(backend.textures.get('scene_environment_filtered'), warmEnvTex, `${label}: retains bounded env texture`)
          assert.strictEqual(Object.hasOwn(backend.passSnapshots.at(-1).surfaceHandles, 'scene_prev_o1'), false)
        }

        // All four scenes are now warm; steady-state alternation creates and destroys zero textures.
        const warmCounts = { created: backend.createdTextures, destroyed: backend.destroyedTextures }

        // Frame 1 with rotated prior handle reuses exact same filtered texture with zero churn.
        activePrior = 'o1_prev_b'
        backend.copies.length = 0
        backend.mipgenCalls.length = 0
        backend.passSnapshots.length = 0
        await renderer.render(envPrev, { elapsed: 0.032 }, 'scene_color', null, null, lookupPrev)
        if (extended) {
          const envPass = backend.passSnapshots.find(p => p.id === 'scene_environment_linear')
          assert.strictEqual(envPass.surfaceHandles.scene_prev_o1, 'o1_prev_b')
        } else {
          assert.deepStrictEqual(backend.copies, [['o1_prev_b', 'scene_environment_filtered']])
        }
        await renderer.render(envCur, { elapsed: 0.032 }, 'scene_color', null, null, lookupPrev)
        await renderer.render(noEnvSecond, { elapsed: 0.032 }, 'scene_color', null, null, lookupPrev)
        await renderer.render(noEnvFirst, { elapsed: 0.048 }, 'scene_color', null, null, lookupPrev)
        assert.strictEqual(backend.textures.get('scene_environment_filtered'), warmEnvTex)
        assert.strictEqual(backend.createdTextures, warmCounts.created, `${lang}/${gamut ?? 'sdr'} zero filtered env creates in steady state`)
        assert.strictEqual(backend.destroyedTextures, warmCounts.destroyed, `${lang}/${gamut ?? 'sdr'} zero filtered env destroys in steady state`)

        // Discarding a proposed single-tree no-env prepare does not disturb the live sequence or its texture.
        const soloNoEnv = SceneTree.fromIR(compileScene(compile('search synth\nscene(mesh("box")).write(o0)\nrender(o0)')))
        const discardedSolo = await renderer.prepare(soloNoEnv, [], extended)
        discardedSolo.discard()
        assert.strictEqual(backend.textures.get('scene_environment_filtered'), warmEnvTex)
        await renderer.render(noEnvSecond, { elapsed: 0.048 }, 'scene_color', null, null, lookupPrev)
        assert.strictEqual(backend.textures.get('scene_environment_filtered'), warmEnvTex)

        // Resize replaces filtered texture once, then stabilizes again across asymmetric draws.
        o1Record.read = 'o1_resized'
        const beforeResize = { created: backend.createdTextures, destroyed: backend.destroyedTextures }
        await renderer.render(envCur, { elapsed: 0.064 }, 'scene_color', null, null, lookupPrev)
        assert.strictEqual(backend.createdTextures, beforeResize.created + 1, 'resize recreates scene_environment_filtered once')
        assert.strictEqual(backend.destroyedTextures, beforeResize.destroyed + 1, 'resize destroys old scene_environment_filtered once')
        assert.strictEqual(backend.textures.get('scene_environment_filtered').width, 64)
        const afterResize = { created: backend.createdTextures, destroyed: backend.destroyedTextures }
        await renderer.render(noEnvSecond, { elapsed: 0.08 }, 'scene_color', null, null, lookupPrev)
        await renderer.render(envCur, { elapsed: 0.096 }, 'scene_color', null, null, lookupPrev)
        assert.strictEqual(backend.createdTextures, afterResize.created)
        assert.strictEqual(backend.destroyedTextures, afterResize.destroyed)

        // Gamut switch (SDR <-> P3) replaces filtered texture format once and stabilizes.
        pipeline.graph.gamut = extended ? null : 'p3'
        const beforeFormat = { created: backend.createdTextures, destroyed: backend.destroyedTextures }
        await renderer.render(envCur, { elapsed: 0.112 }, 'scene_color', null, null, lookupPrev)
        assert.strictEqual(backend.createdTextures, beforeFormat.created + 1, 'format switch recreates scene_environment_filtered once')
        assert.strictEqual(backend.destroyedTextures, beforeFormat.destroyed + 1, 'format switch destroys old scene_environment_filtered once')
        assert.strictEqual(backend.textures.get('scene_environment_filtered').format, extended ? 'rgba8' : 'rgba16f')

        // Renderer holds no strong SceneTree references.
        assert.ok(!Object.values(renderer).some(v => entries.some(e => e.tree === v)))

        // Installing single-tree prepare(soloNoEnv) releases retained filtered environment immediately.
        const switchSolo = await renderer.prepare(soloNoEnv, [], !extended)
        switchSolo.install()
        assert.strictEqual(backend.textures.has('scene_environment_filtered'), false, 'switching back to single no-env scene via prepare() releases filtered env')

        renderer.dispose()
        assert.strictEqual(backend.programs.size, 0)
      }

      // 7b. Switch back to single scene (without prepare), live-edit removal inside sequence,
      // missing source release, and releaseGeometry(soloNoEnv) release.
      {
        const backend = makeSeqBackend(lang)
        backend.textures.set('o1_cur', { handle: 'o1_cur', width: 32, height: 32, format: 'rgba8' })
        const pipeline = { surfaces: new Map([['o1', { read: 'o1_cur' }]]), graph: { gamut: null } }
        const renderer = new SceneRenderer(backend, pipeline)
        await renderer.initialize(32, 32, true)

        const pair = compileScenes(compile([
          'search synth',
          'scene(environment(o1, intensity: 0.5), mesh("box")).write(o2)',
          'scene(mesh("sphere")).write(o0)',
          'render(o0)'
        ].join('\n'))).map(e => ({ tree: SceneTree.fromIR(e.ir), bindings: [] }))
        const [eA, eB] = pair.map(e => e.tree)
        const soloNoEnv = SceneTree.fromIR(compileScene(compile('search synth\nscene(mesh("plane")).write(o0)\nrender(o0)')))

        // Drawing an unrelated single scene outside an installed sequence releases on the first draw.
        ;(await renderer.prepareSequence(pair, false)).install()
        await renderer.render(eA, { elapsed: 0 }, 'scene_color')
        await renderer.render(eB, { elapsed: 0 }, 'scene_color')
        assert.ok(backend.textures.has('scene_environment_filtered'))
        await renderer.render(soloNoEnv, { elapsed: 0.016 }, 'scene_color')
        assert.strictEqual(backend.textures.has('scene_environment_filtered'), false, 'unrelated single scene outside sequence releases filtered env on first draw')

        // Live-editing away the owner's environment inside an installed sequence releases immediately.
        ;(await renderer.prepareSequence(pair, false)).install()
        await renderer.render(eA, { elapsed: 0.032 }, 'scene_color')
        assert.ok(backend.textures.has('scene_environment_filtered'))
        const savedEnv = eA.environment
        eA.environment = null
        await renderer.render(eA, { elapsed: 0.048 }, 'scene_color')
        assert.strictEqual(backend.textures.has('scene_environment_filtered'), false, 'live-editing owner environment to null releases filtered env')
        eA.environment = savedEnv

        // Installing a no-environment multi-scene sequence releases filtered env immediately.
        await renderer.render(eA, { elapsed: 0.064 }, 'scene_color')
        assert.ok(backend.textures.has('scene_environment_filtered'))
        ;(await renderer.prepareSequence([{ tree: eB, bindings: [] }, { tree: soloNoEnv, bindings: [] }], false)).install()
        assert.strictEqual(backend.textures.has('scene_environment_filtered'), false, 'installing no-env sequence releases filtered env')

        // Direct un-staged switch to repeated single no-env tree releases on second consecutive draw;
        // releaseGeometry(soloNoEnv) releases immediately; missing surface source releases immediately.
        await renderer.render(eA, { elapsed: 0.08 }, 'scene_color')
        assert.ok(backend.textures.has('scene_environment_filtered'))
        renderer.releaseGeometry(soloNoEnv)
        assert.strictEqual(backend.textures.has('scene_environment_filtered'), false, 'releaseGeometry(no-env tree) releases filtered env')

        await renderer.render(eA, { elapsed: 0.096 }, 'scene_color')
        assert.ok(backend.textures.has('scene_environment_filtered'))
        await renderer.render(soloNoEnv, { elapsed: 0.112 }, 'scene_color')
        await renderer.render(soloNoEnv, { elapsed: 0.128 }, 'scene_color')
        assert.strictEqual(backend.textures.has('scene_environment_filtered'), false, 'repeated un-staged single no-env draw releases filtered env')

        await renderer.render(eA, { elapsed: 0.144 }, 'scene_color')
        assert.ok(backend.textures.has('scene_environment_filtered'))
        pipeline.surfaces.delete('o1')
        await renderer.render(eA, { elapsed: 0.16 }, 'scene_color')
        assert.strictEqual(backend.textures.has('scene_environment_filtered'), false, 'missing environment source surface releases filtered env')

        renderer.dispose()
        assert.strictEqual(backend.programs.size, 0)
      }
    }
  }
}

console.log('Scene renderer tests passed')
