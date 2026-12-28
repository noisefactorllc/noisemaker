import assert from 'node:assert/strict'
import test from 'node:test'

import { WORM_OVERLAY_RECIPES, drawWormOverlay } from '../src/portable/providers/worm-overlay.js'
import { computeProgramOverlap } from '../src/runtime/tiling.js'
import { containsRandom, resolveRandom } from '../src/lang/randomize.js'
import { createReplicationPlan } from '../src/scene/replicate.js'
import { SceneNode } from '../src/scene/node.js'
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

test('computeProgramOverlap follows reachable branches and joins their surface writes', () => {
    const getEffect = name => name === 'blocked' ? { tiling: 'none' } : { tiling: 'overlap', samplingRadius: { px: Number(name) } }
    const write = (op, input) => ({ chain: [{ temp: 0, op, args: input ? { tex: input } : {} }], write: 'o0' })
    const overlap = (branch, ...rest) => computeProgramOverlap({ plans: [write('2'), branch, ...rest], render: 'o0' }, { getEffect })
    const branch = {
        type: 'Branch', cond: false, then: [write('blocked')],
        elif: [{ cond: true, then: [write('5', 'o0')] }], else: [write('blocked')],
    }
    assert.equal(overlap(branch).overlap, 7)
    assert.equal(overlap({ ...branch, cond: true }).canTile, false)
    assert.equal(overlap({ ...branch, elif: [] }).canTile, false)
    const dynamic = {
        type: 'Branch', cond: { fn() { throw new Error('cannot sample live state') } },
        then: [branch], else: [write('3', 'o0')],
    }
    assert.equal(overlap(dynamic, write('1', 'o0')).overlap, 8)
    assert.equal(overlap({ ...dynamic, else: [write('blocked')] }).canTile, false)
    assert.equal(overlap({ ...dynamic, else: [write('blocked')] }, write('4')).overlap, 4)
    assert.equal(overlap({ ...dynamic, then: [write('1')], else: [] }).overlap, 2)
})

test('computeProgramOverlap propagates missing branch writes only to dependent outputs', () => {
    const write = (target, tex) => ({ chain: [{ temp: 1, op: 'source', args: { tex } }], write: target })
    const conditional = { type: 'Branch', cond: {}, then: [write('o0')], elif: [], else: [] }
    const plans = [conditional, write('o1', 'o0'), write('o2')]
    const options = { getEffect: () => ({ tiling: 'exact' }) }
    assert.equal(computeProgramOverlap({ plans, render: 'o1' }, options).canTile, false)
    assert.equal(computeProgramOverlap({ plans, render: 'o2' }, options).canTile, true)
    conditional.else = [write('o0')]
    assert.equal(computeProgramOverlap({ plans, render: 'o1' }, options).canTile, true)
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

test('createGaussianEditor.applyNode accepts real SceneNode instances while rejecting inherited plain-object positions', async () => {
    const validDsl = 'search synth\nscene(group(id: "focus", pos: [0, 0, -2])).write(o0)\nrender(o0)\n'
    const compiledDsls = []
    let currentDsl = validDsl
    const resource = {
        id: 'res0',
        kind: 'gaussians',
        disposed: false,
        attributes: { scale: {}, rotation: {} },
        budget: { reserve() {}, release() {} },
        _views: new Set(),
        async moveCenterByIdentity() {},
    }
    const focusNode = new SceneNode({ id: 'focus', position: [0, 0, -2] })
    const pipeline = { backend: {}, graph: {} }
    const renderer = {
        pipeline,
        sceneTree: {
            root: new SceneNode({ id: 'root' }),
            getById(id) {
                return id === 'focus' ? focusNode : null
            },
        },
        get currentDsl() {
            return currentDsl
        },
        getPointResource(id) {
            return id === resource.id ? resource : null
        },
        compile(dsl) {
            compiledDsls.push(dsl)
            currentDsl = dsl
            return Promise.resolve(pipeline)
        },
    }

    const editor = createGaussianEditor(renderer, resource, { objectId: 7, birthId: 16777225 }, 'focus')

    // Real SceneNode route matching shaders/tests/test_gaussian_edit_render.mjs:134-137.
    const moved = [0.125, -0.0625, -2.25]
    const liveNode = new SceneNode({ id: 'focus' })
    liveNode.position = moved
    await editor.applyNode(liveNode)
    assert.equal(editor.history.cursor, 1)
    assert.equal(editor.history.entries[0].route, 'nodes')
    assert.equal(
        compiledDsls.at(-1),
        'search synth\nscene(group(id: "focus", pos: [0.125, -0.0625, -2.25])).write(o0)\nrender(o0)\n'
    )

    // SceneNode subclass overriding the prototype position getter.
    class DerivedSceneNode extends SceneNode {
        get position() {
            return [0.5, -0.25, -1.5]
        }
    }
    await editor.applyNode(new DerivedSceneNode({ id: 'focus' }))
    assert.equal(
        compiledDsls.at(-1),
        'search synth\nscene(group(id: "focus", pos: [0.5, -0.25, -1.5])).write(o0)\nrender(o0)\n'
    )

    // Plain object with own id and own position remains accepted.
    await editor.applyNode({ id: 'focus', position: [1, -2, 3] })
    assert.equal(
        compiledDsls.at(-1),
        'search synth\nscene(group(id: "focus", pos: [1, -2, 3])).write(o0)\nrender(o0)\n'
    )

    const countBeforeRejections = compiledDsls.length

    // Hostile plain object with own id and inherited position must be rejected.
    assert.throws(
        () => editor.applyNode(Object.assign(Object.create({ position: [1, 2, 3] }), { id: 'focus' })),
        /Expected a finite Gaussian center/
    )

    // Forged SceneNode prototype without constructor-initialized own _position must be rejected.
    assert.throws(
        () => editor.applyNode(Object.assign(Object.create(SceneNode.prototype), { id: 'focus' })),
        /Expected a finite Gaussian center/
    )

    // Object inheriting _position from a real SceneNode prototype must be rejected.
    assert.throws(
        () => editor.applyNode(Object.assign(Object.create(liveNode), { id: 'focus' })),
        /Expected a finite Gaussian center/
    )

    // Object.prototype.position and Object.prototype._position pollution must not bypass the guards.
    const prevProtoPosition = Object.getOwnPropertyDescriptor(Object.prototype, 'position')
    const prevProtoPrivatePosition = Object.getOwnPropertyDescriptor(Object.prototype, '_position')
    Object.defineProperty(Object.prototype, 'position', {
        value: [1, 2, 3],
        writable: true,
        configurable: true,
        enumerable: false,
    })
    Object.defineProperty(Object.prototype, '_position', {
        value: [1, 2, 3],
        writable: true,
        configurable: true,
        enumerable: false,
    })
    try {
        assert.throws(
            () => editor.applyNode({ id: 'focus' }),
            /Expected a finite Gaussian center/
        )
        assert.throws(
            () => editor.applyNode(Object.assign(Object.create(SceneNode.prototype), { id: 'focus' })),
            /Expected a finite Gaussian center/
        )
    } finally {
        if (prevProtoPosition) {
            Object.defineProperty(Object.prototype, 'position', prevProtoPosition)
        } else {
            delete Object.prototype.position
        }
        if (prevProtoPrivatePosition) {
            Object.defineProperty(Object.prototype, '_position', prevProtoPrivatePosition)
        } else {
            delete Object.prototype._position
        }
    }

    assert.equal(compiledDsls.length, countBeforeRejections)
})
