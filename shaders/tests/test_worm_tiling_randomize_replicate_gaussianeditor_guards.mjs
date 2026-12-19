import assert from 'node:assert/strict'
import test from 'node:test'

import { WORM_OVERLAY_RECIPES, drawWormOverlay } from '../src/portable/providers/worm-overlay.js'
import { computeProgramOverlap } from '../src/runtime/tiling.js'
import { containsRandom, resolveRandom } from '../src/lang/randomize.js'
import { createReplicationPlan } from '../src/scene/replicate.js'
import { createGaussianEditor, gaussianEdit } from '../src/renderer/gaussian-editor.js'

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

async function withArrayPrototypePollutionAsync(entries, fn) {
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
        return await fn()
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

test('drawWormOverlay preserves receiver binding for ES6 class-instance host and context methods', async () => {
    class ClassWormHost {
        constructor() {
            this.created = []
        }
        createCanvas(w, h) {
            const canvas = {
                width: w,
                height: h,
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
            this.created.push([w, h])
            return canvas
        }
    }

    class ClassWormContext {
        constructor() {
            this.width = 8
            this.height = 8
            this.params = {}
            this.uploads = []
            this.cancelChecks = 0
        }
        updateTexture(tex) {
            this.uploads.push(tex)
        }
        isCancelled() {
            this.cancelChecks += 1
            return true
        }
    }

    const host = new ClassWormHost()
    const ctx = new ClassWormContext()
    const recipe = { ...WORM_OVERLAY_RECIPES.strayHair, checkEachLayer: true }
    await drawWormOverlay(recipe, { seed: 'seed' }, 'overlayTex', ctx, host)

    assert.equal(host.created.length, 1)
    assert.deepEqual(ctx.uploads, ['overlayTex'])
    assert.ok(ctx.cancelChecks >= 1)
})

test('computeProgramOverlap ignores Array plans, inherited plan.chain, and Array steps', () => {
    const arrayPlan = Object.assign([], { chain: [{ temp: 0, op: 'synth.unknown', args: {} }] })
    const resArrayPlan = computeProgramOverlap({ plans: [arrayPlan] })
    assert.equal(resArrayPlan.canTile, true)
    assert.equal(resArrayPlan.overlap, 0)

    const inheritedChainPlan = Object.create({ chain: [{ temp: 0, op: 'synth.unknown', args: {} }] })
    const resInheritedChain = computeProgramOverlap({ plans: [inheritedChainPlan] })
    assert.equal(resInheritedChain.canTile, true)
    assert.equal(resInheritedChain.overlap, 0)

    const arrayStep = Object.assign([], { temp: 0, op: 'synth.unknown', args: {} })
    const resArrayStep = computeProgramOverlap({ plans: [{ chain: [arrayStep] }] })
    assert.equal(resArrayStep.canTile, true)
    assert.equal(resArrayStep.overlap, 0)
})

test('randomize guards inherited automation fields, Array seed AST nodes, and sparse choices() args', () => {
    const inheritedOsc = Object.assign(
        Object.create({ min: { type: 'Random', fn: 'rand', args: [] } }),
        { type: 'Oscillator' }
    )
    assert.equal(containsRandom(inheritedOsc), false)

    const arraySeedNode = Object.assign([], { type: 'Number', value: 7 })
    assert.throws(
        () => resolveRandom(
            { type: 'Random', fn: 'rand', args: [], kwargs: { seed: arraySeedNode } },
            { seed: 1, key: 'k' }
        ),
        /seed:\) must be a whole number/
    )

    const sparseChoicesArgs = new Array(2)
    withArrayPrototypePollution(
        {
            0: { type: 'Ident', name: 'noise' },
            1: { type: 'Ident', name: 'type' },
        },
        () => {
            assert.throws(
                () => resolveRandom(
                    {
                        type: 'Random',
                        fn: 'pick',
                        args: [{ type: 'Random', fn: 'choices', args: sparseChoicesArgs }],
                    },
                    { seed: 1, key: 'k', choicesFor: () => [{ type: 'Number', value: 1 }] }
                ),
                /requires an effect and a parameter/
            )
        }
    )
})

test('createReplicationPlan rejects Array values in static compile-time vector components', () => {
    const ir = {
        nodes: [
            {
                type: 'replicate',
                copies: 2,
                mode: 'lerp',
                curve: 'linear',
                origin: [0, 0, 0],
                translation: [[1], 0, 0],
                rotation: [0, 0, 0],
                orientation: [0, 0, 0],
                scale: [1, 1, 1],
            },
            {
                type: 'mesh',
                id: 'm0',
                parent: 0,
                meshType: 'box',
                meshParams: {},
                transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
            },
        ],
    }
    assert.throws(
        () => createReplicationPlan(ir, null),
        (err) => err && err.code === 'ERR_SCENE_INSTANCE_TRANSFORM'
    )
})

test('createGaussianEditor rejects inherited applyNode fields and sparse sceneIR.nodes holes', async () => {
    const validDsl = 'search synth\nscene(group(id: "focus", pos: [0, 0, 0])).write(o0)\nrender(o0)\n'
    let capturedApply = null
    let moveCalls = 0
    const resource = {
        id: 'res0',
        kind: 'gaussians',
        disposed: false,
        attributes: { scale: {}, rotation: {} },
        budget: { reserve() {}, release() {} },
        _views: new Set(),
        async moveCenterByIdentity() {
            moveCalls += 1
        },
    }
    const focusNode = { id: 'focus', position: [0, 0, 0] }
    const pipeline = { backend: {}, graph: {} }
    const renderer = {
        pipeline,
        sceneTree: {
            root: { id: 'root' },
            getById(id) {
                return id === 'focus' ? focusNode : null
            },
        },
        currentDsl: validDsl,
        getPointResource(id) {
            return id === resource.id ? resource : null
        },
        compile(_dsl, opts) {
            capturedApply = opts?.[gaussianEdit]
            return Promise.resolve(pipeline)
        },
    }

    const editor = createGaussianEditor(renderer, resource, { objectId: 1, birthId: 1 }, 'focus')
    assert.throws(
        () => editor.applyNode(Object.create({ id: 'focus', position: [1, 2, 3] })),
        /Wrong scene node for this center/
    )

    await editor.moveCenter([1, 2, 3])
    assert.equal(typeof capturedApply, 'function')

    const sparseNodes = new Array(1)
    await withArrayPrototypePollutionAsync(
        { 0: { type: 'group', id: 'focus', transform: { position: [1, 2, 3] } } },
        async () => {
            await assert.rejects(
                () => capturedApply({ source: validDsl, sceneIR: { nodes: sparseNodes } }),
                /requires a compiled target group transform/
            )
        }
    )
    assert.equal(moveCalls, 0)
})
