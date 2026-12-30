import assert from 'node:assert/strict'
import test from 'node:test'

import { compile } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'
import { SceneTree } from '../src/scene/tree.js'

async function withPoisonedMapRenewal(options, fn) {
  const { emptyValues = true, throwClear = false } = options
  const saved = []
  const patch = (key, value) => {
    saved.push([key, Object.getOwnPropertyDescriptor(Map.prototype, key)])
    Object.defineProperty(Map.prototype, key, {
      configurable: true,
      writable: true,
      value
    })
  }

  if (emptyValues) {
    patch('values', function emptyValuesIterator() {
      return [][Symbol.iterator]()
    })
  }
  if (throwClear) {
    patch('clear', function failClear() {
      throw new Error('unexpected prototype call: Map.clear')
    })
  }

  try {
    return await fn()
  } finally {
    for (let i = saved.length - 1; i >= 0; i--) {
      const [key, desc] = saved[i]
      if (desc) Object.defineProperty(Map.prototype, key, desc)
      else delete Map.prototype[key]
    }
  }
}

function makeMockBackend({ failReleaseId = null } = {}) {
  const textures = new Map()
  const programs = new Map()
  const releasedPrograms = []
  const compiledPrograms = []

  const backend = {
    textures,
    programs,
    releasedPrograms,
    compiledPrograms,
    capabilities: { maxTextureSize: 4096 },
    createTexture(id, spec) {
      textures.set(id, {
        handle: id,
        width: spec?.width ?? 32,
        height: spec?.height ?? 32,
        format: spec?.format ?? 'rgba16f'
      })
    },
    createCubeTexture(id, spec) {
      textures.set(id, {
        handle: id,
        size: spec?.size ?? 1,
        format: spec?.format ?? 'rgba8'
      })
    },
    destroyTexture(id) {
      textures.delete(id)
    },
    uploadTextureData() {},
    uploadDataTexture() {},
    uploadMeshData() {},
    clearTexture() {},
    copyTexture() {},
    generateSceneSpecularMipmaps() {},
    async compileProgram(id, spec) {
      const program = { id, spec }
      programs.set(id, program)
      compiledPrograms.push(id)
      return program
    },
    releaseProgram(program) {
      releasedPrograms.push(program.id)
      if (failReleaseId !== null && program.id === failReleaseId) {
        throw new Error(`release failed for ${program.id}`)
      }
    },
    beginFrame() {},
    endFrame() {},
    executePass() {},
    executePasses() {}
  }

  backend.createTexture('scene_color', { width: 32, height: 32, format: 'rgba16f' })
  return backend
}

function makeSceneTree(dsl) {
  const tree = SceneTree.fromIR(compileScene(compile(dsl)))
  tree.updateWorldMatrices()
  tree.loopBoxes = () => null
  return tree
}

test('SceneRenderer._renewPrograms releases cached direct lighting programs in insertion order before instanced mesh under replaced Map.prototype.values', async () => {
  const backend = makeMockBackend()
  const renderer = new SceneRenderer(backend, 'glsl')
  await renderer.initialize(32, 32)
  backend.releasedPrograms.length = 0
  const meshProgramId = renderer._instancedMeshProgram
  assert.ok(typeof meshProgramId === 'string' && meshProgramId.length > 0)

  backend.programs.set('a', { id: 'a' })
  backend.programs.set('b', { id: 'b' })
  backend.programs.set(meshProgramId, { id: meshProgramId })

  renderer._registerLightingProgram(2, 'a')
  renderer._registerLightingProgram(4, 'b')
  renderer._instancedMeshProgramCompiled = true

  await withPoisonedMapRenewal({ emptyValues: true, throwClear: false }, () => {
    renderer._renewPrograms()
  })

  assert.deepEqual(backend.releasedPrograms, ['a', 'b', meshProgramId])
  assert.equal(renderer._lightingPrograms.size, 0)
  assert.equal(renderer._lightingProgram, null)
  assert.equal(renderer._lastLightCount, undefined)
  assert.equal(renderer._instancedMeshProgramCompiled, false)
  assert.notEqual(renderer._instancedMeshProgram, meshProgramId)
  assert.equal(backend.programs.has('a'), false)
  assert.equal(backend.programs.has('b'), false)
  assert.equal(backend.programs.has(meshProgramId), false)

  // Calling renewal again under replaced Map.prototype.values and Map.prototype.clear must not double-release.
  const secondMeshProgramId = renderer._instancedMeshProgram
  backend.programs.set(secondMeshProgramId, { id: secondMeshProgramId })
  await withPoisonedMapRenewal({ emptyValues: true, throwClear: true }, () => {
    renderer._renewPrograms()
  })
  assert.deepEqual(backend.releasedPrograms, ['a', 'b', meshProgramId, secondMeshProgramId])
})

test('SceneRenderer._renewPrograms retains best-effort cleanup when releasing an earlier direct lighting program throws', async () => {
  const backend = makeMockBackend({ failReleaseId: 'a' })
  const renderer = new SceneRenderer(backend, 'glsl')
  await renderer.initialize(32, 32)
  backend.releasedPrograms.length = 0
  const meshProgramId = renderer._instancedMeshProgram
  assert.ok(typeof meshProgramId === 'string' && meshProgramId.length > 0)

  backend.programs.set('a', { id: 'a' })
  backend.programs.set('b', { id: 'b' })
  backend.programs.set(meshProgramId, { id: meshProgramId })

  renderer._registerLightingProgram(2, 'a')
  renderer._registerLightingProgram(4, 'b')
  renderer._instancedMeshProgramCompiled = true

  await withPoisonedMapRenewal({ emptyValues: true, throwClear: true }, () => {
    renderer._renewPrograms()
  })

  assert.deepEqual(backend.releasedPrograms, ['a', 'b', meshProgramId])
  assert.equal(renderer._lightingPrograms.size, 0)
  assert.equal(renderer._lightingProgram, null)
  assert.equal(renderer._lastLightCount, undefined)
  assert.notEqual(renderer._instancedMeshProgram, meshProgramId)
})

test('SceneRenderer initialize re-renewal and dispose release direct lighting programs in insertion order before instanced mesh under replaced Map.prototype.values', async () => {
  const backend = makeMockBackend()
  const renderer = new SceneRenderer(backend, 'glsl')
  await renderer.initialize(32, 32)

  const twoLightsTree = makeSceneTree(`
search synth
scene(
  mesh("box"),
  light(type: "point", pos: [2, 2, 2]),
  light(type: "point", pos: [-2, 2, 2])
).write(o0)
render(o0)
`)
  const fourLightsTree = makeSceneTree(`
search synth
scene(
  mesh("box"),
  light(type: "point", pos: [2, 2, 2]),
  light(type: "point", pos: [-2, 2, 2]),
  light(type: "point", pos: [2, -2, 2]),
  light(type: "point", pos: [-2, -2, 2])
).write(o0)
render(o0)
`)

  await renderer.render(twoLightsTree, { elapsed: 0 }, 'scene_color')
  const lightId2 = renderer._lightingProgram
  await renderer.render(fourLightsTree, { elapsed: 0.1 }, 'scene_color')
  const lightId4 = renderer._lightingProgram
  const meshId1 = renderer._instancedMeshProgram
  backend.programs.set(meshId1, { id: meshId1 })

  assert.ok(lightId2 && lightId4 && lightId2 !== lightId4)
  assert.equal(renderer._lightingPrograms.size, 2)

  backend.releasedPrograms.length = 0
  await withPoisonedMapRenewal({ emptyValues: true, throwClear: true }, async () => {
    await renderer.initialize(32, 32)
  })

  assert.deepEqual(backend.releasedPrograms.slice(0, 3), [lightId2, lightId4, meshId1])
  assert.equal(backend.releasedPrograms.filter(id => id === lightId2).length, 1)
  assert.equal(backend.releasedPrograms.filter(id => id === lightId4).length, 1)
  assert.equal(renderer._lightingPrograms.size, 0)

  await renderer.render(twoLightsTree, { elapsed: 0.2 }, 'scene_color')
  const nextLightId2 = renderer._lightingProgram
  await renderer.render(fourLightsTree, { elapsed: 0.3 }, 'scene_color')
  const nextLightId4 = renderer._lightingProgram
  const meshId2 = renderer._instancedMeshProgram
  backend.programs.set(meshId2, { id: meshId2 })

  backend.releasedPrograms.length = 0
  await withPoisonedMapRenewal({ emptyValues: true, throwClear: true }, () => {
    renderer.dispose()
  })

  assert.deepEqual(backend.releasedPrograms.slice(0, 3), [nextLightId2, nextLightId4, meshId2])
  assert.equal(backend.releasedPrograms.filter(id => id === nextLightId2).length, 1)
  assert.equal(backend.releasedPrograms.filter(id => id === nextLightId4).length, 1)
  assert.equal(renderer._lightingPrograms.size, 0)
})
