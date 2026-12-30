import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'

test('expander initializes texture, surface, shared global and role sets without array iteration', () => {
    const source = readFileSync(new URL('../src/runtime/expander.js', import.meta.url), 'utf8')
    const body = source.replace(/^(import .*|export \{.*)$/gm, '').replace(/^export /gm, '')
    assert.equal(runInNewContext(`
        Array.prototype[Symbol.iterator] = () => { throw new Error('array iteration') }
        ${body}
        TEXTURE_ARG_KINDS.has('pipeline') && READ_SURFACE_KINDS.has('mesh') &&
            !READ_SURFACE_KINDS.has('pipeline') && LEGACY_PARTICLE_SHARED_GLOBALS.has('global_vel') &&
            GROUP_OWNER_ROLES.has('host-filled')
    `), true)
})

test('vector conversion ignores inherited slots on the source and allocation descriptor', () => {
    const renderer = Object.create(CanvasRenderer.prototype)
    const source = ['1', , '3']
    const prior = Object.getOwnPropertyDescriptor(Object.prototype, '1')
    let result
    try {
        Object.defineProperty(Object.prototype, '1', {
            configurable: true, get() { throw new Error('inherited component') }
        })
        result = renderer.convertParameterForUniform(source, { type: 'vec3' })
    } finally {
        if (prior) Object.defineProperty(Object.prototype, '1', prior)
        else delete Object.prototype[1]
    }
    assert.deepEqual(result, [1, 0, 3])
})

test('simulation render snapshots its pending work once and waits for the captured queue', async () => {
    const renderer = Object.create(CanvasRenderer.prototype)
    let complete
    const pending = new Promise(resolve => { complete = resolve })
    let reads = 0
    Object.defineProperty(renderer, '_loopGpuInFlight', {
        get() {
            if (++reads > 1) throw new Error('queue read twice')
            return [pending]
        }
    })
    let rendered = false
    const result = renderer._enqueueSimRender(() => { rendered = true })
    await Promise.resolve()
    assert.equal(rendered, false)
    complete()
    await result
    assert.equal(rendered, true)
})

test('WebGL2 teardown snapshots only own texture and cached program keys', () => {
    const backend = new WebGL2Backend({})
    const keys = [, 'a', 'b']
    Object.setPrototypeOf(keys, Object.create(Array.prototype, {
        0: { get() { throw new Error('inherited key') } },
        [Symbol.iterator]: { value() { throw new Error('key iterator') } }
    }))
    backend.textures.keys = backend._programCache.keys = () => keys
    const textures = [], programs = []
    backend.destroyTexture = id => textures.push(id)
    backend.releaseProgram = id => programs.push(id)
    backend.destroy()
    assert.deepEqual(textures, ['a', 'b'])
    assert.deepEqual(programs, ['a', 'b'])
})
