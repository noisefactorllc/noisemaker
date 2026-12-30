import { lex } from '../lang/lexer.js'
import { parse } from '../lang/parser.js'
import { formatValue } from '../lang/unparser.js'
import { GaussianRenderer } from '../rendering/gaussian-renderer.js'
import { assertGaussianRenderable, assertValidBirthId, assertValidObjectId } from '../runtime/point-resource.js'
import { SceneNode } from '../scene/node.js'
import { EditHistory } from './edit-history.js'
import { unchargedBytes } from './point-view.js'

export const gaussianEdit = Symbol('Gaussian center edit')

function isPlainObject(value) {
    return value != null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
    return isPlainObject(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

const MAX_ARRAY_LENGTH = 0xffffffff

function safeArrayLength(value) {
    if (!Array.isArray(value)) return 0
    const len = value.length
    return Number.isSafeInteger(len) && len >= 0 && len <= MAX_ARRAY_LENGTH ? len : 0
}

function appendOwnArrayItem(list, item) {
    Object.defineProperty(list, list.length, {
        __proto__: null,
        value: item,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

function snapshotFinitePosition(position) {
    if (!Array.isArray(position) || position.length !== 3) return null
    const snapped = [0, 0, 0]
    for (let i = 0; i < 3; i++) {
        if (!Object.hasOwn(position, i)) return null
        const value = position[i]
        if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
            return null
        }
        snapped[i] = value
    }
    return snapped
}

// A named, empty group supplies a local position without moving any other
// scene objects. Keep the surrounding source intact, including comments.
function centerSource(dsl, nodeId) {
    if (typeof dsl !== 'string') {
        throw new TypeError('centerSource requires a string DSL program (currentDsl)')
    }
    if (typeof nodeId !== 'string' || !nodeId.length) {
        throw new TypeError('centerSource requires a non-empty string nodeId')
    }
    const tokens = lex(dsl)
    const parsed = parse(tokens)
    const plans = parsed?.plans
    const planCount = safeArrayLength(plans)
    const groups = []
    for (let i = 0; i < planCount; i++) {
        if (!Object.hasOwn(plans, i)) continue
        const chain = plans[i]?.chain
        const chainCount = safeArrayLength(chain)
        for (let j = 0; j < chainCount; j++) {
            if (!Object.hasOwn(chain, j)) continue
            const call = chain[j]
            if (call?.name !== 'scene') continue
            const args = call.args
            const argCount = safeArrayLength(args)
            for (let k = 0; k < argCount; k++) {
                if (!Object.hasOwn(args, k)) continue
                const candidate = args[k]
                if (candidate?.name === 'group' && candidate.kwargs?.id?.value === nodeId) {
                    appendOwnArrayItem(groups, candidate)
                }
            }
        }
    }
    const group = groups[0]
    const pos = group?.kwargs?.pos
    let validPos = groups.length === 1 && safeArrayLength(group.args) === 0 &&
        pos?.type === 'ArrayLiteral' && safeArrayLength(pos.elements) === 3
    if (validPos) {
        for (let i = 0; i < 3; i++) {
            if (!Object.hasOwn(pos.elements, i)) {
                validPos = false
                break
            }
            const v = pos.elements[i]
            if (v?.type !== 'Number' || !Number.isFinite(Math.fround(v.value))) {
                validPos = false
                break
            }
        }
    }
    if (!validPos) {
        throw new TypeError('Expected an empty scene group with a literal id and finite pos vector')
    }
    const tokenCount = safeArrayLength(tokens)
    let start = -1
    for (let i = 0; i < tokenCount; i++) {
        if (!Object.hasOwn(tokens, i)) continue
        const t = tokens[i]
        if (t.line === pos.loc.line && t.col === pos.loc.col && t.type === 'LBRACKET') {
            start = i
            break
        }
    }
    let end = -1
    if (start >= 0) {
        for (let i = start + 1; i < tokenCount; i++) {
            if (!Object.hasOwn(tokens, i)) continue
            if (tokens[i].type === 'RBRACKET') {
                end = i
                break
            }
        }
    }
    if (start < 0 || end < 0) throw new Error('Cannot locate the group position')
    return { prefix: dsl.slice(0, tokens[start].position.start), suffix: dsl.slice(tokens[end].position.end) }
}

// Count pipeline textures outside the point ledger once alongside staging
// or replacement storage.
function reservePipeline(pipeline, { budget }, owner) {
    const id = owner + '_pipeline'
    budget.reserve({ id, category: 'object', bytes: unchargedBytes(pipeline, budget) })
    return () => budget.release(id)
}

export function createGaussianView(renderer, resource, checkBinding) {
    if (!isPlainObject(renderer)) {
        throw new TypeError('createGaussianView requires a renderer object')
    }
    if (!isPlainObject(resource)) {
        throw new TypeError('createGaussianView requires a resource object')
    }
    if (checkBinding !== undefined && typeof checkBinding !== 'function') {
        throw new TypeError('createGaussianView checkBinding must be a function')
    }
    const { pipeline } = renderer
    function checkLive() {
        checkBinding?.()
        if (!pipeline || renderer.pipeline !== pipeline || resource.disposed || resource._backend !== pipeline.backend) {
            throw new Error('Expected a live Gaussian resource on the active renderer backend')
        }
    }
    checkLive()
    const view = new GaussianRenderer(pipeline.backend, resource)
    const handle = {
        render(camera, size) {
            checkLive()
            if (pipeline._frameOpen || pipeline.isCompiling || renderer._gaussianEditPending) {
                throw new Error('Cannot render a view during a frame or compilation')
            }
            const release = reservePipeline(pipeline, resource, view.owner)
            try {
                return view.render(camera, size)
            } finally {
                release()
            }
        },
        dispose() {
            resource._views.delete(handle)
            view.dispose()
        },
    }
    resource._views.add(handle)
    return handle
}

/** Bind a single authored center to one live identity, never a texture slot. */
export function createGaussianEditor(renderer, resource, identityArg, nodeId) {
    if (!isPlainObject(renderer)) {
        throw new TypeError('createGaussianEditor requires a renderer object')
    }
    assertGaussianRenderable(resource)
    if (!isPlainObject(identityArg)) {
        throw new TypeError('createGaussianEditor requires an identity object')
    }
    if (typeof nodeId !== 'string' || !nodeId.length) {
        throw new TypeError('createGaussianEditor requires a non-empty string nodeId')
    }
    const objectId = ownProp(identityArg, 'objectId')
    const birthId = ownProp(identityArg, 'birthId')
    const identity = { objectId: assertValidObjectId(objectId), birthId: assertValidBirthId(birthId) }
    const { pipeline, sceneTree } = renderer
    const node = sceneTree?.getById(nodeId)
    const checkLive = () => {
        if (!node || node === sceneTree.root || renderer.sceneTree !== sceneTree || renderer.pipeline !== pipeline ||
            resource.disposed || renderer.getPointResource(resource.id) !== resource) {
            throw new Error('Expected a live scene group and an attached Gaussian resource on this renderer')
        }
    }
    checkLive()
    const { prefix, suffix } = centerSource(renderer.currentDsl, nodeId)

    async function apply(graph) {
        checkLive()
        if (!isPlainObject(graph)) {
            throw new TypeError('Gaussian center edit requires a compiled graph object with a string source')
        }
        const source = ownProp(graph, 'source')
        if (typeof source !== 'string') {
            throw new TypeError('Gaussian center edit requires a compiled graph object with a string source')
        }
        const next = centerSource(source, nodeId)
        if (prefix !== next.prefix || suffix !== next.suffix) {
            throw new Error('A Gaussian center edit may only change the selected group position')
        }
        const graphSceneIR = ownProp(graph, 'sceneIR')
        const graphId = ownProp(graph, 'id')
        const graphCompiledAt = ownProp(graph, 'compiledAt')
        const irNodes = ownProp(graphSceneIR, 'nodes')
        let targetGroup = null
        if (Array.isArray(irNodes)) {
            const irNodeCount = irNodes.length
            if (!Number.isSafeInteger(irNodeCount) || irNodeCount < 0 || irNodeCount > 0xffffffff) {
                throw new TypeError('Gaussian center edit requires a valid scene node list')
            }
            for (let i = 0; i < irNodeCount; i++) {
                if (!Object.hasOwn(irNodes, i)) continue
                const n = irNodes[i]
                if (isPlainObject(n) && ownProp(n, 'type') === 'group' && ownProp(n, 'id') === nodeId) {
                    targetGroup = n
                    break
                }
            }
        }
        const targetTransform = ownProp(targetGroup, 'transform')
        const rawPosition = ownProp(targetTransform, 'position')
        const position = targetTransform ? snapshotFinitePosition(rawPosition) : null
        if (!position) {
            throw new Error('A Gaussian center edit requires a compiled target group transform')
        }
        const release = reservePipeline(pipeline, resource, resource.id)
        try {
            await resource.moveCenterByIdentity(identity, position)
        } finally {
            release()
        }
        node.position = position
        // Keep the compiled passes, bindings, clock and all view handles live.
        Object.assign(pipeline.graph, { id: graphId, source, compiledAt: graphCompiledAt, sceneIR: graphSceneIR })
        return pipeline
    }

    const history = new EditHistory({
        get currentDsl() { return renderer.currentDsl },
        compile: dsl => renderer.compile(dsl, { [gaussianEdit]: apply }),
    })

    function moveCenter(position, route = 'host') {
        const snapped = snapshotFinitePosition(position)
        if (!snapped) {
            throw new TypeError('Expected a finite Gaussian center')
        }
        return history.commit(prefix + formatValue(snapped, null, {}, 'array') + suffix, route)
    }

    return {
        history,
        moveCenter,
        applyNode(edited) {
            if (!isPlainObject(edited)) {
                throw new TypeError('applyNode requires an edited scene node object')
            }
            if (ownProp(edited, 'id') !== nodeId) throw new RangeError('Wrong scene node for this center')
            const editedPosition = edited instanceof SceneNode && Object.hasOwn(edited, '_position')
                ? edited.position
                : ownProp(edited, 'position')
            return moveCenter(editedPosition, 'nodes')
        },
        async createView() {
            return createGaussianView(renderer, resource, checkLive)
        },
    }
}
