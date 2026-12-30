import assert from 'node:assert/strict'
import test from 'node:test'

import { PALETTES, samplePalette } from '../src/palettes.js'
import {
  configureWebGL2Canvas,
  configureWebGL2ColorOutput,
  configureWebGPUCanvas,
  configureWebGPUColorOutput,
  DISPLAY_P3,
  P3_CANVAS_FORMAT,
  resolveColorOutput,
  SRGB,
  webgpuConfiguredColorSpace
} from '../src/runtime/color-output.js'

test('palettes.js rejects Array palettes with channel fields, stops on invalid slots, and guards deleted channels', () => {
  const saved = PALETTES.__testGuard
  try {
    // Array palette carrying valid own channel fields must still be rejected.
    PALETTES.__testGuard = Object.assign([], {
      offset: [0.5, 0.5, 0.5],
      amp: [0.5, 0.5, 0.5],
      freq: [1, 1, 1],
      phase: [0, 0.33, 0.67]
    })
    assert.throws(() => samplePalette('__testGuard', 0.5), TypeError)

    // Invalid slot stops immediately without reading later getters.
    let laterSlotReads = 0
    const badChannel = [NaN]
    Object.defineProperty(badChannel, 1, {
      enumerable: true,
      get() {
        laterSlotReads += 1
        return 0.5
      }
    })
    badChannel[2] = 0.5
    PALETTES.__testGuard = {
      offset: badChannel,
      amp: [0.5, 0.5, 0.5],
      freq: [1, 1, 1],
      phase: [0, 0.33, 0.67]
    }
    assert.throws(() => samplePalette('__testGuard', 0.5), TypeError)
    assert.equal(laterSlotReads, 0)

    // Deleting a later channel during an earlier getter must not read prototype values.
    const deleting = [0.5, 0.5, 0.5]
    Object.setPrototypeOf(deleting, Object.assign(Object.create(Array.prototype), { 1: 0.5 }))
    Object.defineProperty(deleting, 0, {
      enumerable: true,
      configurable: true,
      get() {
        delete deleting[1]
        return 0.5
      }
    })
    PALETTES.__testGuard = {
      offset: deleting,
      amp: [0.5, 0.5, 0.5],
      freq: [1, 1, 1],
      phase: [0, 0.33, 0.67]
    }
    assert.throws(() => samplePalette('__testGuard', 0.5), TypeError)

    // Proxy length is read once per channel.
    let lenReads = 0
    const proxyChannel = new Proxy([0.5, 0.5, 0.5], {
      get(target, prop, receiver) {
        if (prop === 'length') {
          lenReads += 1
          return lenReads === 1 ? 3 : 0
        }
        return Reflect.get(target, prop, receiver)
      }
    })
    PALETTES.__testGuard = {
      offset: proxyChannel,
      amp: [0.5, 0.5, 0.5],
      freq: [1, 1, 1],
      phase: [0, 0.33, 0.67]
    }
    const rgb = samplePalette('__testGuard', 0.25)
    assert.equal(rgb.length, 3)
    assert.equal(lenReads, 1)
  } finally {
    if (saved === undefined) delete PALETTES.__testGuard
    else PALETTES.__testGuard = saved
  }
})

test('color-output.js skips deleted keys, avoids unused option/config getters, and caches host methods once', () => {
  // 1. cloneRecordWithout skips keys deleted by an earlier getter without reading inherited prototype values,
  //    ignores symbol getters on wide canvas clone, reads current getConfiguration once per configure attempt,
  //    and reads actual.toneMapping once.
  const proto = { later: 'inherited' }
  const cfg = Object.create(proto)
  const ignoredSym = Symbol('ignored')
  Object.defineProperty(cfg, ignoredSym, {
    enumerable: true,
    get() {
      throw new Error('wide canvas clone must not read symbol properties')
    }
  })
  Object.defineProperty(cfg, 'first', {
    enumerable: true,
    configurable: true,
    get() {
      delete cfg.later
      return 'ok'
    }
  })
  cfg.later = 'own'
  let configuredArg = null
  let getConfigReads = 0
  let toneMappingReads = 0
  let modeCall = 0
  const context = {
    configure(arg) { configuredArg = arg },
    get getConfiguration() {
      getConfigReads += 1
      return () => {
        modeCall += 1
        if (modeCall === 1) {
          return {
            colorSpace: DISPLAY_P3,
            format: P3_CANVAS_FORMAT,
            get toneMapping() {
              toneMappingReads += 1
              return { mode: 'standard' }
            }
          }
        }
        return { colorSpace: DISPLAY_P3, format: P3_CANVAS_FORMAT, toneMapping: { mode: 'standard' } }
      }
    }
  }
  const res = configureWebGPUCanvas(context, cfg, {
    requested: DISPLAY_P3,
    toneMapping: 'extended',
    env: { matchMedia: () => ({ matches: true }) }
  })
  assert.equal(res.colorOutput, DISPLAY_P3)
  assert.equal(Object.hasOwn(configuredArg, 'later'), false)
  assert.equal(getConfigReads, 2)
  assert.equal(toneMappingReads, 1)

  // A configure() that replaces this.getConfiguration per attempt must see the fresh method on retry.
  const dynamicCtx = {
    configure(arg) {
      if (arg.toneMapping?.mode === 'extended') {
        this.getConfiguration = () => ({
          colorSpace: DISPLAY_P3,
          format: P3_CANVAS_FORMAT,
          toneMapping: { mode: 'standard' }
        })
      } else {
        this.getConfiguration = () => ({
          colorSpace: SRGB,
          format: 'bgra8unorm'
        })
      }
    }
  }
  const dynRes = configureWebGPUCanvas(dynamicCtx, { format: 'bgra8unorm' }, {
    requested: DISPLAY_P3,
    toneMapping: 'extended',
    env: { matchMedia: () => ({ matches: true }) }
  })
  assert.equal(dynRes.colorOutput, SRGB)
  assert.equal(dynamicCtx.getConfiguration().colorSpace, SRGB)

  // 2. configureWebGPUColorOutput skips unused colorSpace (and toneMapping when fallback is provided)
  //    while preserving enumerable own symbol properties like spread.
  const keptSym = Symbol('kept')
  const p3OnlyCfg = {
    device: 'dev',
    [keptSym]: 42,
    get colorSpace() { throw new Error('unused colorSpace read') },
    get toneMapping() { throw new Error('unused toneMapping read') }
  }
  let webgpuConfigured = null
  const wgCtx = {
    configure(arg) { webgpuConfigured = arg },
    getConfiguration() { return webgpuConfigured }
  }
  assert.equal(configureWebGPUColorOutput(wgCtx, p3OnlyCfg, { device: 'dev', colorSpace: SRGB }), DISPLAY_P3)
  assert.equal(webgpuConfigured[keptSym], 42)

  // 3. webgpuConfiguredColorSpace and configureWebGL2ColorOutput reject Array host/config objects.
  const arrayActual = Object.assign([], { colorSpace: DISPLAY_P3 })
  assert.equal(webgpuConfiguredColorSpace({ getConfiguration: () => arrayActual }), SRGB)
  const arrayGl = Object.assign([], { drawingBufferColorSpace: SRGB })
  assert.equal(configureWebGL2ColorOutput(arrayGl), SRGB)

  // 4. Unused options are not read when requested !== DISPLAY_P3 or for the inactive backend.
  const srgbOpts = {
    requested: SRGB,
    get env() { throw new Error('unused env') },
    get toneMapping() { throw new Error('unused toneMapping') },
    get backend() { throw new Error('unused backend') },
    get gl() { throw new Error('unused gl') },
    get context() { throw new Error('unused context') },
    get configuration() { throw new Error('unused configuration') }
  }
  assert.equal(resolveColorOutput(srgbOpts), SRGB)
  assert.equal(configureWebGPUCanvas(wgCtx, { format: 'bgra8unorm' }, srgbOpts).colorOutput, SRGB)
  assert.equal(configureWebGL2Canvas({ drawingBufferColorSpace: SRGB }, srgbOpts), SRGB)

  const webgpuOnlyOpts = {
    requested: DISPLAY_P3,
    backend: 'webgpu',
    env: { matchMedia: () => ({ matches: true }) },
    context: wgCtx,
    configuration: { device: 'dev', format: 'bgra8unorm' },
    get gl() { throw new Error('unused gl for webgpu') }
  }
  assert.equal(resolveColorOutput(webgpuOnlyOpts), DISPLAY_P3)

  // 5. setDrawingBufferFormat reads gl.drawingBufferStorage and gl.getExtension once.
  let storageReads = 0
  let getExtReads = 0
  let format = 0x8058
  const gl = {
    drawingBufferColorSpace: SRGB,
    drawingBufferWidth: 16,
    drawingBufferHeight: 16,
    get drawingBufferFormat() { return format },
    get getExtension() {
      getExtReads += 1
      return () => ({})
    },
    get drawingBufferStorage() {
      storageReads += 1
      return (nextFmt) => { format = nextFmt }
    }
  }
  assert.equal(configureWebGL2Canvas(gl, {
    requested: DISPLAY_P3,
    env: { matchMedia: () => ({ matches: true }) }
  }), DISPLAY_P3)
  assert.equal(storageReads, 1)
  assert.equal(getExtReads, 1)
})
