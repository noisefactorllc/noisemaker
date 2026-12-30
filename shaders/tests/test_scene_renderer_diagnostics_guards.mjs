import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { SceneRenderer } from '../src/rendering/scene-renderer.js'
import {
    rememberSourceLocation,
    copySourceLocation,
    diagnosticLocation,
} from '../src/lang/diagnostics.js'

function withArrayPrototypePollution(entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(Array.prototype, key))
        Object.defineProperty(Array.prototype, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc) {
                Object.defineProperty(Array.prototype, key, desc)
            } else {
                delete Array.prototype[key]
            }
        }
    }
}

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

test('foreign BigInt light directions use the same fallback as local views', () => {
    const sr = new SceneRenderer(stubBackend(), null)
    const [signed, unsigned, numeric] = runInNewContext(`[
        new BigInt64Array([1n, 0n, 0n]), new BigUint64Array([1n, 0n, 0n]), new Float32Array([1, 0, 0])
    ]`)
    const lightDirection = direction => {
        const state = { pass: { uniforms: {} } }
        sr._buildLightingUniforms(state, [0, 0, 5], [{ intensity: 1, direction }], [0, 0, 0], [0, 0, 0], [0, 0, 0], 0, 0)
        return Array.from(state.pass.uniforms['u_lights[0].direction'])
    }
    assert.deepEqual(lightDirection(signed), [0, -1, 0])
    assert.deepEqual(lightDirection(unsigned), [0, -1, 0])
    assert.deepEqual(lightDirection(numeric), [1, 0, 0])
})

test('SceneRenderer rejects Array sceneTree and guards sparse fog.color, lights, and light.direction', async () => {
    const sr = new SceneRenderer(stubBackend(), null)
    await sr.initialize(64, 48)

    const arrayTree = Object.assign([], {
        getMeshNodes: () => [],
        getVolumeNodes: () => [],
    })
    await assert.rejects(
        () => sr.render(arrayTree, { elapsed: 0 }),
        (err) => err instanceof TypeError && /SceneRenderer\.render requires a SceneTree/.test(err.message)
    )
    await assert.rejects(
        () => sr.renderCubemapFace(arrayTree, { elapsed: 0 }, 0, 'o0'),
        (err) => err instanceof TypeError && /SceneRenderer\.renderCubemapFace requires a SceneTree/.test(err.message)
    )

    const sparseFogColor = new Array(3)
    sparseFogColor[1] = 0.25
    sparseFogColor[2] = 0.5
    const sparseLights = new Array(1)
    const state = { pass: { uniforms: {} } }
    withArrayPrototypePollution(
        { 0: { intensity: 9, color: [1, 0, 0], direction: [1, 0, 0] } },
        () => {
            sr._buildLightingUniforms(
                state,
                [0, 0, 5],
                sparseLights,
                [0, 0, 0],
                [0, 0, 0],
                [0, 0, 0],
                0,
                0,
                0,
                0,
                { mode: 'linear', distance: 'radial', color: sparseFogColor, near: 0, far: 10, density: 0 }
            )
        }
    )
    assert.equal(state.pass.uniforms['u_lights[0].intensity'], 0)

    const fogOnlyState = { pass: { uniforms: {} } }
    withArrayPrototypePollution({ 0: 0.8 }, () => {
        sr._buildLightingUniforms(
            fogOnlyState,
            [0, 0, 5],
            [],
            [0, 0, 0],
            [0, 0, 0],
            [0, 0, 0],
            0,
            0,
            0,
            0,
            { mode: 'linear', distance: 'radial', color: sparseFogColor, near: 0, far: 10, density: 0 }
        )
    })
    assert.equal(fogOnlyState.pass.uniforms.u_fogColor[0], 0)
    assert.equal(fogOnlyState.pass.uniforms.u_fogColor[1], 0.25)

    const arrayLightState = { pass: { uniforms: {} } }
    const arrayLight = Object.assign([], { intensity: 9 })
    sr._buildLightingUniforms(arrayLightState, [0, 0, 5], [arrayLight], [0, 0, 0], [0, 0, 0], [0, 0, 0], 0, 0)
    assert.equal(arrayLightState.pass.uniforms['u_lights[0].intensity'], 0)

    const sparseDir = new Array(3)
    sparseDir[1] = 0
    sparseDir[2] = 0
    const sparseDirState = { pass: { uniforms: {} } }
    withArrayPrototypePollution({ 0: 1 }, () => {
        sr._buildLightingUniforms(
            sparseDirState,
            [0, 0, 5],
            [{ intensity: 1, direction: sparseDir }],
            [0, 0, 0],
            [0, 0, 0],
            [0, 0, 0],
            0,
            0
        )
    })
    assert.deepEqual(Array.from(sparseDirState.pass.uniforms['u_lights[0].direction']), [0, -1, 0])
})

test('diagnosticLocation leaves caller coordinates untouched when no source mapping applies', () => {
    const loc = {
        get line() { throw new Error('unexpected line read') },
        get col() { throw new Error('unexpected col read') },
        get column() { throw new Error('unexpected column read') },
    }
    assert.equal(diagnosticLocation(loc), loc)
})

test('diagnosticLocation stops reading legacy coordinates when an editor overrides the position', () => {
    const loc = { line: 1, col: 2 }
    rememberSourceLocation(loc, { line: 5, column: 7 })
    let reads = 0
    Object.defineProperty(loc, 'col', {
        get() {
            reads++
            return 2
        },
    })
    loc.column = 8
    assert.equal(diagnosticLocation(loc), loc)
    assert.equal(reads, 0)
    delete loc.column
    loc.line = 3
    assert.equal(diagnosticLocation(loc), loc)
    assert.equal(reads, 0)
    loc.line = 1
    assert.deepEqual(diagnosticLocation(loc), { line: 5, col: 7 })
    assert.equal(reads, 1)
})

test('diagnostics rejects Array targets in copySourceLocation and ignores inherited column in diagnosticLocation', () => {
    const loc = Object.assign(Object.create({ column: 99 }), { line: 1, col: 2 })
    rememberSourceLocation(loc, { line: 5, column: 7 })
    assert.deepEqual(diagnosticLocation(loc), { line: 5, col: 7 })

    const arrayTo = Object.assign([], { line: 1, col: 2 })
    copySourceLocation(loc, arrayTo)
    assert.equal(diagnosticLocation(arrayTo), arrayTo)
})
