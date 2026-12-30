/**
 * Seed edits on a compiled program: the program seed, the binding of a
 * parameter, and pins. Each edit changes the compiled program in place; the
 * caller unparses it to get the new source.
 *
 * A step is addressed as ProgramState addresses it: by its index among the
 * steps of the program's top-level chains, in order.
 */
import { pinSeed } from './draws.js'

const ARRAY_SORT = Array.prototype.sort
const MAP_HAS = Map.prototype.has
const MAP_GET = Map.prototype.get
const MAP_SET = Map.prototype.set
const MAP_ENTRIES = Map.prototype.entries
const SET_HAS = Set.prototype.has
const SET_ADD = Set.prototype.add
const SET_DELETE = Set.prototype.delete
const SET_VALUES = Set.prototype.values
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get
const WEAK_MAP_GET = WeakMap.prototype.get
const WEAK_MAP_SET = WeakMap.prototype.set

function formatValue(value) {
    if (typeof value === 'string') return value
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable]'
        }
    }
}

function defineOwnDataProp(obj, key, value) {
    Object.defineProperty(obj, key, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

function safeArrayLength(value, read) {
    if (!Array.isArray(value)) return 0
    const length = read ? read(value, 'length') : value.length
    return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : 0
}

function appendOwnArrayItem(list, item) {
    defineOwnDataProp(list, list.length, item)
}

function* ownArrayItems(array) {
    const count = safeArrayLength(array)
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(array, i)) yield array[i]
    }
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
    if (!isRecord(obj) || (typeof key !== 'string' && typeof key !== 'symbol')) return undefined
    return Object.hasOwn(obj, key) ? obj[key] : undefined
}

/** The step at a top-level index, and its plan's index. */
export function stepAt(compiled, stepIndex) {
    let index = 0
    const rawPlans = ownProp(compiled, 'plans')
    const plans = Array.isArray(rawPlans) ? rawPlans : []
    for (let planIndex = 0, count = safeArrayLength(plans); planIndex < count; planIndex++) {
        if (!Object.hasOwn(plans, planIndex)) continue
        const plan = plans[planIndex]
        const chain = ownProp(plan, 'chain')
        if (!Array.isArray(chain)) continue
        for (let stepPos = 0, count = safeArrayLength(chain); stepPos < count; stepPos++) {
            if (!Object.hasOwn(chain, stepPos)) continue
            const step = chain[stepPos]
            if (!isRecord(step)) continue
            if (index === stepIndex) return { step, planIndex }
            index++
        }
    }
    return null
}

/** Set or remove the program seed. */
export function setProgramSeed(compiled, seed) {
    if (seed !== null && seed !== undefined) {
        if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
            throw new RangeError(`A seed is a whole number from 0 to 4294967295, got ${formatValue(seed)}`)
        }
    }
    if (!isRecord(compiled)) return
    if (seed === null || seed === undefined) {
        delete compiled.seed
        return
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
    const source = ownProp(ownProp(step, 'randomSources'), param)
    if (source) {
        const sourceType = ownProp(source, 'type')
        const sourceName = ownProp(source, 'name')
        if (sourceType === 'Ident' && letBindingFor(compiled, step, sourceName, planIndex)) {
            return { kind: 'random', let: sourceName, source }
        }
        return { kind: 'random', source }
    }
    const value = ownProp(ownProp(step, 'args'), param)
    const varRef = ownProp(value, '_varRef')
    if (varRef && letBindingFor(compiled, step, varRef, planIndex)) {
        return { kind: 'random', let: varRef }
    }
    if (ownProp(ownProp(step, 'inheritedSeeds'), param)) return { kind: 'inherited-seed' }
    return null
}

// The top-level `let` of a name that a plan reads: the last one declared
// before the plan. Only random lets have a source.
function letFor(compiled, name, planIndex) {
    if (!isRecord(compiled)) return null
    let found = null
    const rawVars = ownProp(compiled, 'vars')
    const vars = Array.isArray(rawVars) ? rawVars : []
    for (let i = 0, count = safeArrayLength(vars); i < count; i++) {
        if (!Object.hasOwn(vars, i)) continue
        const v = vars[i]
        if (!isRecord(v)) continue
        if (ownProp(v, 'name') === name && (ownProp(v, 'planIndex') ?? 0) <= planIndex) found = v
    }
    const letSources = ownProp(compiled, 'letSources')
    if (!found || !(letSources instanceof Map) || !MAP_HAS.call(letSources, found)) return null
    return { decl: found, written: ownProp(found, 'expr'), drawn: MAP_GET.call(letSources, found), useKey: null, scope: null }
}

// The random `let` binding visible to `step` (or to an enclosing let's `scope`),
// preserving part-local and block-local shadowing.
function letBindingFor(compiled, step, name, planIndex, scope = null) {
    if (scope instanceof Map) return MAP_GET.call(scope, name) || null
    if (step && Object.hasOwn(step, 'letBindings')) {
        const bindings = step.letBindings
        return bindings instanceof Map ? (MAP_GET.call(bindings, name) || null) : null
    }
    return letFor(compiled, name, planIndex)
}

// Pairs of (node to write, node that drew) for every random call a value
// depends on: the calls written in it, and those of the random lets it reads.
function randomCalls(compiled, read, step, written, drawn, planIndex, pairs, seenLets, scope = null, useKey = null, seenNodes = new Set()) {
    if (!written || typeof written !== 'object' || ArrayBuffer.isView(written) || SET_HAS.call(seenNodes, written)) return
    SET_ADD.call(seenNodes, written)
    if (Array.isArray(written)) {
        for (let i = 0, count = safeArrayLength(written); i < count; i++) {
            if (!Object.hasOwn(written, i)) continue
            const item = written[i]
            const drawnItem = written === drawn ? item : Array.isArray(drawn) && Object.hasOwn(drawn, i) ? drawn[i] : undefined
            randomCalls(compiled, read, step, item, drawnItem, planIndex, pairs, seenLets, scope, useKey, seenNodes)
        }
        return
    }
    const writtenType = read(written, 'type')
    const drawnVarRef = read(drawn, '_varRef')
    const letName = writtenType === 'Ident' ? read(written, 'name') : drawnVarRef
    if (letName && (writtenType === 'Ident' || drawnVarRef)) {
        const binding = letBindingFor(compiled, step, letName, planIndex, scope)
        if (binding && !SET_HAS.call(seenLets, binding)) {
            SET_ADD.call(seenLets, binding)
            randomCalls(compiled, read, step, binding.written, binding.drawn, planIndex, pairs, seenLets, binding.scope, binding.useKey, seenNodes)
        }
        if (writtenType === 'Ident') return
    }
    if (writtenType === 'Random') {
        appendOwnArrayItem(pairs, { written, drawn: drawn || written, origin: read(written, '_origin') || written, useKey })
    }
    for (const key of ownArrayItems(Object.keys(written))) {
        if (key === 'loc' || key === '_varRef' || !Object.hasOwn(written, key)) continue
        const child = read(written, key)
        const drawnChild = Array.isArray(drawn)
            ? (Object.hasOwn(drawn, key) ? drawn[key] : undefined)
            : read(drawn, key)
        if (child && typeof child === 'object') randomCalls(compiled, read, step, child, drawnChild, planIndex, pairs, seenLets, scope, useKey, seenNodes)
    }
}

function stepCallsOf(compiled, read, step, planIndex, param) {
    const pairs = []
    const stepUseKey = read(step, 'partUseKey') ?? null
    const source = read(read(step, 'randomSources'), param)
    if (source) {
        randomCalls(compiled, read, step, source, source, planIndex, pairs, new Set(), null, stepUseKey)
    } else {
        const value = read(read(step, 'args'), param)
        const varRef = read(value, '_varRef')
        if (varRef) {
            randomCalls(compiled, read, step, { type: 'Ident', name: varRef }, null, planIndex, pairs, new Set(), null, stepUseKey)
        }
    }
    return pairs
}

function callsOf(compiled, read, stepIndex, param) {
    const found = stepAt(compiled, stepIndex)
    if (!found) throw new RangeError(`No step ${formatValue(stepIndex)}`)
    const { step, planIndex } = found
    return { step, pairs: stepCallsOf(compiled, read, step, planIndex, param) }
}

function containsNode(root, target, seen = new Set()) {
    if (!root || typeof root !== 'object' || ArrayBuffer.isView(root)) return false
    if (root === target) return true
    if (SET_HAS.call(seen, root)) return false
    SET_ADD.call(seen, root)
    if (Array.isArray(root)) {
        for (let i = 0, count = safeArrayLength(root); i < count; i++) {
            if (!Object.hasOwn(root, i)) continue
            if (containsNode(root[i], target, seen)) return true
        }
        return false
    }
    for (const key of ownArrayItems(Object.keys(root))) {
        if (key === 'loc' || !Object.hasOwn(root, key)) continue
        if (containsNode(root[key], target, seen)) return true
    }
    return false
}

export function visitPlanSteps(plans, planIndex, visit, seen = new Set(), visitBranch, visitReturn) {
    if (!Array.isArray(plans) || SET_HAS.call(seen, plans)) return
    SET_ADD.call(seen, plans)
    const planCount = safeArrayLength(plans)
    for (let i = 0; i < planCount; i++) {
        if (!Object.hasOwn(plans, i)) continue
        const plan = plans[i]
        if (!isRecord(plan) || SET_HAS.call(seen, plan)) continue
        SET_ADD.call(seen, plan)
        const idx = planIndex === null ? i : planIndex
        const chain = ownProp(plan, 'chain')
        if (Array.isArray(chain)) {
            const stepCount = safeArrayLength(chain)
            for (let j = 0; j < stepCount; j++) {
                if (!Object.hasOwn(chain, j)) continue
                const step = chain[j]
                if (isRecord(step)) visit(step, idx)
            }
        }
        const thenPlans = ownProp(plan, 'then')
        if (visitReturn && !thenPlans && ownProp(plan, 'type') === 'Return') visitReturn(plan)
        if (thenPlans) {
            if (visitBranch && ownProp(plan, 'type') === 'Branch') visitBranch(plan)
            visitPlanSteps(thenPlans, idx, visit, seen, visitBranch, visitReturn)
        }
        const elifPlans = ownProp(plan, 'elif')
        if (Array.isArray(elifPlans)) {
            const branchCount = safeArrayLength(elifPlans)
            for (let j = 0; j < branchCount; j++) {
                if (!Object.hasOwn(elifPlans, j)) continue
                const branch = elifPlans[j]
                if (isRecord(branch)) visitPlanSteps(ownProp(branch, 'then'), idx, visit, seen, visitBranch, visitReturn)
            }
        }
        const elsePlans = ownProp(plan, 'else')
        if (elsePlans) visitPlanSteps(elsePlans, idx, visit, seen, visitBranch, visitReturn)
    }
}

function collectReferencedPartNames(node, partNames, out, seen = new Set()) {
    if (!node || typeof node !== 'object' || ArrayBuffer.isView(node) || SET_HAS.call(seen, node)) return
    SET_ADD.call(seen, node)
    if (Array.isArray(node)) {
        for (let i = 0, count = safeArrayLength(node); i < count; i++) {
            if (Object.hasOwn(node, i)) collectReferencedPartNames(node[i], partNames, out, seen)
        }
        return
    }
    const nodeType = ownProp(node, 'type')
    const nodeName = nodeType === 'Ident' ? ownProp(node, 'name') : undefined
    if (nodeType === 'Ident' && SET_HAS.call(partNames, nodeName)) {
        SET_ADD.call(out, nodeName)
        return
    }
    for (const key of ownArrayItems(Object.keys(node))) {
        if (key === 'loc' || !Object.hasOwn(node, key)) continue
        const child = key === 'type' ? nodeType : key === 'name' && nodeType === 'Ident' ? nodeName : node[key]
        collectReferencedPartNames(child, partNames, out, seen)
    }
}

function collectUseCounts(node, partNames, counts, seen = new Set()) {
    if (!node || typeof node !== 'object' || ArrayBuffer.isView(node) || SET_HAS.call(seen, node)) return
    SET_ADD.call(seen, node)
    if (Array.isArray(node)) {
        for (let i = 0, count = safeArrayLength(node); i < count; i++) {
            if (Object.hasOwn(node, i)) collectUseCounts(node[i], partNames, counts, seen)
        }
        return
    }
    const nodeType = ownProp(node, 'type')
    if (nodeType === 'PartDecl') return
    const target = nodeType === 'Use' ? ownProp(node, 'target') : undefined
    if (nodeType === 'Use') {
        const targets = new Set()
        collectReferencedPartNames(target, partNames, targets)
        for (const name of SET_VALUES.call(targets)) MAP_SET.call(counts, name, (MAP_GET.call(counts, name) || 0) + 1)
    }
    for (const key of ownArrayItems(Object.keys(node))) {
        if (key === 'loc' || !Object.hasOwn(node, key)) continue
        const child = key === 'type' ? nodeType : key === 'target' && nodeType === 'Use' ? target : node[key]
        collectUseCounts(child, partNames, counts, seen)
    }
}

/**
 * The PartDecl in `compiled.parts` that contains `target`, or null.
 */
export function owningPart(compiled, target) {
    const parts = ownProp(compiled, 'parts')
    if (!target || !Array.isArray(parts)) return null
    for (let i = 0, count = safeArrayLength(parts); i < count; i++) {
        if (!Object.hasOwn(parts, i)) continue
        const part = parts[i]
        if (!isRecord(part)) continue
        if (containsNode(part, target)) return part
    }
    return null
}

/**
 * Static instance count of `partName`, counted through every enclosing part
 * and through conditional (`maybe` / `if`) branches in the program source.
 */
export function partInstanceCount(compiled, partName) {
    const maybeParts = ownProp(compiled, 'parts')
    const rawParts = Array.isArray(maybeParts) ? maybeParts : []
    const parts = []
    const partCount = safeArrayLength(rawParts)
    for (let i = 0; i < partCount; i++) {
        if (!Object.hasOwn(rawParts, i)) continue
        const p = rawParts[i]
        const name = ownProp(p, 'name')
        if (typeof name === 'string') appendOwnArrayItem(parts, { name, part: p })
    }
    if (!parts.length) return 0
    const partNames = new Set()
    for (const part of ownArrayItems(parts)) SET_ADD.call(partNames, part.name)
    if (!SET_HAS.call(partNames, partName)) return 0

    const topCounts = new Map()
    const planOrder = ownProp(compiled, 'planOrder')
    const plans = ownProp(compiled, 'plans')
    const planList = Array.isArray(planOrder)
        ? planOrder
        : (Array.isArray(plans) ? plans : [])
    const sources = []
    for (let i = 0, count = safeArrayLength(planList); i < count; i++) {
        if (!Object.hasOwn(planList, i)) continue
        const src = ownProp(planList[i], 'source')
        if (src) appendOwnArrayItem(sources, src)
    }
    collectUseCounts(sources, partNames, topCounts)

    const partCounts = new Map()
    for (const { name, part } of ownArrayItems(parts)) {
        const counts = new Map()
        collectUseCounts(ownProp(part, 'body'), partNames, counts)
        MAP_SET.call(partCounts, name, counts)
    }

    const memo = new Map()
    const countOf = (name, visiting) => {
        if (MAP_HAS.call(memo, name)) return MAP_GET.call(memo, name)
        if (SET_HAS.call(visiting, name)) return 0
        SET_ADD.call(visiting, name)
        let total = MAP_GET.call(topCounts, name) || 0
        for (const { 0: outerName, 1: innerCounts } of MAP_ENTRIES.call(partCounts)) {
            const direct = MAP_GET.call(innerCounts, name) || 0
            if (direct > 0) total += direct * countOf(outerName, visiting)
        }
        SET_DELETE.call(visiting, name)
        MAP_SET.call(memo, name, total)
        return total
    }
    return countOf(partName, new Set())
}

// A random call or inherited seed written in a part body is shared by every
// instance of that part, counted through enclosing parts and branches.
function sharedByUses(compiled, read, origin) {
    const part = owningPart(compiled, origin)
    if (!part) return false
    if (partInstanceCount(compiled, read(part, 'name')) > 1) return true
    const uses = new Set()
    visitPlanSteps(read(compiled, 'plans'), null, (step, planIndex) => {
        const stepUseKey = read(step, 'partUseKey') ?? null
        if (read(step, 'sourceCall') === origin) SET_ADD.call(uses, stepUseKey ?? '')
        const randomSources = read(step, 'randomSources')
        const stepArgs = read(step, 'args')
        for (const param of ownArrayItems(Object.keys(isRecord(randomSources) ? randomSources : {}))) {
            const source = read(randomSources, param)
            const found = []
            randomCalls(compiled, read, step, source, source, planIndex, found, new Set(), null, stepUseKey)
            for (const pair of ownArrayItems(found)) {
                if (pair.origin === origin) SET_ADD.call(uses, pair.useKey ?? stepUseKey ?? '')
            }
        }
        for (const param of ownArrayItems(Object.keys(isRecord(stepArgs) ? stepArgs : {}))) {
            if (read(randomSources, param)) continue
            const value = read(stepArgs, param)
            const varRef = read(value, '_varRef')
            if (varRef) {
                const found = []
                randomCalls(compiled, read, step, { type: 'Ident', name: varRef }, null, planIndex, found, new Set(), null, stepUseKey)
                for (const pair of ownArrayItems(found)) {
                    if (pair.origin === origin) SET_ADD.call(uses, pair.useKey ?? stepUseKey ?? '')
                }
            }
        }
    })
    return SET_SIZE.call(uses) > 1
}

function* seedNodes(written, origin) {
    yield written
    if (origin !== written) yield origin
}

function copyKwargs(kwargs, read, omit) {
    const copy = {}
    if (!isRecord(kwargs)) return copy
    for (const key of ownArrayItems(Reflect.ownKeys(kwargs))) {
        if (key === omit || !Object.prototype.propertyIsEnumerable.call(kwargs, key)) continue
        defineOwnDataProp(copy, key, read(kwargs, key))
    }
    return copy
}

/**
 * Pin a parameter: write into every random call its value depends on the
 * call-level `seed:` that reproduces its draw, so that the value stays
 * through reseeds and structural edits. An inherited seed becomes the
 * effect's own seed. Returns false when the parameter has nothing to pin.
 */
export function pinParameter(compiled, stepIndex, param) {
    const read = stepReader()
    const { step, pairs } = callsOf(compiled, read, stepIndex, param)
    if (pairs.length === 0) {
        const inheritedSeeds = read(step, 'inheritedSeeds')
        if (!read(inheritedSeeds, param)) return false
        const sourceCall = read(step, 'sourceCall')
        if (sourceCall && sharedByUses(compiled, read, sourceCall)) {
            throw new Error(`'${formatValue(param)}' draws in a part that is used more than once; pin it at the use instead`)
        }
        delete inheritedSeeds[param]
        const withParam = (arr) => {
            const out = []
            if (Array.isArray(arr)) {
                for (let i = 0, count = safeArrayLength(arr); i < count; i++) {
                    if (Object.hasOwn(arr, i)) appendOwnArrayItem(out, arr[i])
                }
            }
            appendOwnArrayItem(out, param)
            return out
        }
        const authoredSeeds = read(step, 'authoredSeeds')
        const pinnedSeeds = read(step, 'pinnedSeeds')
        step.authoredSeeds = withParam(authoredSeeds)
        // Pinned here, on this element: a save writes it where a let is called.
        step.pinnedSeeds = withParam(pinnedSeeds)
        if (isRecord(sourceCall)) {
            const rawKwargs = read(sourceCall, 'kwargs')
            const kwargs = copyKwargs(rawKwargs, read, param)
            defineOwnDataProp(kwargs, param, { type: 'Number', value: read(read(step, 'args'), param) })
            sourceCall.kwargs = kwargs
        }
        return true
    }
    for (const { origin } of ownArrayItems(pairs)) {
        if (sharedByUses(compiled, read, origin)) {
            throw new Error(`'${formatValue(param)}' draws in a part that is used more than once; pin it at the use instead`)
        }
    }
    // Validate and compute every pin seed before mutating any AST node so a
    // failed pin leaves the compiled program untouched.
    const updates = []
    for (const { written, drawn, origin } of ownArrayItems(pairs)) {
        if (read(read(written, 'kwargs'), 'seed') !== undefined) continue
        const draw = read(drawn, '_draw')
        if (draw === undefined) throw new Error(`'${formatValue(param)}' has a random call that has not drawn`)
        appendOwnArrayItem(updates, { written, origin, seed: pinSeed(draw) })
    }
    for (const { written, origin, seed } of ownArrayItems(updates)) {
        // Written both where the compiled step keeps it and in the source
        // statement, which the unparser writes for parts and maybes.
        for (const node of seedNodes(written, origin)) {
            if (!isRecord(node)) continue
            const rawKwargs = read(node, 'kwargs')
            const kwargs = copyKwargs(rawKwargs, read, 'seed')
            defineOwnDataProp(kwargs, 'seed', { type: 'Number', value: seed })
            node.kwargs = kwargs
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
    const read = stepReader()
    const { pairs } = callsOf(compiled, read, stepIndex, param)
    const kept = new Set()
    const recordKeepEntry = (entry) => {
        if (safeArrayLength(entry) < 2) return
        if (!Object.hasOwn(entry, 0)) return
        const index = entry[0]
        if (!Object.hasOwn(entry, 1)) return
        const name = entry[1]
        for (const { origin } of ownArrayItems(callsOf(compiled, read, index, name).pairs)) SET_ADD.call(kept, origin)
    }
    if (Array.isArray(keep)) {
        for (let i = 0, count = safeArrayLength(keep); i < count; i++) {
            if (!Object.hasOwn(keep, i)) continue
            recordKeepEntry(keep[i])
        }
    } else if (keep != null && typeof keep !== 'string') {
        const prototype = Object.hasOwn(keep, Symbol.iterator) ? null : Object.getPrototypeOf(keep)
        const iterator = prototype === Set.prototype ? SET_VALUES
            : prototype === Map.prototype ? MAP_ENTRIES : keep[Symbol.iterator]
        if (typeof iterator === 'function') {
            const entries = { [Symbol.iterator]: () => Reflect.apply(iterator, keep, []) }
            for (const entry of entries) recordKeepEntry(entry)
        }
    }
    let changed = false
    for (const { written, origin } of ownArrayItems(pairs)) {
        if (SET_HAS.call(kept, origin)) continue
        for (const node of seedNodes(written, origin)) {
            const kwargs = read(node, 'kwargs')
            if (!isRecord(node) || read(kwargs, 'seed') === undefined) continue
            const rest = copyKwargs(kwargs, read, 'seed')
            if (Reflect.ownKeys(rest).length) node.kwargs = rest
            else delete node.kwargs
            changed = true
        }
    }
    return changed
}

// Share reads across traversal and editing, or detection and normalization.
// Each operation has its own cache so later edits see the latest values.
function stepReader(allowArrays = false) {
    const values = new WeakMap()
    return (obj, key) => {
        if (!obj || typeof obj !== 'object' || ArrayBuffer.isView(obj)) return undefined
        if (!allowArrays && (Array.isArray(obj) || (typeof key !== 'string' && typeof key !== 'symbol'))) return undefined
        let fields = WEAK_MAP_GET.call(values, obj)
        if (!fields) {
            fields = new Map()
            WEAK_MAP_SET.call(values, obj, fields)
        }
        if (!MAP_HAS.call(fields, key)) MAP_SET.call(fields, key, Object.hasOwn(obj, key) ? obj[key] : undefined)
        return MAP_GET.call(fields, key)
    }
}

function isAutomationType(type) {
    return type === 'Oscillator' || type === 'Midi' || type === 'Audio'
}

function hasOwnAutomation(arr, read) {
    if (!Array.isArray(arr)) return false
    const count = safeArrayLength(arr, read)
    for (let i = 0; i < count; i++) {
        if (isAutomationType(read(read(arr, i), 'type'))) return true
    }
    return false
}

function normalizeAstValue(node, active = new Set()) {
    if (!node || typeof node !== 'object') return node
    if (SET_HAS.call(active, node)) return '[Circular]'
    SET_ADD.call(active, node)
    try {
        if (Array.isArray(node)) {
            const out = []
            for (let i = 0, count = safeArrayLength(node); i < count; i++) {
                appendOwnArrayItem(out, Object.hasOwn(node, i) ? normalizeAstValue(node[i], active) : null)
            }
            return out
        }
        const out = {}
        for (const key of ownArrayItems(ARRAY_SORT.call(Object.keys(node)))) {
            if (key === 'loc' || key === '_origin' || key === '_draw' || key === '_varRef') continue
            if (Object.hasOwn(node, key)) defineOwnDataProp(out, key, normalizeAstValue(node[key], active))
        }
        return out
    } finally {
        SET_DELETE.call(active, node)
    }
}

function normalizeAutomation(value, read, active = new Set()) {
    if (!value || typeof value !== 'object') return value
    if (SET_HAS.call(active, value)) return '[Circular]'
    SET_ADD.call(active, value)
    try {
        if (Array.isArray(value)) {
            const out = []
            const count = safeArrayLength(value, read)
            for (let i = 0; i < count; i++) {
                appendOwnArrayItem(out, normalizeAutomation(read(value, i), read, active))
            }
            return out
        }
        const out = {}
        for (const key of ownArrayItems(ARRAY_SORT.call(Object.keys(value)))) {
            if (key === '_varRef' || key === 'loc' || key === '_origin' || key === '_draw') continue
            const field = read(value, key)
            defineOwnDataProp(out, key, key === '_ast'
                ? normalizeAstValue(field, active)
                : normalizeAutomation(field, read, active))
        }
        return out
    } finally {
        SET_DELETE.call(active, value)
    }
}

function summarizeSteps(steps, getEffect, active = new Set()) {
    if (!Array.isArray(steps) || SET_HAS.call(active, steps)) return []
    SET_ADD.call(active, steps)
    const out = []
    try {
        for (let stepIdx = 0, count = safeArrayLength(steps); stepIdx < count; stepIdx++) {
            if (!Object.hasOwn(steps, stepIdx)) continue
            const step = steps[stepIdx]
            if (!isRecord(step) || SET_HAS.call(active, step)) continue
            SET_ADD.call(active, step)
            try {
                const rawArgs = ownProp(step, 'args')
                const args = isRecord(rawArgs) ? rawArgs : {}
                const read = stepReader(true)
                const automations = []
                const subchains = []
                for (const key of ownArrayItems(ARRAY_SORT.call(Object.keys(args)))) {
                    const val = read(args, key)
                    const type = read(val, 'type')
                    // A vector with a bound component is an automation binding too:
                    // a change to its binding needs a recompile, as a scalar's does.
                    if (isAutomationType(type) || hasOwnAutomation(val, read)) {
                        appendOwnArrayItem(automations, [key, normalizeAutomation(val, read)])
                    } else if (type === 'subchain' && !Array.isArray(val)) {
                        const nested = read(val, 'steps')
                        if (Array.isArray(nested)) appendOwnArrayItem(subchains, [key, summarizeSteps(nested, getEffect, active)])
                    }
                }
                const stepOp = ownProp(step, 'op')
                const stepBuiltin = ownProp(step, 'builtin') === true
                const defines = []
                if (typeof getEffect === 'function' && !stepBuiltin && !(typeof stepOp === 'string' && stepOp.startsWith('_'))) {
                    const stepNs = ownProp(step, 'namespace')
                    const namespace = ownProp(stepNs, 'resolved') ?? ownProp(stepNs, 'name') ?? ownProp(stepNs, 'namespace') ?? null
                    const effectDef = getEffect(stepOp, namespace)
                    const effectGlobals = ownProp(effectDef, 'globals')
                    if (isRecord(effectGlobals)) {
                        for (const name of ownArrayItems(ARRAY_SORT.call(Object.keys(effectGlobals)))) {
                            const spec = ownProp(effectGlobals, name)
                            if (!ownProp(spec, 'define')) continue
                            const arg = read(args, name)
                            const raw = arg === undefined ? ownProp(spec, 'default') : arg
                            appendOwnArrayItem(defines, [name, normalizeAutomation(raw, read)])
                        }
                    }
                }
                const entry = {
                    op: stepOp,
                    builtin: stepBuiltin,
                    id: read(args, '_id') ?? null,
                    skip: read(args, '_skip') === true,
                    defines,
                    automations,
                    subchains,
                }
                if (stepBuiltin) {
                    entry.tex = read(args, 'tex') ?? null
                    entry.tex3d = read(args, 'tex3d') ?? null
                    entry.geo = read(args, 'geo') ?? null
                }
                const sceneAst = read(args, '_ast')
                if (stepOp === '_scene.scene' && sceneAst !== undefined) {
                    entry.scene = normalizeAstValue(sceneAst)
                }
                appendOwnArrayItem(out, entry)
            } finally {
                SET_DELETE.call(active, step)
            }
        }
        return out
    } finally {
        SET_DELETE.call(active, steps)
    }
}

function summarizeActivePlans(plans, getEffect, active = new Set()) {
    if (!Array.isArray(plans) || SET_HAS.call(active, plans)) return []
    SET_ADD.call(active, plans)
    const out = []
    try {
        for (let planIdx = 0, count = safeArrayLength(plans); planIdx < count; planIdx++) {
            if (!Object.hasOwn(plans, planIdx)) continue
            const plan = plans[planIdx]
            if (!isRecord(plan) || SET_HAS.call(active, plan)) continue
            SET_ADD.call(active, plan)
            try {
                if (ownProp(plan, 'type') === 'Branch') {
                    const reachable = []
                    const elifArms = []
                    const planElif = ownProp(plan, 'elif')
                    if (Array.isArray(planElif)) {
                        for (let i = 0, count = safeArrayLength(planElif); i < count; i++) {
                            if (!Object.hasOwn(planElif, i)) continue
                            const branch = planElif[i]
                            if (isRecord(branch)) {
                                appendOwnArrayItem(elifArms, [ownProp(branch, 'cond'), ownProp(branch, 'then')])
                            }
                        }
                    }
                    const arms = [
                        [ownProp(plan, 'cond'), ownProp(plan, 'then')],
                        ...ownArrayItems(elifArms),
                        [true, ownProp(plan, 'else')],
                    ]
                    for (const { 0: cond, 1: body } of ownArrayItems(arms)) {
                        if (cond === false) continue
                        appendOwnArrayItem(reachable, summarizeActivePlans(body, getEffect, active))
                        if (cond === true) break
                    }
                    appendOwnArrayItem(out, { type: 'Branch', active: reachable })
                    continue
                }
                const planChain = ownProp(plan, 'chain')
                if (Array.isArray(planChain)) {
                    appendOwnArrayItem(out, {
                        write: ownProp(plan, 'write') ?? null,
                        write3d: ownProp(plan, 'write3d') ?? null,
                        chain: summarizeSteps(planChain, getEffect, active),
                    })
                }
            } finally {
                SET_DELETE.call(active, plan)
            }
        }
        return out
    } finally {
        SET_DELETE.call(active, plans)
    }
}

const MAX_TO_JSON_DEPTH = 32

function sanitizeForKey(value, active = new Set(), toJsonDepth = 0) {
    if (typeof value === 'bigint') return { $bigint: value.toString() }
    if (!value || typeof value !== 'object') return value
    if (SET_HAS.call(active, value)) return '[Circular]'
    SET_ADD.call(active, value)
    try {
        let target = value
        let toJSON
        try {
            toJSON = value.toJSON
            if (typeof toJSON === 'function') {
                if (toJsonDepth >= MAX_TO_JSON_DEPTH) return '[Circular]'
                target = Reflect.apply(toJSON, value, [])
            }
        } catch {
            return '[Unserializable]'
        }
        if (target !== value) return sanitizeForKey(target, active, toJsonDepth + 1)
        if (Array.isArray(target)) {
            const arr = []
            for (let i = 0, count = safeArrayLength(target); i < count; i++) {
                appendOwnArrayItem(arr, Object.hasOwn(target, i) ? sanitizeForKey(target[i], active, toJsonDepth) : null)
            }
            return arr
        }
        let keys
        try {
            keys = Object.keys(target)
        } catch {
            return '[Unserializable]'
        }
        const out = {}
        for (const key of ownArrayItems(keys)) {
            let prop
            try {
                if (!Object.hasOwn(target, key)) continue
                prop = key === 'toJSON' ? toJSON : target[key]
            } catch {
                defineOwnDataProp(out, key, '[Unserializable]')
                continue
            }
            defineOwnDataProp(out, key, sanitizeForKey(prop, active, toJsonDepth))
        }
        return out
    } finally {
        SET_DELETE.call(active, value)
    }
}

/**
 * Canonical signature of compile-time structure, control-flow/part decisions,
 * compile-time define values, and automation bindings on a compiled program.
 * Changes between two compiled programs indicate that a pipeline recompile is
 * required even when top-level effect names and scalar uniforms stay the same.
 */
export function compiledRecompileKey(compiled, options = {}) {
    if (!isRecord(compiled)) return null
    const getEffect = ownProp(options, 'getEffect')
    const cameraStatement = ownProp(compiled, 'cameraStatement')
    const cameraCall = ownProp(cameraStatement, 'call')
    return JSON.stringify(sanitizeForKey({
        decisions: ownProp(compiled, 'compileDecisions') ?? [],
        render: ownProp(compiled, 'render') ?? null,
        gamut: ownProp(compiled, 'gamut') ?? null,
        shaders: ownProp(compiled, 'shaders') ?? null,
        cameraStatement: cameraCall
            ? normalizeAstValue(cameraCall)
            : (cameraStatement ? normalizeAstValue(cameraStatement) : null),
        plans: summarizeActivePlans(ownProp(compiled, 'plans'), getEffect),
    }))
}
