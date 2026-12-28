import assert from 'node:assert/strict'
import test from 'node:test'

import {
    importSingleEffect,
    replaceEffect,
    serializeWorkspace,
} from '../shaders/portable/workspace.mjs'
import { gradientProvider } from '../shaders/portable/host-providers/gradient.js'

async function withProtoProps(props, fn) {
    const saved = []
    for (const [key, value] of Object.entries(props)) {
        saved.push([key, Object.getOwnPropertyDescriptor(Object.prototype, key)])
        Object.defineProperty(Object.prototype, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return await fn()
    } finally {
        for (const [key, desc] of saved.reverse()) {
            if (desc) Object.defineProperty(Object.prototype, key, desc)
            else delete Object.prototype[key]
        }
    }
}

test('workspace file names must already be in NFC form', () => {
    const files = {
        'definition.json': JSON.stringify({ func: 'demoFx', defaultProgram: 'search user\ndemoFx().write(o0)\nrender(o0)' }),
    }
    const opts = { workspaceId: 'ws-1', effectId: 'fx-1' }
    const path = 'glsl/caf\u00e9.glsl'
    assert.doesNotThrow(() => importSingleEffect({ ...files, [path]: 'void main() {}' }, opts))
    assert.throws(() => importSingleEffect({ ...files, [path.normalize('NFD')]: 'void main() {}' }, opts), /unsafe path/)
})

test('workspace.mjs requires own definition/options/revision fields and rejects sparse effectIds', async () => {
    const validFiles = {
        'definition.json': JSON.stringify({
            func: 'demoFx',
            defaultProgram: 'search user\ndemoFx().write(o0)\nrender(o0)',
        }),
        'glsl/main.glsl': 'void main() {}',
    }
    const baseWs = importSingleEffect(validFiles, { workspaceId: 'ws-1', effectId: 'fx-1' })

    await withProtoProps(
        {
            func: 'pollutedFunc',
            name: 'pollutedName',
            namespace: 'forbidden',
            workspaceId: 'polluted-ws',
            effectId: 'polluted-fx',
            dsl: 'polluted-dsl',
            defaultProgram: 'polluted-default',
            expectedRevision: 0,
        },
        async () => {
            // Inherited namespace must not reject a valid user effect
            const imported = importSingleEffect(validFiles, { workspaceId: 'ws-2', effectId: 'fx-2' })
            assert.equal(imported.id, 'ws-2')

            // Inherited func/name must not satisfy missing definition identity
            assert.throws(
                () => importSingleEffect(
                    { 'definition.json': '{}', 'glsl/main.glsl': 'void main() {}' },
                    { workspaceId: 'ws-3', effectId: 'fx-3', dsl: 'demoFx()' },
                ),
                /definition\.json needs a valid function identity/,
            )

            // Inherited workspaceId/effectId/dsl must not satisfy importSingleEffect options
            assert.throws(
                () => importSingleEffect(validFiles, {}),
                /workspace\.id must be a stable identifier/,
            )

            // Inherited defaultProgram must not satisfy missing dsl
            assert.throws(
                () => importSingleEffect(
                    { 'definition.json': JSON.stringify({ func: 'demoFx' }), 'glsl/main.glsl': 'void main() {}' },
                    { workspaceId: 'ws-4', effectId: 'fx-4' },
                ),
                /composition\.dsl must be nonempty/,
            )

            // Inherited expectedRevision must not bypass replaceEffect concurrency guard
            assert.throws(
                () => replaceEffect(baseWs, 'fx-1', baseWs.effects[0].files, {}),
                /workspace revision conflict/,
            )
        },
    )

    // Sparse composition.effectIds array must fail validation
    const sparseIds = new Array(1)
    const wsSparse = {
        ...baseWs,
        composition: { dsl: baseWs.composition.dsl, effectIds: sparseIds },
    }
    assert.throws(
        () => serializeWorkspace(wsSparse),
        /composition\.effectIds must reference unique existing effects/,
    )
})

test('gradientProvider requires own bindings/context fields, preserves host.createCanvas receiver, and ignores sparse color holes', async () => {
    await withProtoProps(
        {
            bindings: { parameters: { top: 't', bottom: 'b' }, textures: { target: 'tex' } },
            parameters: { top: 't', bottom: 'b' },
            textures: { target: 'tex' },
            top: 't',
            bottom: 'b',
            target: 'tex',
            width: 4,
            height: 4,
            params: { topColor: [1, 1, 1], bottomColor: [0, 0, 0] },
            1: 0.9,
        },
        async () => {
            assert.throws(() => gradientProvider.create({}), TypeError)

            class CanvasHost {
                constructor() {
                    this.tag = 'host-bound'
                    this.fills = []
                }
                createCanvas(w, h) {
                    assert.equal(this.tag, 'host-bound')
                    const fills = this.fills
                    return {
                        width: w,
                        height: h,
                        getContext() {
                            return {
                                set fillStyle(v) { fills.push(v) },
                                fillRect() {},
                            }
                        },
                    }
                }
            }

            const host = new CanvasHost()
            const instance = gradientProvider.create({
                bindings: {
                    parameters: { top: 'topColor', bottom: 'bottomColor' },
                    textures: { target: 'gradTex' },
                },
                host,
            })

            // Missing own width/height must not inherit polluted Object.prototype.width/height
            await assert.rejects(
                () => instance.asyncInit({ updateTexture() {} }),
                RangeError,
            )

            // Bound host.createCanvas receiver + sparse topColor array ignores Object.prototype[1] = 0.9
            const sparseTop = new Array(3)
            sparseTop[0] = 1
            sparseTop[2] = 0
            let uploaded = null
            await instance.asyncInit({
                width: 2,
                height: 1,
                params: { topColor: sparseTop, bottomColor: [0, 0, 0] },
                updateTexture(name, canvas) { uploaded = { name, canvas } },
            })
            assert.equal(uploaded?.name, 'gradTex')
            assert.equal(host.fills[0], 'rgb(255, 0, 0)')
        },
    )
})
