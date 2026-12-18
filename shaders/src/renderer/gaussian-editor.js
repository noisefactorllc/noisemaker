import { lex } from '../lang/lexer.js'
import { parse } from '../lang/parser.js'
import { formatValue } from '../lang/unparser.js'
import { GaussianRenderer } from '../rendering/gaussian-renderer.js'
import { assertGaussianRenderable, assertValidBirthId, assertValidObjectId } from '../runtime/point-resource.js'
import { EditHistory } from './edit-history.js'
import { unchargedBytes } from './point-view.js'

export const gaussianEdit = Symbol('Gaussian center edit')

// A named, empty group supplies a local position without moving any other
// scene objects. Keep the surrounding source intact, including comments.
function centerSource(dsl, nodeId) {
    const tokens = lex(dsl)
    const groups = parse(tokens).plans.flatMap(plan => plan.chain ?? [])
        .filter(call => call.name === 'scene')
        .flatMap(call => call.args)
        .filter(group => group.name === 'group' && group.kwargs?.id?.value === nodeId)
    const group = groups[0]
    const pos = group?.kwargs?.pos
    if (groups.length !== 1 || group.args.length || pos?.type !== 'ArrayLiteral' ||
        pos.elements.length !== 3 || !pos.elements.every(v => v.type === 'Number' && Number.isFinite(Math.fround(v.value)))) {
        throw new TypeError('Expected an empty scene group with a literal id and finite pos vector')
    }
    const start = tokens.findIndex(t => t.line === pos.loc.line && t.col === pos.loc.col && t.type === 'LBRACKET')
    const end = tokens.findIndex((t, i) => i > start && t.type === 'RBRACKET')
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
export function createGaussianEditor(renderer, resource, { objectId, birthId }, nodeId) {
    assertGaussianRenderable(resource)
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
        const next = centerSource(graph.source, nodeId)
        if (prefix !== next.prefix || suffix !== next.suffix) {
            throw new Error('A Gaussian center edit may only change the selected group position')
        }
        const position = graph.sceneIR.nodes.find(n => n.type === 'group' && n.id === nodeId).transform.position
        const release = reservePipeline(pipeline, resource, resource.id)
        try {
            await resource.moveCenterByIdentity(identity, position)
        } finally {
            release()
        }
        node.position = position
        // Keep the compiled passes, bindings, clock and all view handles live.
        const { id, source, compiledAt, sceneIR } = graph
        Object.assign(pipeline.graph, { id, source, compiledAt, sceneIR })
        return pipeline
    }

    const history = new EditHistory({
        get currentDsl() { return renderer.currentDsl },
        compile: dsl => renderer.compile(dsl, { [gaussianEdit]: apply }),
    })

    function moveCenter(position, route = 'host') {
        if (!Array.isArray(position) || position.length !== 3 ||
            !position.every(v => Number.isFinite(v) && Number.isFinite(Math.fround(v)))) {
            throw new TypeError('Expected a finite Gaussian center')
        }
        return history.commit(prefix + formatValue(position, null, {}, 'array') + suffix, route)
    }

    return {
        history,
        moveCenter,
        applyNode(edited) {
            if (edited.id !== nodeId) throw new RangeError('Wrong scene node for this center')
            return moveCenter(edited.position, 'nodes')
        },
        async createView() {
            return createGaussianView(renderer, resource, checkLive)
        },
    }
}
