import assert from 'node:assert/strict'
import test from 'node:test'
import { Geometry } from '../src/geometry/geometry.js'
import { MeshRenderer } from '../src/rendering/mesh-renderer.js'
import { mat4 } from '../src/scene/math.js'

function withPoisonedWeakProtos(options, fn) {
  const { weakMap = true, weakSet = false } = options
  const originals = []
  const patch = (target, key, label) => {
    originals.push([target, key, Object.getOwnPropertyDescriptor(target, key)])
    Object.defineProperty(target, key, {
      configurable: true,
      writable: true,
      value() {
        throw new Error(`unexpected prototype call: ${label}`)
      }
    })
  }

  if (weakMap) {
    patch(WeakMap.prototype, 'get', 'WeakMap.get')
    patch(WeakMap.prototype, 'set', 'WeakMap.set')
  }
  if (weakSet) {
    patch(WeakSet.prototype, 'has', 'WeakSet.has')
    patch(WeakSet.prototype, 'add', 'WeakSet.add')
    patch(WeakSet.prototype, 'delete', 'WeakSet.delete')
  }

  try {
    return fn()
  } finally {
    for (let i = originals.length - 1; i >= 0; i--) {
      const [target, key, desc] = originals[i]
      if (desc) Object.defineProperty(target, key, desc)
      else delete target[key]
    }
  }
}

function mockCamera() {
  return {
    getViewMatrix: () => mat4.create(),
    getProjectionMatrix: () => mat4.create()
  }
}

function mockBoxNode(extra = {}) {
  return {
    id: 'box_0',
    meshType: 'box',
    meshParams: { size: [1, 1, 1] },
    getWorldMatrix: () => mat4.create(),
    ...extra
  }
}

function loadedTriangle(generation) {
  const triangle = new Geometry({
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    indices: [0, 1, 2]
  })
  return {
    meshId: 'mesh_loaded',
    generation,
    vertexCount: 3,
    toPackedTextures: triangle.toPackedTextures.bind(triangle)
  }
}

test('primitive geometry key cache handles first write and cache hit without re-uploading under WeakMap prototype replacement', () => {
  let uploads = 0
  const renderer = new MeshRenderer({
    uploadMeshData() {
      uploads += 1
      return { success: true }
    }
  })
  const params = { size: [2, 3, 4] }

  let firstHandle
  let secondHandle
  let cachedBounds
  withPoisonedWeakProtos({ weakMap: true }, () => {
    firstHandle = renderer.getGeometry('box', params)
    secondHandle = renderer.getGeometry('box', params)
    cachedBounds = renderer.getBounds('box', params)
  })

  assert.ok(firstHandle)
  assert.equal(secondHandle, firstHandle)
  assert.equal(uploads, 1)
  assert.equal(cachedBounds, firstHandle.bounds)
})

test('per-node pass state preserves reusable pass identity across frames and variants under WeakMap prototype replacement', () => {
  let uploads = 0
  const renderer = new MeshRenderer({
    uploadMeshData() {
      uploads += 1
      return { success: true }
    }
  })
  const camera = mockCamera()
  const node = mockBoxNode({ materialId: 'mat0' })

  let passesFrame1
  let passFrame1
  let uniformsFrame1
  let inputsFrame1
  let normalFrame1
  let colorFrame1
  let passesFrame2
  let passFrame2
  let planarPass1
  let planarPass2
  let afterForget1
  let afterForget2

  withPoisonedWeakProtos({ weakMap: true }, () => {
    passesFrame1 = renderer.buildMeshPasses([node], { mat0: { baseColor: [1, 0, 0] } }, camera, 320, 240, { passId: 'scene_gbuffer' })
    passFrame1 = passesFrame1[0]
    uniformsFrame1 = passFrame1.uniforms
    inputsFrame1 = passFrame1.inputs
    normalFrame1 = uniformsFrame1.u_normalMatrix
    colorFrame1 = uniformsFrame1.u_baseColor

    passesFrame2 = renderer.buildMeshPasses([node], { mat0: { baseColor: [0.2, 0.4, 0.6] } }, camera, 320, 240, { passId: 'scene_gbuffer' })
    passFrame2 = passesFrame2[0]
    planarPass1 = renderer.buildMeshPasses([node], { mat0: { baseColor: [0.2, 0.4, 0.6] } }, camera, 320, 240, { passId: 'scene_planar' })[0]
    planarPass2 = renderer.buildMeshPasses([node], { mat0: { baseColor: [0.5, 0.5, 0.5] } }, camera, 320, 240, { passId: 'scene_planar' })[0]

    renderer.forgetPasses()
    afterForget1 = renderer.buildMeshPasses([node], { mat0: { baseColor: [0.1, 0.2, 0.3] } }, camera, 320, 240, { passId: 'scene_gbuffer' })[0]
    afterForget2 = renderer.buildMeshPasses([node], { mat0: { baseColor: [0.7, 0.8, 0.9] } }, camera, 320, 240, { passId: 'scene_gbuffer' })[0]
  })

  assert.equal(uploads, 1)
  assert.equal(passesFrame2, passesFrame1)
  assert.equal(passFrame2, passFrame1)
  assert.equal(passFrame2.uniforms, uniformsFrame1)
  assert.equal(passFrame2.inputs, inputsFrame1)
  assert.equal(passFrame2.uniforms.u_normalMatrix, normalFrame1)
  assert.equal(passFrame2.uniforms.u_baseColor, colorFrame1)
  assert.deepEqual(colorFrame1, [0.2, 0.4, 0.6, 1])
  assert.notEqual(planarPass1, passFrame1)
  assert.equal(planarPass2, planarPass1)
  assert.notEqual(afterForget1, passFrame1)
  assert.equal(afterForget2, afterForget1)
})

test('loaded mesh generations and wireframe keys preserve caching and pass updates under WeakMap prototype replacement', () => {
  let uploads = 0
  const renderer = new MeshRenderer({
    uploadMeshData(_id, _p, _n, _u, _w, _h, vertexCount) {
      uploads += 1
      return { success: true, vertexCount }
    }
  })
  const camera = mockCamera()
  const gen1 = loadedTriangle(1)
  const gen2 = loadedTriangle(2)
  const wire1 = { ...loadedTriangle(1), wireframe: 0.1 }

  const node = {
    id: 'loaded_node',
    meshType: 'loaded',
    meshParams: gen1,
    getWorldMatrix: () => mat4.create()
  }

  let h1
  let h1Repeat
  let h2
  let hWire
  let hWireRepeat
  let passGen1a
  let passGen1b
  let passGen2
  let passWire

  withPoisonedWeakProtos({ weakMap: true }, () => {
    h1 = renderer.getGeometry('loaded', gen1)
    h1Repeat = renderer.getGeometry('loaded', loadedTriangle(1))
    h2 = renderer.getGeometry('loaded', gen2)
    hWire = renderer.getGeometry('loaded', wire1)
    hWireRepeat = renderer.getGeometry('loaded', { ...loadedTriangle(1), wireframe: 0.1 })

    passGen1a = renderer.buildMeshPasses([node], {}, camera, 320, 240)[0]
    passGen1b = renderer.buildMeshPasses([node], {}, camera, 320, 240)[0]

    node.meshParams = gen2
    passGen2 = renderer.buildMeshPasses([node], {}, camera, 320, 240)[0]

    node.meshParams = wire1
    passWire = renderer.buildMeshPasses([node], {}, camera, 320, 240)[0]
  })

  assert.equal(h1.vertexCount, 3)
  assert.equal(h1Repeat, h1)
  assert.notEqual(h2, h1)
  assert.equal(hWire.vertexCount, 18)
  assert.equal(hWireRepeat, hWire)
  assert.notEqual(hWire, h1)
  assert.equal(uploads, 3)
  assert.equal(passGen1b, passGen1a)
  assert.notEqual(passGen2, passGen1a)
  assert.equal(passGen2.inputs.u_positions, `global_${h2.meshId}_positions`)
  assert.notEqual(passWire, passGen2)
  assert.equal(passWire.count, 18)
  assert.equal(passWire.inputs.u_positions, `global_${hWire.meshId}_positions`)
})

test('circular meshParams serialization and once-per-node singular transform warning survive WeakMap and WeakSet prototype replacement', () => {
  let uploads = 0
  const renderer = new MeshRenderer({
    uploadMeshData() {
      uploads += 1
      return { success: true }
    }
  })
  const camera = mockCamera()
  const circularParams = { size: [1, 2, 3] }
  circularParams.self = circularParams

  const singularMatrix = new Float32Array(16)
  const singularNode = {
    id: 'singular_box',
    meshType: 'box',
    meshParams: circularParams,
    _scale: [0, 1, 1],
    getWorldMatrix: () => singularMatrix
  }

  let warnings = 0
  const origWarn = console.warn
  console.warn = () => {
    warnings += 1
  }

  let pass1
  let pass2
  try {
    withPoisonedWeakProtos({ weakMap: true, weakSet: true }, () => {
      pass1 = renderer.buildMeshPasses([singularNode], {}, camera, 320, 240)[0]
      pass2 = renderer.buildMeshPasses([singularNode], {}, camera, 320, 240)[0]
    })
  } finally {
    console.warn = origWarn
  }

  assert.equal(uploads, 1)
  assert.equal(pass2, pass1)
  assert.equal(warnings, 1)
})
