import assert from 'node:assert/strict'
import test from 'node:test'
import {
  WORM_OVERLAY_RECIPES,
  checkWormOverlayRecipe,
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
