/**
 * Seed edits on a compiled program: the program seed, the binding of a
 * parameter, and pins. Each edit changes the compiled program in place; the
 * caller unparses it to get the new source.
 *
 * A step is addressed as ProgramState addresses it: by its index among the
 * steps of the program's top-level chains, in order.
 */
import { pinSeed } from './draws.js'

function ownProp(obj, key) {
    return obj != null && Object.hasOwn(obj, key) ? obj[key] : undefined
}

/** The step at a top-level index, and its plan's index. */
export function stepAt(compiled, stepIndex) {
    let index = 0
    const plans = compiled?.plans || []
    for (let planIndex = 0; planIndex < plans.length; planIndex++) {
        for (const step of plans[planIndex].chain || []) {
            if (index === stepIndex) return { step, planIndex }
            index++
        }
    }
    return null
}

/** Set or remove the program seed. */
export function setProgramSeed(compiled, seed) {
    if (seed === null || seed === undefined) {
        delete compiled.seed
        return
    }
    if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
        throw new RangeError(`A seed is a whole number from 0 to 4294967295, got ${seed}`)
    }
    compiled.seed = seed
}

/**
 * How a parameter's value is set: by a random call (`random`, with its
 * source node), by inheriting the program seed (`inherited-seed`), or by
 * neither (null).
 */
export function bindingOf(compiled, stepIndex, param) {
    const found = stepAt(compiled, stepIndex)
    if (!found) return null
    const { step, planIndex } = found
    const source = ownProp(step.randomSources, param)
    if (source) {
        if (source.type === 'Ident' && letBindingFor(compiled, step, source.name, planIndex)) {
            return { kind: 'random', let: source.name, source }
        }
        return { kind: 'random', source }
    }
    const value = ownProp(step.args, param)
    if (value && typeof value === 'object' && value._varRef && letBindingFor(compiled, step, value._varRef, planIndex)) {
        return { kind: 'random', let: value._varRef }
    }
    if (ownProp(step.inheritedSeeds, param)) return { kind: 'inherited-seed' }
    return null
}

// The top-level `let` of a name that a plan reads: the last one declared
// before the plan. Only random lets have a source.
function letFor(compiled, name, planIndex) {
    let found = null
    for (const v of compiled.vars || []) {
        if (v.name === name && (v.planIndex ?? 0) <= planIndex) found = v
    }
    return found && compiled.letSources?.has(found) ? found : null
}

// The random `let` binding visible to `step` (or to an enclosing let's `scope`),
// preserving part-local and block-local shadowing.
function letBindingFor(compiled, step, name, planIndex, scope = null) {
    if (scope instanceof Map) return scope.get(name) || null
    if (step && Object.hasOwn(step, 'letBindings')) return step.letBindings.get(name) || null
    const v = letFor(compiled, name, planIndex)
    if (!v) return null
    return { decl: v, written: v.expr, drawn: compiled.letSources.get(v), useKey: null, scope: null }
}

// Pairs of (node to write, node that drew) for every random call a value
// depends on: the calls written in it, and those of the random lets it reads.
function randomCalls(compiled, step, written, drawn, planIndex, pairs, seenLets, scope = null, useKey = null) {
    if (!written || typeof written !== 'object') return
    if (Array.isArray(written)) {
        written.forEach((w, i) => randomCalls(compiled, step, w, drawn?.[i], planIndex, pairs, seenLets, scope, useKey))
        return
    }
    const letName = written.type === 'Ident' ? written.name : drawn?._varRef
    if (letName && (written.type === 'Ident' || drawn?._varRef)) {
        const binding = letBindingFor(compiled, step, letName, planIndex, scope)
        if (binding && !seenLets.has(binding)) {
            seenLets.add(binding)
            randomCalls(compiled, step, binding.written, binding.drawn, planIndex, pairs, seenLets, binding.scope, binding.useKey)
        }
        if (written.type === 'Ident') return
    }
    if (written.type === 'Random') pairs.push({ written, drawn: drawn || written, origin: written._origin || written, useKey })
    for (const key of Object.keys(written)) {
        if (key === 'loc' || key === '_varRef') continue
        const child = written[key]
        if (child && typeof child === 'object') randomCalls(compiled, step, child, drawn?.[key], planIndex, pairs, seenLets, scope, useKey)
    }
}

function stepCallsOf(compiled, step, planIndex, param) {
    const pairs = []
    const stepUseKey = step.partUseKey ?? null
    const source = ownProp(step.randomSources, param)
    if (source) {
        randomCalls(compiled, step, source, source, planIndex, pairs, new Set(), null, stepUseKey)
    } else {
        const value = ownProp(step.args, param)
        if (value && typeof value === 'object' && value._varRef) {
            randomCalls(compiled, step, { type: 'Ident', name: value._varRef }, null, planIndex, pairs, new Set(), null, stepUseKey)
        }
    }
    return pairs
}

function callsOf(compiled, stepIndex, param) {
    const found = stepAt(compiled, stepIndex)
    if (!found) throw new RangeError(`No step ${stepIndex}`)
    const { step, planIndex } = found
    return { step, pairs: stepCallsOf(compiled, step, planIndex, param) }
}

function containsNode(root, target, seen = new Set()) {
    if (!root || typeof root !== 'object') return false
    if (root === target) return true
    if (seen.has(root)) return false
    seen.add(root)
    if (Array.isArray(root)) {
        for (const item of root) {
            if (containsNode(item, target, seen)) return true
        }
        return false
    }
    for (const key of Object.keys(root)) {
        if (key === 'loc') continue
        if (containsNode(root[key], target, seen)) return true
    }
    return false
}

function visitPlanSteps(plans, planIndex, visit) {
    for (let i = 0; i < (plans || []).length; i++) {
        const plan = plans[i]
        const idx = planIndex === null ? i : planIndex
        for (const step of plan.chain || []) visit(step, idx)
        if (plan.then) visitPlanSteps(plan.then, idx, visit)
        for (const branch of plan.elif || []) visitPlanSteps(branch.then, idx, visit)
        if (plan.else) visitPlanSteps(plan.else, idx, visit)
    }
}

function collectReferencedPartNames(node, partNames, out, seen = new Set()) {
    if (!node || typeof node !== 'object' || seen.has(node)) return
    seen.add(node)
    if (Array.isArray(node)) {
        for (const item of node) collectReferencedPartNames(item, partNames, out, seen)
        return
    }
    if (node.type === 'Ident' && partNames.has(node.name)) {
        out.add(node.name)
        return
    }
    for (const key of Object.keys(node)) {
        if (key === 'loc') continue
        collectReferencedPartNames(node[key], partNames, out, seen)
    }
}

function collectUseCounts(node, partNames, counts, seen = new Set()) {
    if (!node || typeof node !== 'object' || seen.has(node)) return
    seen.add(node)
    if (Array.isArray(node)) {
        for (const item of node) collectUseCounts(item, partNames, counts, seen)
        return
    }
    if (node.type === 'PartDecl') return
    if (node.type === 'Use') {
        const targets = new Set()
        collectReferencedPartNames(node.target, partNames, targets)
        for (const name of targets) counts.set(name, (counts.get(name) || 0) + 1)
    }
    for (const key of Object.keys(node)) {
        if (key === 'loc') continue
        collectUseCounts(node[key], partNames, counts, seen)
    }
}

/**
 * The PartDecl in `compiled.parts` that contains `target`, or null.
 */
export function owningPart(compiled, target) {
    if (!target || !compiled?.parts?.length) return null
    for (const part of compiled.parts) {
        if (containsNode(part, target)) return part
    }
    return null
}

/**
 * Static instance count of `partName`, counted through every enclosing part
 * and through conditional (`maybe` / `if`) branches in the program source.
 */
export function partInstanceCount(compiled, partName) {
    const parts = compiled?.parts || []
    if (!parts.length) return 0
    const partNames = new Set(parts.map(p => p.name))
    if (!partNames.has(partName)) return 0

    const topCounts = new Map()
    const sources = (compiled.planOrder || compiled.plans || []).map(p => p?.source).filter(Boolean)
    collectUseCounts(sources, partNames, topCounts)

    const partCounts = new Map()
    for (const part of parts) {
        const counts = new Map()
        collectUseCounts(part.body, partNames, counts)
        partCounts.set(part.name, counts)
    }

    const memo = new Map()
    const countOf = (name, visiting) => {
        if (memo.has(name)) return memo.get(name)
        if (visiting.has(name)) return 0
        visiting.add(name)
        let total = topCounts.get(name) || 0
        for (const [outerName, innerCounts] of partCounts) {
            const direct = innerCounts.get(name) || 0
            if (direct > 0) total += direct * countOf(outerName, visiting)
        }
        visiting.delete(name)
        memo.set(name, total)
        return total
    }
    return countOf(partName, new Set())
}

// A random call or inherited seed written in a part body is shared by every
// instance of that part, counted through enclosing parts and branches.
function sharedByUses(compiled, origin) {
    const part = owningPart(compiled, origin)
    if (!part) return false
    if (partInstanceCount(compiled, part.name) > 1) return true
    const uses = new Set()
    visitPlanSteps(compiled.plans, null, (step, planIndex) => {
        const stepUseKey = step.partUseKey ?? null
        if (step.sourceCall === origin) uses.add(stepUseKey ?? '')
        for (const source of Object.values(step.randomSources || {})) {
            const found = []
            randomCalls(compiled, step, source, source, planIndex, found, new Set(), null, stepUseKey)
            for (const pair of found) {
                if (pair.origin === origin) uses.add(pair.useKey ?? stepUseKey ?? '')
            }
        }
        for (const [param, value] of Object.entries(step.args || {})) {
            if (ownProp(step.randomSources, param)) continue
            if (value && typeof value === 'object' && value._varRef) {
                const found = []
                randomCalls(compiled, step, { type: 'Ident', name: value._varRef }, null, planIndex, found, new Set(), null, stepUseKey)
                for (const pair of found) {
                    if (pair.origin === origin) uses.add(pair.useKey ?? stepUseKey ?? '')
                }
            }
        }
    })
    return uses.size > 1
}

/**
 * Pin a parameter: write into every random call its value depends on the
 * call-level `seed:` that reproduces its draw, so that the value stays
 * through reseeds and structural edits. An inherited seed becomes the
 * effect's own seed. Returns false when the parameter has nothing to pin.
 */
export function pinParameter(compiled, stepIndex, param) {
    const { step, pairs } = callsOf(compiled, stepIndex, param)
    if (pairs.length === 0) {
        if (!ownProp(step.inheritedSeeds, param)) return false
        const sourceCall = step.sourceCall
        if (sourceCall && sharedByUses(compiled, sourceCall)) {
            throw new Error(`'${param}' draws in a part that is used more than once; pin it at the use instead`)
        }
        delete step.inheritedSeeds[param]
        step.authoredSeeds = [...(step.authoredSeeds || []), param]
        // Pinned here, on this element: a save writes it where a let is called.
        step.pinnedSeeds = [...(step.pinnedSeeds || []), param]
        if (sourceCall) {
            sourceCall.kwargs = { ...(sourceCall.kwargs || {}), [param]: { type: 'Number', value: ownProp(step.args, param) } }
        }
        return true
    }
    for (const { origin } of pairs) {
        if (sharedByUses(compiled, origin)) {
            throw new Error(`'${param}' draws in a part that is used more than once; pin it at the use instead`)
        }
    }
    for (const { written, drawn, origin } of pairs) {
        if (written.kwargs?.seed !== undefined) continue
        if (drawn._draw === undefined) throw new Error(`'${param}' has a random call that has not drawn`)
        // Written both where the compiled step keeps it and in the source
        // statement, which the unparser writes for parts and maybes.
        for (const node of new Set([written, origin])) {
            node.kwargs = { ...(node.kwargs || {}), seed: { type: 'Number', value: pinSeed(drawn._draw) } }
        }
    }
    return true
}

/**
 * Unpin a parameter: remove the call-level `seed:` from the random calls its
 * value depends on, except calls that a parameter in `keep` (pairs of step
 * index and parameter, still pinned) also depends on.
 */
export function unpinParameter(compiled, stepIndex, param, keep = []) {
    const { pairs } = callsOf(compiled, stepIndex, param)
    const kept = new Set()
    for (const [index, name] of keep) {
        for (const { origin } of callsOf(compiled, index, name).pairs) kept.add(origin)
    }
    let changed = false
    for (const { written, origin } of pairs) {
        if (kept.has(origin)) continue
        for (const node of new Set([written, origin])) {
            if (node.kwargs?.seed === undefined) continue
            const rest = { ...node.kwargs }
            delete rest.seed
            if (Object.keys(rest).length) node.kwargs = rest
            else delete node.kwargs
            changed = true
        }
    }
    return changed
}

function isAutomationValue(value) {
    return !!(value && typeof value === 'object' && (
        value.type === 'Oscillator' ||
        value.type === 'Midi' ||
        value.type === 'Audio'
    ))
}

function normalizeAstValue(node) {
    if (!node || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map(normalizeAstValue)
    const out = {}
    for (const key of Object.keys(node).sort()) {
        if (key === 'loc' || key === '_origin' || key === '_draw' || key === '_varRef') continue
        out[key] = normalizeAstValue(node[key])
    }
    return out
}

function normalizeAutomation(value) {
    if (!value || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map(normalizeAutomation)
    const out = {}
    for (const key of Object.keys(value).sort()) {
        if (key === '_varRef' || key === 'loc' || key === '_origin' || key === '_draw') continue
        out[key] = key === '_ast' ? normalizeAstValue(value._ast) : normalizeAutomation(value[key])
    }
    return out
}

function summarizeSteps(steps, getEffect) {
    const out = []
    for (const step of steps || []) {
        if (!step || typeof step !== 'object') continue
        const args = step.args || {}
        const automations = []
        const subchains = []
        for (const key of Object.keys(args).sort()) {
            const val = args[key]
            // A vector with a bound component is an automation binding too:
            // a change to its binding needs a recompile, as a scalar's does.
            if (isAutomationValue(val) || (Array.isArray(val) && val.some(isAutomationValue))) {
                automations.push([key, normalizeAutomation(val)])
            } else if (val && typeof val === 'object' && val.type === 'subchain' && Array.isArray(val.steps)) {
                subchains.push([key, summarizeSteps(val.steps, getEffect)])
            }
        }
        const defines = []
        if (typeof getEffect === 'function' && !step.builtin) {
            const namespace = step.namespace?.resolved ?? step.namespace?.name ?? step.namespace?.namespace ?? null
            const effectDef = getEffect(step.op, namespace)
            if (effectDef?.globals) {
                for (const name of Object.keys(effectDef.globals).sort()) {
                    const spec = effectDef.globals[name]
                    if (!spec?.define) continue
                    const raw = Object.prototype.hasOwnProperty.call(args, name) && args[name] !== undefined
                        ? args[name]
                        : spec.default
                    defines.push([name, normalizeAutomation(raw)])
                }
            }
        }
        const entry = {
            op: step.op,
            builtin: step.builtin === true,
            id: args._id ?? null,
            skip: args._skip === true,
            defines,
            automations,
            subchains,
        }
        if (step.builtin) {
            entry.tex = args.tex ?? null
            entry.tex3d = args.tex3d ?? null
            entry.geo = args.geo ?? null
        }
        if (step.op === '_scene.scene' && args._ast !== undefined) {
            entry.scene = normalizeAstValue(args._ast)
        }
        out.push(entry)
    }
    return out
}

function summarizeActivePlans(plans, getEffect) {
    const out = []
    for (const plan of plans || []) {
        if (!plan || typeof plan !== 'object') continue
        if (plan.type === 'Branch') {
            const reachable = []
            const arms = [
                [plan.cond, plan.then],
                ...(plan.elif || []).map(branch => [branch.cond, branch.then]),
                [true, plan.else],
            ]
            for (const [cond, body] of arms) {
                if (cond === false) continue
                reachable.push(summarizeActivePlans(body, getEffect))
                if (cond === true) break
            }
            out.push({ type: 'Branch', active: reachable })
            continue
        }
        if (Array.isArray(plan.chain)) {
            out.push({
                write: plan.write ?? null,
                write3d: plan.write3d ?? null,
                chain: summarizeSteps(plan.chain, getEffect),
            })
        }
    }
    return out
}

/**
 * Canonical signature of compile-time structure, control-flow/part decisions,
 * compile-time define values, and automation bindings on a compiled program.
 * Changes between two compiled programs indicate that a pipeline recompile is
 * required even when top-level effect names and scalar uniforms stay the same.
 */
export function compiledRecompileKey(compiled, { getEffect } = {}) {
    if (!compiled || typeof compiled !== 'object') return null
    return JSON.stringify({
        decisions: compiled.compileDecisions ?? [],
        render: compiled.render ?? null,
        gamut: compiled.gamut ?? null,
        shaders: compiled.shaders ?? null,
        cameraStatement: compiled.cameraStatement?.call
            ? normalizeAstValue(compiled.cameraStatement.call)
            : (compiled.cameraStatement ? normalizeAstValue(compiled.cameraStatement) : null),
        plans: summarizeActivePlans(compiled.plans, getEffect),
    })
}
