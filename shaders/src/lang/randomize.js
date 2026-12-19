/**
 * Resolution of the language's random constructs.
 *
 * The validator calls resolveRandom on a value that contains a random call.
 * It returns the value with every random call, and the arithmetic around
 * them, replaced by a literal node. Each call draws from the seed of its
 * scope and from a key: the key of the place the value is written, extended
 * by the call's path inside the value. The source keeps the calls; only the
 * compiled program holds the results.
 */
import {
    PIN_KEY,
    chanceFrom,
    drawU32,
    joinKey,
    pathSegment,
    pickIndex,
    randColorFrom,
    randFrom,
    randIntFrom
} from './draws.js'

/** The names a random call can have. They are not keywords. */
export const RANDOM_FUNCTIONS = new Set(['rand', 'randInt', 'pick', 'chance', 'randColor', 'choices'])

/** Arguments by position and name, for the calls with a fixed signature. */
const SIGNATURES = Object.freeze(Object.assign(Object.create(null), {
    rand: ['min', 'max'],
    randInt: ['min', 'max'],
    chance: ['p'],
    randColor: ['h', 's', 'v']
}))

/** Automation nodes keep their arguments as fields of these names. */
const AUTOMATION_ARGUMENTS = Object.freeze(Object.assign(Object.create(null), {
    Oscillator: { oscType: 'type', min: 'min', max: 'max', speed: 'speed', offset: 'offset', seed: 'seed' },
    Midi: { channel: 'channel', mode: 'mode', cc: 'cc', nrpn: 'nrpn', zone: 'zone', members: 'members', min: 'min', max: 'max', sensitivity: 'sensitivity' },
    Audio: { band: 'band', min: 'min', max: 'max', channel: 'channel' }
}))

/** An error in a random call, reported with the node it concerns. */
export class RandomCallError extends Error {
    constructor(node, message, code = 'S012') {
        super(message)
        this.node = node
        this.code = code
    }
}

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function isVectorCall(node) {
    return node.type === 'Call' && /^vec[234]$/.test(node.name)
}

function formatDiagnosticValue(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    if (typeof value === 'bigint') return `${value}n`
    if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
        return String(value)
    }
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unprintable object]'
        }
    }
}

/**
 * Whether a value contains a random call. An effect passed as a value is
 * compiled as its own element, so the walk stops there.
 */
export function containsRandom(node, active = new Set()) {
    if (!node || typeof node !== 'object') return false
    if (active.has(node)) return false
    active.add(node)
    try {
        if (Array.isArray(node)) {
            for (let i = 0; i < node.length; i++) {
                if (!Object.hasOwn(node, i)) continue
                if (containsRandom(node[i], active)) return true
            }
            return false
        }
        switch (node.type) {
            case 'Random':
                return true
            case 'Binary':
                return containsRandom(node.left, active) || containsRandom(node.right, active)
            case 'Unary':
                return containsRandom(node.arg, active)
            case 'ArrayLiteral':
                return containsRandom(node.elements, active)
            case 'Chain':
                return false
            case 'Call':
                return isVectorCall(node) && (
                    containsRandom(node.args, active) ||
                    containsRandom(isPlainRecord(node.kwargs) ? Object.values(node.kwargs) : [], active)
                )
            default:
                if (typeof node.type === 'string' && Object.hasOwn(AUTOMATION_ARGUMENTS, node.type)) {
                    return Object.keys(AUTOMATION_ARGUMENTS[node.type]).some(field => containsRandom(ownProp(node, field), active))
                }
                return false
        }
    } finally {
        active.delete(node)
    }
}

/**
 * Whether a source text calls a random function, for arrow function bodies,
 * which are evaluated at run time and must not draw.
 */
export function sourceCallsRandom(src) {
    if (typeof src !== 'string') return false
    return /(^|[^A-Za-z0-9_.])(rand|randInt|pick|chance|randColor|choices)\s*\(/.test(src)
}

function numberOf(node, what) {
    if (node && node.type === 'Number' && typeof node.value === 'number' && Number.isFinite(node.value)) {
        return node.value
    }
    throw new RandomCallError(node, `${what} requires a numeric argument`)
}

function withLoc(node, from) {
    if (from?.loc && node && typeof node === 'object' && !node.loc) node.loc = from.loc
    return node
}

function hexToColor(hex, from) {
    const value = [
        parseInt(hex.slice(1, 3), 16) / 255,
        parseInt(hex.slice(3, 5), 16) / 255,
        parseInt(hex.slice(5, 7), 16) / 255,
        1
    ]
    return withLoc({ type: 'Color', value }, from)
}

/**
 * Bind a call's arguments to its signature: positionals in order, then
 * keywords. `seed` is the call-level seed and is not an argument.
 */
function bindArguments(node, names) {
    const bound = Object.create(null)
    const args = Array.isArray(node.args) ? node.args : []
    if (args.length > names.length) {
        throw new RandomCallError(node, `${node.fn}() takes at most ${names.length} argument${names.length === 1 ? '' : 's'}`)
    }
    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i)) continue
        bound[names[i]] = args[i]
    }
    const kwargs = isPlainRecord(node.kwargs) ? node.kwargs : {}
    for (const [key, value] of Object.entries(kwargs)) {
        if (key === 'seed') continue
        if (!names.includes(key)) {
            throw new RandomCallError(node, `${node.fn}() has no argument '${key}'`)
        }
        if (bound[key] !== undefined) {
            throw new RandomCallError(node, `'${key}' is passed twice to ${node.fn}()`)
        }
        bound[key] = value
    }
    return bound
}

/**
 * The draw of a random call: from its call-level seed under the constant key,
 * or from the scope's seed under the call's key.
 */
function drawFor(node, ctx, path) {
    const own = isPlainRecord(node.kwargs) && Object.hasOwn(node.kwargs, 'seed') ? node.kwargs.seed : undefined
    if (own !== undefined) {
        if (!isPlainRecord(own) || own.type !== 'Number' || !Number.isInteger(own.value) || own.value < 0 || own.value > 4294967295) {
            throw new RandomCallError(own, `${formatDiagnosticValue(node.fn)}(seed:) must be a whole number from 0 to 4294967295`, own?.type === 'Random' ? 'S013' : 'S012')
        }
        return drawU32(own.value, PIN_KEY)
    }
    try {
        return drawU32(ctx.seed, joinKey(ctx.key ?? '', ...path))
    } catch (error) {
        throw rangeError(node, error)
    }
}

// The draw of a call, kept on its node (not enumerable) so that a pin can
// write the seed that reproduces it.
function recordDraw(node, u) {
    if (!node || typeof node !== 'object' || !Object.isExtensible(node)) return
    Object.defineProperty(node, '_draw', { value: u, configurable: true, writable: true })
}

function rangeError(node, error) {
    if (error instanceof RangeError) return new RandomCallError(node, error.message)
    return error
}

function resolveChoices(node, ctx) {
    if (typeof ctx.choicesFor !== 'function') {
        throw new RandomCallError(node, 'choices() is not available here')
    }
    const args = Array.isArray(node.args) ? node.args : []
    const effect = Object.hasOwn(args, 0) ? args[0] : undefined
    const param = Object.hasOwn(args, 1) ? args[1] : undefined
    if (!effect || !param || args.length !== 2 || node.kwargs) {
        throw new RandomCallError(node, 'choices(effect, parameter) requires an effect and a parameter')
    }
    const names = ctx.choicesFor(effect, param)
    if (!Array.isArray(names)) {
        throw new RandomCallError(node, 'choices() did not return a list of choices')
    }
    const out = []
    for (let i = 0; i < names.length; i++) {
        if (!Object.hasOwn(names, i)) continue
        const ident = withLoc({ type: 'Ident', name: names[i] }, node)
        Object.defineProperty(ident, '_choiceLiteral', { value: true, configurable: true, writable: true })
        out.push(ident)
    }
    return out
}

/**
 * Resolve every random call in a value.
 *
 * @param {object} node the value's AST
 * @param {{seed: number, key: string, isShadowed?: Function, choicesFor?: Function}} ctx
 *   `seed` is the scope's seed and `key` the key of the place the value is
 *   written. `isShadowed(name)` says whether a `let` hides a random
 *   function's name; `choicesFor(effect, param)` lists a parameter's choices.
 * @param {string[]} [path] the path of `node` inside the value
 * @returns {object} the value with literal nodes in place of random calls
 */
export function resolveRandom(node, ctx, path = [], active = new Set()) {
    if (!node || typeof node !== 'object') return node
    if (active.has(node)) {
        throw new RandomCallError(node, 'cyclic expression cannot be resolved')
    }
    const safeCtx = isPlainRecord(ctx)
        ? {
            seed: ownProp(ctx, 'seed'),
            key: ownProp(ctx, 'key'),
            isShadowed: ownProp(ctx, 'isShadowed'),
            choicesFor: ownProp(ctx, 'choicesFor'),
        }
        : {}
    const safePath = Array.isArray(path) ? path : []
    active.add(node)
    try {
        switch (node.type) {
            case 'Random':
                return resolveCall(node, safeCtx, safePath, active)
            case 'Binary': {
                const opLabel = formatDiagnosticValue(node.op)
                const left = numberOf(resolveRandom(node.left, safeCtx, [...safePath, pathSegment.operand(0)], active), `'${opLabel}'`)
                const right = numberOf(resolveRandom(node.right, safeCtx, [...safePath, pathSegment.operand(1)], active), `'${opLabel}'`)
                let value
                switch (node.op) {
                    case '+': value = left + right; break
                    case '-': value = left - right; break
                    case '*': value = left * right; break
                    case '%':
                    case '/':
                        if (right === 0) {
                            const err = new RandomCallError(node, node.op === '%' ? 'remainder by zero' : 'division by zero')
                            err.nonFinite = true
                            throw err
                        }
                        value = node.op === '%' ? left % right : left / right
                        break
                    default:
                        throw new RandomCallError(node, `unsupported operator '${opLabel}'`)
                }
                if (!Number.isFinite(value)) {
                    const err = new RandomCallError(node, `'${opLabel}' produced a non-finite number`)
                    err.nonFinite = true
                    throw err
                }
                return withLoc({ type: 'Number', value }, node)
            }
            case 'Unary':
                return withLoc({ type: 'Number', value: -numberOf(resolveRandom(node.arg, safeCtx, [...safePath, pathSegment.operand(0)], active), "'-'") }, node)
            case 'ArrayLiteral': {
                const elements = Array.isArray(node.elements) ? node.elements : []
                const resolvedElements = []
                for (let i = 0; i < elements.length; i++) {
                    if (!Object.hasOwn(elements, i)) continue
                    resolvedElements.push(resolveRandom(elements[i], safeCtx, [...safePath, pathSegment.component(i)], active))
                }
                const resolved = { ...node, elements: resolvedElements }
                if (node.position) Object.defineProperty(resolved, 'position', { value: node.position, enumerable: false })
                return resolved
            }
            case 'Call': {
                if (!isVectorCall(node)) return node
                const callArgs = Array.isArray(node.args) ? node.args : []
                const resolvedArgs = []
                for (let i = 0; i < callArgs.length; i++) {
                    if (!Object.hasOwn(callArgs, i)) continue
                    resolvedArgs.push(resolveRandom(callArgs[i], safeCtx, [...safePath, pathSegment.component(i)], active))
                }
                const resolved = {
                    ...node,
                    args: resolvedArgs
                }
                if (isPlainRecord(node.kwargs)) {
                    resolved.kwargs = Object.fromEntries(
                        Object.entries(node.kwargs).map(([key, value]) => [
                            key,
                            resolveRandom(value, safeCtx, [...safePath, pathSegment.named(key)], active)
                        ])
                    )
                }
                return resolved
            }
            default: {
                const fields = typeof node.type === 'string' && Object.hasOwn(AUTOMATION_ARGUMENTS, node.type) ? AUTOMATION_ARGUMENTS[node.type] : null
                if (!fields) return node
                const resolved = { ...node }
                for (const [field, name] of Object.entries(fields)) {
                    const fieldValue = ownProp(node, field)
                    if (fieldValue !== undefined) {
                        resolved[field] = resolveRandom(fieldValue, safeCtx, [...safePath, pathSegment.named(name)], active)
                    }
                }
                return resolved
            }
        }
    } finally {
        active.delete(node)
    }
}

function resolveCall(node, ctx, path, active) {
    const fnLabel = formatDiagnosticValue(node.fn)
    if (typeof ctx.isShadowed === 'function' && ctx.isShadowed(node.fn)) {
        throw new RandomCallError(node, `'${fnLabel}' is a variable here and cannot be called`)
    }
    if (node.fn === 'choices') {
        resolveChoices(node, ctx)
        throw new RandomCallError(node, 'choices() produced a list where a single value was expected. Wrap it in pick()')
    }
    if (node.fn === 'pick') return resolvePick(node, ctx, path, active)

    const names = typeof node.fn === 'string' && Object.hasOwn(SIGNATURES, node.fn) ? SIGNATURES[node.fn] : null
    if (!names) {
        throw new RandomCallError(node, `unknown random function '${fnLabel}'`)
    }
    const bound = bindArguments(node, names)
    const value = {}
    for (const name of names) {
        if (bound[name] !== undefined) {
            value[name] = resolveRandom(bound[name], ctx, [...path, pathSegment.named(name)], active)
        }
    }
    const u = drawFor(node, ctx, path)
    recordDraw(node, u)
    try {
        switch (node.fn) {
            case 'rand': {
                if ((value.min === undefined) !== (value.max === undefined)) {
                    throw new RandomCallError(node, 'rand(min, max) requires both bounds or neither')
                }
                if (value.min === undefined) return withLoc({ type: 'Number', value: randFrom(u) }, node)
                return withLoc({ type: 'Number', value: randFrom(u, numberOf(value.min, 'rand(min, max)'), numberOf(value.max, 'rand(min, max)')) }, node)
            }
            case 'randInt': {
                if (value.min === undefined || value.max === undefined) {
                    throw new RandomCallError(node, 'randInt(min, max) requires exactly 2 arguments')
                }
                return withLoc({ type: 'Number', value: randIntFrom(u, numberOf(value.min, 'randInt(min, max)'), numberOf(value.max, 'randInt(min, max)')) }, node)
            }
            case 'chance': {
                if (value.p === undefined) {
                    throw new RandomCallError(node, 'chance(p) requires a probability')
                }
                return withLoc({ type: 'Boolean', value: chanceFrom(u, numberOf(value.p, 'chance(p)')) }, node)
            }
            default: {
                const given = {}
                for (const name of names) {
                    if (value[name] !== undefined) given[name] = numberOf(value[name], 'randColor()')
                }
                return hexToColor(randColorFrom(u, given), node)
            }
        }
    } catch (error) {
        throw rangeError(node, error)
    }
}

function resolvePick(node, ctx, path, active) {
    const kwargs = isPlainRecord(node.kwargs) ? node.kwargs : {}
    const kwargNames = Object.keys(kwargs).filter(k => k !== 'seed')
    if (kwargNames.length) {
        throw new RandomCallError(node, `pick() has no argument '${kwargNames[0]}'`)
    }
    const items = []
    const pickArgs = Array.isArray(node.args) ? node.args : []
    for (let i = 0; i < pickArgs.length; i++) {
        if (!Object.hasOwn(pickArgs, i)) continue
        const arg = pickArgs[i]
        if (arg && arg.type === 'Random' && arg.fn === 'choices') {
            if (typeof ctx.isShadowed === 'function' && ctx.isShadowed('choices')) {
                throw new RandomCallError(arg, "'choices' is a variable here and cannot be called")
            }
            items.push(...resolveChoices(arg, ctx))
        } else {
            items.push(resolveRandom(arg, ctx, [...path, pathSegment.arg(i)], active))
        }
    }
    if (items.length === 0) {
        throw new RandomCallError(node, 'pick() needs at least one value')
    }
    const u = drawFor(node, ctx, path)
    recordDraw(node, u)
    return items[pickIndex(u, items.length)]
}
