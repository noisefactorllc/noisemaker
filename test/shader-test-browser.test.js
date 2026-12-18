import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { chromium } from 'playwright'
import { assertNvidiaGpu, launchShaderTestBrowser, shaderTestBrowserOptions } from '../scripts/lib/shader-test-browser.mjs'
import { launchParticleFpsBrowser } from '../shaders/tests/test_particle_heightmap_fps.mjs'
import { measureParticleFrameIntervals } from '../shaders/tests/helpers/particle-frame-intervals.mjs'

const hardware = { webgl2: 'ANGLE (NVIDIA, NVIDIA RTX GPU, Vulkan)', webgpu: { vendor: 'nvidia', architecture: 'ada', device: 'device', description: 'NVIDIA RTX GPU', fallback: false } }

function mode(t, value) {
  const previous = process.env.NOISEMAKER_TEST_GPU
  if (value === undefined) delete process.env.NOISEMAKER_TEST_GPU
  else process.env.NOISEMAKER_TEST_GPU = value
  t.after(() => {
    if (previous === undefined) delete process.env.NOISEMAKER_TEST_GPU
    else process.env.NOISEMAKER_TEST_GPU = previous
  })
}

function platform(t, value) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value })
  t.after(() => Object.defineProperty(process, 'platform', descriptor))
}

function linux(t) {
  platform(t, 'linux')
}

test('default launch keeps the existing software-driver options and caller timeout', async t => {
  mode(t, undefined)
  t.mock.method(fs, 'existsSync', () => true)
  const expected = shaderTestBrowserOptions()
  const browser = { marker: 'returned browser' }
  const launch = t.mock.method(chromium, 'launch', async options => {
    assert.deepEqual(options, { ...expected, timeout: 12345 })
    return browser
  })
  assert.equal(await launchShaderTestBrowser({ timeout: 12345 }), browser)
  assert.equal(launch.mock.callCount(), 1)
  assert.equal(expected.headless, true)
})

test('default Linux still selects the bundled software driver and refuses a missing driver', t => {
  mode(t, undefined)
  linux(t)
  const exists = t.mock.method(fs, 'existsSync', () => true)
  const options = shaderTestBrowserOptions()
  assert.equal(options.headless, true)
  assert.match(options.env.VK_ICD_FILENAMES, /vk_swiftshader_icd\.json$/)
  assert.ok(options.args.includes('--use-angle=vulkan'))
  exists.mock.mockImplementation(() => false)
  assert.throws(() => shaderTestBrowserOptions(), /Vulkan driver is missing/)
})

test('hardware mode cannot use the unchecked options-only path', t => {
  mode(t, 'nvidia')
  assert.throws(() => shaderTestBrowserOptions(), /checked launcher/)
})

test('unknown GPU mode fails before a browser starts', async t => {
  mode(t, 'nvdiia')
  const launch = t.mock.method(chromium, 'launch', async () => assert.fail('unexpected launch'))
  await assert.rejects(launchShaderTestBrowser(), /NOISEMAKER_TEST_GPU/)
  assert.equal(launch.mock.callCount(), 0)
})

test('NVIDIA identity requires both real backends and rejects fallback adapters', () => {
  assert.doesNotThrow(() => assertNvidiaGpu(hardware))
  for (const identity of [
    { ...hardware, webgl2: 'ANGLE (Google, SwiftShader)' },
    { ...hardware, webgl2: '' },
    { ...hardware, webgpu: null },
    { ...hardware, webgpu: { ...hardware.webgpu, vendor: 'google', description: 'SwiftShader' } },
    { ...hardware, webgpu: { ...hardware.webgpu, fallback: true } },
    { ...hardware, webgpu: { ...hardware.webgpu, architecture: 'swiftshader' } },
  ]) assert.throws(() => assertNvidiaGpu(identity), /NVIDIA/)
})

for (const succeeds of [true, false]) {
  test(`hardware identity ${succeeds ? 'success keeps' : 'failure closes'} the browser and always closes the probe`, async t => {
    mode(t, 'nvidia')
    linux(t)
    let pageClosed = false, browserClosed = false
    const page = {
      goto: async url => assert.ok(url.endsWith('/shaders/tests/blank.html')),
      evaluate: async () => succeeds ? hardware : { ...hardware, webgl2: 'SwiftShader' },
      close: async () => { pageClosed = true },
    }
    const browser = { newPage: async () => page, close: async () => { browserClosed = true } }
    t.mock.method(chromium, 'launch', async options => {
      assert.equal(options.headless, true)
      assert.ok(options.args.includes('--disable-vulkan-surface'))
      return browser
    })
    if (succeeds) assert.equal(await launchShaderTestBrowser(), browser)
    else await assert.rejects(launchShaderTestBrowser(), /NVIDIA/)
    assert.equal(pageClosed, true)
    assert.equal(browserClosed, !succeeds)
  })
}

test('particle FPS waits for each render before sampling the next frame', async () => {
  let time = 0
  let pending = false
  let overlaps = 0
  let callbacks = 0
  const frames = []
  const requestFrame = callback => {
    if (pending) overlaps++
    callbacks++
    queueMicrotask(() => callback(time))
  }
  const intervals = await measureParticleFrameIntervals(async frame => {
    frames.push(frame)
    pending = true
    await Promise.resolve()
    time += frame
    pending = false
  }, requestFrame)

  assert.equal(overlaps, 0)
  assert.equal(pending, false)
  assert.equal(callbacks, 151)
  assert.deepEqual(frames, Array.from({ length: 150 }, (_, i) => i + 1))
  assert.deepEqual(intervals, Array.from({ length: 120 }, (_, i) => i + 31))
})

test('particle FPS stops sampling when a render rejects', async () => {
  let callbacks = 0
  const requestFrame = callback => queueMicrotask(() => callback(++callbacks))
  const failure = new Error('render failed')
  await assert.rejects(measureParticleFrameIntervals(async frame => {
    if (frame === 31) throw failure
  }, requestFrame), failure)
  assert.equal(callbacks, 31)
})

test('particle FPS gate restores checked NVIDIA launcher on Linux', async t => {
  mode(t, 'nvidia')
  linux(t)
  let pageClosed = false
  const page = {
    goto: async url => assert.ok(url.endsWith('/shaders/tests/blank.html')),
    evaluate: async () => hardware,
    close: async () => { pageClosed = true },
  }
  const browser = { newPage: async () => page, close: async () => assert.fail('unexpected close') }
  const launch = t.mock.method(chromium, 'launch', async options => {
    assert.equal(options.headless, true)
    assert.ok(options.args.includes('--disable-vulkan-surface'))
    assert.ok(options.args.includes('--use-angle=vulkan'))
    assert.ok(!options.args.includes('--disable-direct-composition'))
    return browser
  })
  assert.equal(await launchParticleFpsBrowser(), browser)
  assert.equal(launch.mock.callCount(), 1)
  assert.equal(pageClosed, true)
})

test('particle FPS gate preserves Windows ANGLE D3D11 launch when NOISEMAKER_TEST_GPU is unset', async t => {
  mode(t, undefined)
  platform(t, 'win32')
  const browser = { marker: 'windows browser' }
  const launch = t.mock.method(chromium, 'launch', async options => {
    assert.equal(options.headless, true)
    // The installed Chrome ships dxcompiler.dll for Dawn's D3D12 WebGPU backend,
    // and the bundled Chromium does not.
    assert.equal(options.channel, 'chrome')
    assert.ok(options.args.includes('--enable-unsafe-webgpu'))
    assert.ok(options.args.includes('--use-angle=d3d11'))
    assert.ok(options.args.includes('--disable-direct-composition'))
    assert.ok(!options.args.includes('--disable-frame-rate-limit'))
    assert.ok(!options.args.includes('--enable-features=Vulkan'))
    assert.ok(!options.args.includes('--use-angle=vulkan'))
    return browser
  })
  assert.equal(await launchParticleFpsBrowser(), browser)
  assert.equal(launch.mock.callCount(), 1)
})

test('particle FPS gate rejects unsupported or invalid NOISEMAKER_TEST_GPU modes on Windows before launch', async t => {
  platform(t, 'win32')
  const launch = t.mock.method(chromium, 'launch', async () => assert.fail('unexpected launch'))
  mode(t, 'nvidia')
  await assert.rejects(launchParticleFpsBrowser(), /NVIDIA test mode requires Linux/)
  mode(t, 'invalid')
  await assert.rejects(launchParticleFpsBrowser(), /NOISEMAKER_TEST_GPU/)
  assert.equal(launch.mock.callCount(), 0)
})

test('particle FPS gate uses launchShaderTestBrowser on macOS', async t => {
  mode(t, undefined)
  platform(t, 'darwin')
  const browser = { marker: 'darwin browser' }
  const launch = t.mock.method(chromium, 'launch', async options => {
    assert.equal(options.headless, true)
    assert.ok(options.args.includes('--use-angle=metal'))
    assert.ok(!options.args.includes('--use-angle=d3d11'))
    assert.ok(!options.args.includes('--disable-direct-composition'))
    return browser
  })
  assert.equal(await launchParticleFpsBrowser(), browser)
  assert.equal(launch.mock.callCount(), 1)
})
