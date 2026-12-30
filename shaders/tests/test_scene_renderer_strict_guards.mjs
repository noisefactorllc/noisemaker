import assert from 'node:assert/strict'
import test from 'node:test'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'

function stubBackend() {
  const textures = new Map()
  return {
    textures,
    programs: new Map(),
    createTexture(id, spec) { textures.set(id, { ...spec }) },
    destroyTexture(id) { textures.delete(id) },
    createCubeTexture(id, spec) { textures.set(id, { ...spec, cube: true }) },
    async compileProgram() {},
    releaseProgram() {},
    beginFrame() {},
    executePass() {},
    endFrame() {},
  }
}

test('SceneRenderer.resize rejects unsafe integers and preserves _width/_height before and after initialize', async () => {
  const pre = new SceneRenderer(null, null)
  pre.resize(32, 24)
  assert.throws(() => pre.resize(Number.MAX_SAFE_INTEGER + 1, 24), RangeError)
  assert.throws(() => pre.resize(32, Number.MAX_SAFE_INTEGER + 1), RangeError)
  assert.strictEqual(pre._width, 32)
  assert.strictEqual(pre._height, 24)

  const sr = new SceneRenderer(stubBackend(), null)
  await sr.initialize(64, 48)
  assert.throws(() => sr.resize(Number.MAX_SAFE_INTEGER + 1, 48), RangeError)
  assert.throws(() => sr.resize(64, Number.MAX_SAFE_INTEGER + 1), RangeError)
  assert.strictEqual(sr._width, 64)
  assert.strictEqual(sr._height, 48)
  assert.strictEqual(sr.gbufferConfig.width, 64)
  assert.strictEqual(sr.gbufferConfig.height, 48)
})

test('SceneRenderer.resize preserves _width/_height if gbufferConfig.resize throws', async () => {
  const sr = new SceneRenderer(stubBackend(), null)
  await sr.initialize(64, 48)
  const originalResize = sr.gbufferConfig.resize.bind(sr.gbufferConfig)
  sr.gbufferConfig.resize = () => { throw new RangeError('boom') }
  assert.throws(() => sr.resize(128, 96), /boom/)
  assert.strictEqual(sr._width, 64)
  assert.strictEqual(sr._height, 48)
  sr.gbufferConfig.resize = originalResize
})

test('SceneRenderer.prepareSequence refuses a batch that shrinks while reading its first tree', async () => {
  const renderer = new SceneRenderer(null, null)
  const tree = { getMeshNodes() { return [] }, getVolumeNodes() { return [] } }
  const entries = [{
    get tree() {
      entries.length = 1
      return tree
    },
  }, { tree }]
  renderer.prepare = () => assert.fail('a truncated batch cannot become a single scene')
  await assert.rejects(renderer.prepareSequence(entries, false), /sparse entries/)
})

test('SceneRenderer.prepareSequence ignores appended entries and reads the sequence length once', async () => {
  const renderer = new SceneRenderer(null, null)
  const tree = { getMeshNodes() { return [] }, getVolumeNodes() { return [] } }
  const batch = [{
    get tree() {
      batch.push({})
      return tree
    },
  }]
  let reads = 0
  const entries = new Proxy(batch, {
    get(target, key) {
      if (key === 'length') reads++
      return target[key]
    },
  })
  renderer.prepare = (...args) => args
  assert.deepEqual(await renderer.prepareSequence(entries, true, true), [tree, null, true, true])
  assert.equal(reads, 1)
})

test('SceneRenderer lighting uses the original slots and the first validated values', () => {
  const renderer = new SceneRenderer(null, null)
  const state = { pass: { uniforms: {} }, lightCount: 2 }
  const reads = new Map()
  const first = (key, value) => {
    const count = (reads.get(key) ?? 0) + 1
    reads.set(key, count)
    return count === 1 ? value : NaN
  }
  const direction = [1, 0, 0]
  Object.defineProperty(direction, 0, { get: () => first('x', 1) })
  const lights = [{
    get intensity() {
      if (lights.length === 1) lights.push({ intensity: 7 })
      return first('intensity', 3)
    },
    get lightType() { return first('type', 'spot') },
    get angle() { return first('angle', 60) },
    get penumbra() { return first('penumbra', 0) },
    get falloff() { return first('falloff', 2) },
    direction,
  }]
  const zero = [0, 0, 0]
  renderer._buildLightingUniforms(state, [0, 0, 5], lights, zero, zero, zero, 0, 0)
  const uniforms = state.pass.uniforms
  assert.equal(state.lightCount, 1)
  assert.equal(Object.hasOwn(uniforms, 'u_lights[1].intensity'), false)
  assert.equal(uniforms['u_lights[0].intensity'], 3)
  assert.equal(uniforms['u_lights[0].lightType'], 2)
  assert.equal(uniforms['u_lights[0].falloff'], 2)
  assert.deepEqual(uniforms['u_lights[0].direction'], [1, 0, 0])
  assert.ok(Math.abs(uniforms['u_lights[0].cosInner'] - 0.5) < 1e-6)
  assert.equal(uniforms['u_lights[0].cosInner'], uniforms['u_lights[0].cosOuter'])
  for (const count of reads.values()) assert.equal(count, 1)
})
