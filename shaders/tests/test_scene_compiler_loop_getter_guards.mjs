import assert from 'node:assert/strict'
import { test } from 'node:test'

import { compileProgramCameraCall, compileScene, compileScenes } from '../src/rendering/scene-compiler.js'

function makeBoxCall(id) {
    return {
        type: 'Call',
        name: 'mesh',
        args: [{ type: 'String', value: 'box' }],
        kwargs: id ? { id: { type: 'String', value: id } } : {},
    }
}

function makeSceneProgram(sceneAst, extra = {}) {
    return {
        plans: [{
            chain: [{
                op: '_scene.scene',
                args: { _ast: sceneAst },
            }],
        }],
        ...extra,
    }
}

test('scene-compiler.js caches loop lengths on sceneArgs, groupArgs, chain, ArrayLiteral elements, and planOrder', () => {
    // 1. Growing sceneAst.args during compile-pass getter read stops at initial length.
    const box0 = makeBoxCall('b0')
    let sceneArgReads = 0
    const growingSceneArgs = [box0]
    Object.defineProperty(growingSceneArgs, 0, {
        enumerable: true,
        configurable: true,
        get() {
            sceneArgReads++
            // Push during the sceneArgs compilation loop (after checkLiteralLimit & collectDeclaredBinders).
            if (sceneArgReads === 3) growingSceneArgs.push(makeBoxCall('extra'))
            return box0
        },
    })
    const ir1 = compileScene(makeSceneProgram({
        type: 'Call',
        name: 'scene',
        kwargs: {},
        args: growingSceneArgs,
    }))
    assert.equal(ir1.nodes.length, 1)
    assert.equal(ir1.nodes[0].id, 'b0')

    // 2. Growing group.args during group-walk getter read stops at initial length.
    const child0 = makeBoxCall('g0')
    let groupArgReads = 0
    const growingGroupArgs = [child0]
    Object.defineProperty(growingGroupArgs, 0, {
        enumerable: true,
        configurable: true,
        get() {
            groupArgReads++
            if (groupArgReads === 3) growingGroupArgs.push(makeBoxCall('g_extra'))
            return child0
        },
    })
    const ir2 = compileScene(makeSceneProgram({
        type: 'Call',
        name: 'scene',
        kwargs: {},
        args: [{
            type: 'Call',
            name: 'group',
            kwargs: {},
            args: growingGroupArgs,
        }],
    }))
    assert.equal(ir2.nodes.length, 2)

    // 3. Growing Chain.chain during asCallChain stops at initial length (appended unknownLink is never visited).
    const chainBox = makeBoxCall('c0')
    const matLink = {
        type: 'Call',
        name: 'material',
        args: [{ type: 'Call', name: 'solid', args: [], kwargs: {} }],
        kwargs: {},
    }
    let chainElemReads = 0
    const growingChain = [chainBox, matLink]
    Object.defineProperty(growingChain, 1, {
        enumerable: true,
        configurable: true,
        get() {
            chainElemReads++
            if (chainElemReads === 3) {
                growingChain.push({ type: 'Call', name: 'unknownLink', args: [], kwargs: {} })
            }
            return matLink
        },
    })
    const ir3 = compileScene(makeSceneProgram({
        type: 'Call',
        name: 'scene',
        kwargs: {},
        args: [{ type: 'Chain', chain: growingChain }],
    }))
    assert.equal(ir3.nodes.length, 1)
    assert.equal(ir3.nodes[0].id, 'c0')

    // 4. Growing ArrayLiteral.elements stops at initial length.
    const num0 = { type: 'Number', value: 1 }
    const growingElements = [num0, { type: 'Number', value: 2 }, { type: 'Number', value: 3 }]
    Object.defineProperty(growingElements, 0, {
        enumerable: true,
        configurable: true,
        get() {
            if (growingElements.length < 5) growingElements.push({ type: 'Number', value: 99 })
            return num0
        },
    })
    const cam = compileProgramCameraCall({
        type: 'Call',
        name: 'camera',
        args: [],
        kwargs: {
            pos: { type: 'ArrayLiteral', elements: growingElements },
        },
    })
    assert.deepEqual(cam.fields.pos, [1, 2, 3])

    // 5. Growing compileScenes order array stops at initial length.
    const plan0 = {
        chain: [{
            op: '_scene.scene',
            args: { _ast: { type: 'Call', name: 'scene', kwargs: {}, args: [makeBoxCall('p0')] } },
        }],
    }
    const plan1 = {
        chain: [{
            op: '_scene.scene',
            args: { _ast: { type: 'Call', name: 'scene', kwargs: {}, args: [makeBoxCall('p1')] } },
        }],
    }
    const growingOrder = [0]
    Object.defineProperty(growingOrder, 0, {
        enumerable: true,
        configurable: true,
        get() {
            if (growingOrder.length < 2) growingOrder.push(1)
            return 0
        },
    })
    const compiled = compileScenes({ plans: [plan0, plan1] }, { order: growingOrder })
    assert.equal(compiled.length, 1)
    assert.equal(compiled[0].planIndex, 0)
})

test('scene-compiler.js caches parts length, reads part.name once, and guards non-plain/inherited kwargs & args', () => {
    // 1. Growing parts array stops at initial length and reads part.name once.
    let nameReads = 0
    const part0 = {
        get name() {
            nameReads++
            return nameReads === 1 ? 'hero' : 'mutated'
        },
        body: [],
    }
    const growingParts = [part0]
    Object.defineProperty(growingParts, 0, {
        enumerable: true,
        configurable: true,
        get() {
            if (growingParts.length < 3) {
                growingParts.push({
                    get name() {
                        throw new Error('extra part must not be read')
                    },
                })
            }
            return part0
        },
    })
    const ir = compileScene(makeSceneProgram(
        { type: 'Call', name: 'scene', kwargs: {}, args: [makeBoxCall('b')] },
        { parts: growingParts }
    ))
    assert.equal(ir.nodes.length, 1)
    assert.equal(nameReads, 1)

    // 2. Growing args array in assertKeywordsOnly stops at initial length.
    const growingCamArgs = [undefined]
    Object.defineProperty(growingCamArgs, 0, {
        enumerable: true,
        configurable: true,
        get() {
            if (growingCamArgs.length < 2) growingCamArgs.push({ type: 'Number', value: 42 })
            return undefined
        },
    })
    const cam = compileProgramCameraCall({
        type: 'Call',
        name: 'camera',
        args: growingCamArgs,
        kwargs: {},
    })
    assert.equal(cam.fields.fov, 60)

    // 3. Inherited kwargs on camera() must not trigger unknown-keyword error.
    const inheritedKwargsCall = Object.assign(
        Object.create({ kwargs: { bogus: { type: 'Number', value: 1 } } }),
        { type: 'Call', name: 'camera', args: [] }
    )
    assert.equal(compileProgramCameraCall(inheritedKwargsCall).fields.fov, 60)

    // 4. Single-read of scene() kwargs and top-level Chain.chain (preResolved passed into walkNode),
    //    plus inherited kwargs ignored on material()/mesh()/reflector().
    let exposureReads = 0
    let chainPropReads = 0
    const sceneKwargs = {}
    Object.defineProperty(sceneKwargs, 'exposure', {
        enumerable: true,
        configurable: true,
        get() {
            exposureReads++
            // First read (checkLiteralLimit), second read (collectDeclaredBinders), third read (compile pass).
            // Must NOT be read a 4th time inside bindableScalarKw.
            return exposureReads <= 3
                ? { type: 'Number', value: 1.5 }
                : { type: 'Number', value: -999 }
        },
    })
    const inheritedMatLink = Object.assign(
        Object.create({ kwargs: { bogus: { type: 'Number', value: 1 } } }),
        {
            type: 'Call',
            name: 'material',
            args: [{ type: 'Call', name: 'solid', args: [], kwargs: {} }],
        }
    )
    const meshHead = Object.assign(
        Object.create({ kwargs: { bogus: { type: 'Number', value: 1 } } }),
        { type: 'Call', name: 'mesh', args: [{ type: 'String', value: 'plane' }] }
    )
    const reflectorLink = Object.assign(
        Object.create({ kwargs: { bogus: { type: 'Number', value: 1 } }, args: [{ type: 'Number', value: 1 }] }),
        { type: 'Call', name: 'reflector' }
    )
    const chainNode = { type: 'Chain' }
    Object.defineProperty(chainNode, 'chain', {
        enumerable: true,
        configurable: true,
        get() {
            chainPropReads++
            // 1: checkLiteralLimit, 2: collectDeclaredBinders, 3: compileSceneStepCore asCallChain.
            // Must NOT be read a 4th time inside walkNode.
            return chainPropReads <= 3
                ? [meshHead, inheritedMatLink, reflectorLink]
                : [meshHead, { type: 'Call', name: 'unknownLink', args: [], kwargs: {} }]
        },
    })
    const ir4 = compileScene(makeSceneProgram({
        type: 'Call',
        name: 'scene',
        kwargs: sceneKwargs,
        args: [chainNode],
    }))
    assert.equal(ir4.settings.exposure, 1.5)
    assert.equal(exposureReads, 3)
    assert.equal(chainPropReads, 3)
    assert.equal(ir4.nodes.length, 1)
    assert.equal(ir4.nodes[0].planarReflection, true)

    // 5. Sparse 1-element material.args with inherited index 0 reports missing positional argument
    //    without reading the inherited slot, while empty material() still reports missing source.
    let inheritedSlotReads = 0
    const sparseProto = Object.create(Array.prototype)
    Object.defineProperty(sparseProto, 0, {
        enumerable: true,
        configurable: true,
        get() {
            inheritedSlotReads++
            return { type: 'Call', name: 'solid', args: [], kwargs: {} }
        },
    })
    const sparseMatArgs = Object.setPrototypeOf(new Array(1), sparseProto)
    assert.throws(() => compileScene(makeSceneProgram({
        type: 'Call',
        name: 'scene',
        kwargs: {},
        args: [{
            type: 'Chain',
            chain: [
                makeBoxCall('sparse_mat'),
                { type: 'Call', name: 'material', args: sparseMatArgs, kwargs: {} },
            ],
        }],
    })), /material\(\) takes one positional argument/)
    assert.equal(inheritedSlotReads, 0)

    assert.throws(() => compileScene(makeSceneProgram({
        type: 'Call',
        name: 'scene',
        kwargs: {},
        args: [{
            type: 'Chain',
            chain: [
                makeBoxCall('empty_mat'),
                { type: 'Call', name: 'material', args: [], kwargs: {} },
            ],
        }],
    })), /material\(\) expects one material source/)
})
