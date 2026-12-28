import assert from 'node:assert/strict'
import test from 'node:test'
import {
  WORM_OVERLAY_RECIPES,
  checkWormOverlayRecipe,
  createWormOverlay,
  drawWormOverlay,
} from '../src/portable/providers/worm-overlay.js'

function createFakeHost() {
  let canvasCount = 0
  const host = {
    createCanvas() {
      canvasCount++
      return {
        getContext() {
          return {
            clearRect() {},
            beginPath() {},
            moveTo() {},
            lineTo() {},
            stroke() {},
            drawImage() {},
          }
        },
      }
    },
  }
  return { host, getCanvasCount: () => canvasCount }
}

test('drawWormOverlay rejects tiles outside the full trace and overflowing seeds before allocation', async () => {
  const { host, getCanvasCount } = createFakeHost()
  const recipe = WORM_OVERLAY_RECIPES.strayHair
  const base = { width: 4, height: 4, fullResolution: [8, 8], updateTexture: assert.fail }
  for (const extra of [{ tileOffset: [5, 0] }, { tileOffset: [0, 5] }, { params: { seed: Number.MAX_VALUE } }]) {
    await assert.rejects(drawWormOverlay(recipe, { seed: 'seed' }, 'tex', { ...base, ...extra }, host), RangeError)
  }
  assert.equal(getCanvasCount(), 0)
})

test('cancelled tiles neither publish nor reuse a cache even without per-layer checks', async () => {
  const { host } = createFakeHost()
  const recipe = { ...WORM_OVERLAY_RECIPES.strayHair, checkEachLayer: false }
  const context = {
    width: 4, height: 4, fullResolution: [8, 8], tileOffset: [4, 4],
    isCancelled: () => true, updateTexture: assert.fail
  }
  const cache = {}
  await drawWormOverlay(recipe, {}, 'overlay', context, host, cache)
  assert.equal(cache.canvas, undefined)
  await drawWormOverlay(recipe, {}, 'overlay', { ...context, isCancelled: () => false, updateTexture() {} }, host, cache)
  assert.ok(cache.canvas)
  await drawWormOverlay(recipe, {}, 'overlay', context, host, cache)
})

test('a cancelled single pass without layer checks never uploads a cleared trace', async () => {
  const { host } = createFakeHost()
  await drawWormOverlay({ ...WORM_OVERLAY_RECIPES.strayHair, checkEachLayer: false }, {}, 'tex', {
    width: 4, height: 4, isCancelled: () => true, updateTexture: assert.fail
  }, host)
})

test('the overlay releases its cached trace on destroy', async () => {
  const { host, getCanvasCount } = createFakeHost()
  const overlay = createWormOverlay({
    options: { recipe: WORM_OVERLAY_RECIPES.strayHair },
    bindings: { textures: { overlay: 'tex' } }, host
  })
  const context = { width: 4, height: 4, fullResolution: [8, 8], updateTexture() {} }
  await overlay.asyncInit(context)
  assert.equal(getCanvasCount(), 2)
  await overlay.asyncInit(context)
  assert.equal(getCanvasCount(), 3)
  overlay.onDestroy()
  await overlay.asyncInit(context)
  assert.equal(getCanvasCount(), 5)
})

test('drawWormOverlay validates recipe upfront before creating canvas or publishing', async () => {
  const { host, getCanvasCount } = createFakeHost()
  let uploads = 0
  await assert.rejects(
    () => drawWormOverlay(
      {},
      { seed: 'seed' },
      'overlayTex',
      { updateTexture() { uploads++ }, width: 8, height: 8, params: {} },
      host
    ),
    /worm overlay recipe is refused/
  )
  assert.equal(getCanvasCount(), 0)
  assert.equal(uploads, 0)
})

test('drawWormOverlay validates width, height, fullResolution, and tileOffset before creating canvas', async () => {
  const recipe = WORM_OVERLAY_RECIPES.strayHair
  const badDims = [0, -8, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '8', null, Symbol('w'), Object.create(null)]

  for (const bad of badDims) {
    const { host, getCanvasCount } = createFakeHost()
    await assert.rejects(
      () => drawWormOverlay(recipe, { seed: 'seed' }, 'tex', { updateTexture() {}, width: bad, height: 8, params: {} }, host),
      RangeError
    )
    await assert.rejects(
      () => drawWormOverlay(recipe, { seed: 'seed' }, 'tex', { updateTexture() {}, width: 8, height: bad, params: {} }, host),
      RangeError
    )
    await assert.rejects(
      () => drawWormOverlay(recipe, { seed: 'seed' }, 'tex', { updateTexture() {}, width: 8, height: 8, fullResolution: [bad, 8], params: {} }, host),
      RangeError
    )
    assert.equal(getCanvasCount(), 0)
  }

  for (const badOffset of [[-1, 0], [0, -1], [1.5, 0], [Number.NaN, 0], [Symbol('x'), 0], [Number.MAX_SAFE_INTEGER + 1, 0]]) {
    const { host, getCanvasCount } = createFakeHost()
    await assert.rejects(
      () => drawWormOverlay(
        recipe,
        { seed: 'seed' },
        'tex',
        { updateTexture() {}, width: 8, height: 8, fullResolution: [16, 16], tileOffset: badOffset, params: {} },
        host
      ),
      RangeError
    )
    assert.equal(getCanvasCount(), 0)
  }
})

test('checkWormOverlayRecipe rejects unsafe integers for layers and formula modulus', () => {
  assert.throws(
    () => checkWormOverlayRecipe({ ...WORM_OVERLAY_RECIPES.strayHair, layers: Number.MAX_SAFE_INTEGER + 1 }),
    /worm overlay recipe is refused/
  )
  assert.throws(
    () => checkWormOverlayRecipe({
      ...WORM_OVERLAY_RECIPES.strayHair,
      kink: { base: 5, modulus: Number.MAX_SAFE_INTEGER + 1 },
    }),
    /worm overlay recipe is refused/
  )
})
