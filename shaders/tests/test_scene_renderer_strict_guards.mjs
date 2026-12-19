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
