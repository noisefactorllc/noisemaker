import test from 'node:test'
import assert from 'node:assert/strict'

import { openProgram, captureViews } from './helpers/gaussian-host.mjs'
import { openBackend, read, populate, runGaussianFixtures } from './helpers/gaussian-render.mjs'
import { checkDla } from './helpers/dla-lattice.mjs'

test('gaussian-host strict guards reject malformed files, backends, sizes, handles, cameras, and callbacks', async () => {
    await assert.rejects(() => openProgram(null, 'webgl2', { width: 16, height: 16 }), /files|iterable/i)
    await assert.rejects(() => openProgram([], 'metal', { width: 16, height: 16 }), /backend/i)
    await assert.rejects(() => openProgram([], 'webgl2', { width: 0, height: 16 }), /size|width/i)
    assert.throws(() => captureViews(null, {}, { width: 16, height: 16 }, () => {}), /handle|renderer|resource/i)
    assert.throws(
        () => captureViews({ renderer: {}, resource: { budget: {} } }, [], { width: 16, height: 16 }, () => {}),
        /cameras|plain object/i
    )
    assert.throws(
        () => captureViews({ renderer: {}, resource: { budget: {} } }, {}, { width: 0, height: 16 }, () => {}),
        /size|width/i
    )
    assert.throws(
        () => captureViews({ renderer: {}, resource: { budget: {} } }, {}, { width: 16, height: 16 }, null),
        /onFrame|function/i
    )
})

test('gaussian-render strict guards reject unknown backends, invalid errors, missing textures, and under-sized slots', async () => {
    await assert.rejects(() => openBackend('metal', []), /backend|webgl2|webgpu/i)
    await assert.rejects(() => openBackend('webgl2', null), /errors|array/i)
    await assert.rejects(() => read(null, {}, 'tex0'), /backend/i)
    await assert.rejects(() => read({ textures: new Map() }, {}, 'missing'), /texture|missing/i)
    await assert.rejects(() => populate({}, {}, 'bad', [0]), /points|array/i)
    await assert.rejects(() => populate({}, {}, [{}, {}], [0]), /slots/i)
    await assert.rejects(() => runGaussianFixtures('metal', [{}]), /backend/i)
    await assert.rejects(() => runGaussianFixtures('webgl2', []), /fixtures|non-empty/i)
})

test('dla-lattice checkDla rejects invalid page, baseUrl, and backend arguments', async () => {
    await assert.rejects(() => checkDla(null, 'http://127.0.0.1:8000', 'webgl2'), /page/i)
    await assert.rejects(() => checkDla({ evaluate: async () => {} }, 'http://127.0.0.1\0bad', 'webgl2'), /baseUrl|NUL/i)
    await assert.rejects(() => checkDla({ evaluate: async () => {} }, 'http://127.0.0.1:8000', 'metal'), /backend/i)
})
