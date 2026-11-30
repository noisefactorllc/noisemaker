import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { chromium } from 'playwright'
import { assertNvidiaGpu, launchShaderTestBrowser, shaderTestBrowserOptions } from '../scripts/lib/shader-test-browser.mjs'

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

function linux(t) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'linux' })
  t.after(() => Object.defineProperty(process, 'platform', descriptor))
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
