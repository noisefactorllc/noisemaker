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
import { scanArrowSource } from './lexer.js'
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
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function isVectorCallName(name) {
    return typeof name === 'string' && /^vec[234]$/.test(name)
}

function cloneNode(node, known, overrides) {
    const out = {}
    for (const key of Reflect.ownKeys(node)) {
        if (Object.hasOwn(overrides, key)) continue
        const desc = Object.getOwnPropertyDescriptor(node, key)
        if (!desc || !desc.enumerable) continue
        const value = Object.hasOwn(known, key) ? known[key] : node[key]
        Object.defineProperty(out, key, {
            value,
            writable: true,
            enumerable: true,
            configurable: true,
        })
    }
    for (const key of Reflect.ownKeys(overrides)) {
        const desc = Object.getOwnPropertyDescriptor(overrides, key)
        if (!desc || !desc.enumerable) continue
        Object.defineProperty(out, key, {
            value: overrides[key],
            writable: true,
            enumerable: true,
            configurable: true,
        })
    }
    return out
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
            for (let i = 0, count = node.length; i < count; i++) {
                if (!Object.hasOwn(node, i)) continue
                if (containsRandom(node[i], active)) return true
            }
            return false
        }
        const nodeType = ownProp(node, 'type')
        switch (nodeType) {
            case 'Random':
                return true
            case 'Binary':
                return containsRandom(ownProp(node, 'left'), active) || containsRandom(ownProp(node, 'right'), active)
            case 'Unary':
                return containsRandom(ownProp(node, 'arg'), active)
            case 'ArrayLiteral':
                return containsRandom(ownProp(node, 'elements'), active)
            case 'Object': {
                const props = ownProp(node, 'properties')
                return isPlainRecord(props) && Object.values(props).some(value => containsRandom(value, active))
            }
            case 'Chain':
                return false
            case 'Call': {
                if (!isVectorCallName(ownProp(node, 'name'))) return false
                if (containsRandom(ownProp(node, 'args'), active)) return true
                const kwargs = ownProp(node, 'kwargs')
                return isPlainRecord(kwargs) && Object.values(kwargs).some(value => containsRandom(value, active))
            }
            default:
                if (typeof nodeType === 'string' && Object.hasOwn(AUTOMATION_ARGUMENTS, nodeType)) {
                    return Object.keys(AUTOMATION_ARGUMENTS[nodeType]).some(field => containsRandom(ownProp(node, field), active))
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
    const groups = []
    let member = false
    let random = false
    let found = false
    scanArrowSource(src, 0, null, (token, operand) => {
        if (random && (token === '(' || token === '`')) found = true
        if (token === '(') groups.push(operand)
        if (token === ')') random = groups.pop() && random
        else if (token !== '?.') random = !member && RANDOM_FUNCTIONS.has(token)
        member = token === '.' || token === '?.'
    })
    return found
}

function numberOf(node, what) {
    const value = ownProp(node, 'value')
    if (ownProp(node, 'type') === 'Number' && typeof value === 'number' && Number.isFinite(value)) {
        return value
    }
    throw new RandomCallError(node, `${what} requires a numeric argument`)
}

function withLoc(node, from) {
    const loc = ownProp(from, 'loc')
    if (loc && node && typeof node === 'object' && !Object.hasOwn(node, 'loc')) node.loc = loc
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
function bindArguments(node, names, fnName, rawKwargs) {
    const bound = Object.create(null)
    const rawArgs = ownProp(node, 'args')
    const args = Array.isArray(rawArgs) ? rawArgs : []
    const argCount = args.length
    if (argCount > names.length) {
        throw new RandomCallError(node, `${fnName}() takes at most ${names.length} argument${names.length === 1 ? '' : 's'}`)
    }
    for (let i = 0; i < argCount; i++) {
        if (!Object.hasOwn(args, i)) continue
        bound[names[i]] = args[i]
    }
    const kwargs = isPlainRecord(rawKwargs) ? rawKwargs : {}
    for (const key of Object.keys(kwargs)) {
        if (key === 'seed' || !Object.prototype.propertyIsEnumerable.call(kwargs, key)) continue
        const value = kwargs[key]
        if (!names.includes(key)) {
            throw new RandomCallError(node, `${fnName}() has no argument '${key}'`)
        }
        if (bound[key] !== undefined) {
            throw new RandomCallError(node, `'${key}' is passed twice to ${fnName}()`)
        }
        bound[key] = value
    }
    return bound
}

/**
 * The draw of a random call: from its call-level seed under the constant key,
 * or from the scope's seed under the call's key.
 */
function drawFor(node, ctx, path, fnName, nodeKwargs) {
    const own = isPlainRecord(nodeKwargs) && Object.hasOwn(nodeKwargs, 'seed') ? nodeKwargs.seed : undefined
    if (own !== undefined) {
        const ownVal = ownProp(own, 'value')
        const ownType = ownProp(own, 'type')
        if (!isPlainRecord(own) || ownType !== 'Number' || !Number.isInteger(ownVal) || ownVal < 0 || ownVal > 4294967295) {
            throw new RandomCallError(isPlainRecord(own) ? own : node, `${formatDiagnosticValue(fnName)}(seed:) must be a whole number from 0 to 4294967295`, ownType === 'Random' ? 'S013' : 'S012')
        }
        return drawU32(ownVal, PIN_KEY)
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
    const rawArgs = ownProp(node, 'args')
    const args = Array.isArray(rawArgs) ? rawArgs : []
    const argCount = args.length
    const effect = Object.hasOwn(args, 0) ? args[0] : undefined
    const param = Object.hasOwn(args, 1) ? args[1] : undefined
    if (!effect || !param || argCount !== 2 || ownProp(node, 'kwargs')) {
        throw new RandomCallError(node, 'choices(effect, parameter) requires an effect and a parameter')
    }
    const names = ctx.choicesFor(effect, param)
    if (!Array.isArray(names)) {
        throw new RandomCallError(node, 'choices() did not return a list of choices')
    }
    const out = []
    for (let i = 0, count = names.length; i < count; i++) {
        if (!Object.hasOwn(names, i)) continue
        const name = names[i]
        if (typeof name !== 'string' || !name) continue
        const ident = withLoc({ type: 'Ident', name }, node)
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
    const safeCtx = isPlainRecord(ctx)
        ? {
            seed: ownProp(ctx, 'seed'),
            key: ownProp(ctx, 'key'),
            isShadowed: ownProp(ctx, 'isShadowed'),
            choicesFor: ownProp(ctx, 'choicesFor'),
        }
        : Object.create(null)
    const safePath = []
    if (Array.isArray(path)) {
        for (let i = 0, count = path.length; i < count; i++) {
            if (Object.hasOwn(path, i)) safePath.push(path[i])
        }
    }
    return resolveRandomNode(node, safeCtx, safePath, active)
}

const UNREAD = Symbol('unread')

function resolveRandomNode(node, safeCtx, safePath, active, knownType = UNREAD, knownFn = UNREAD) {
    if (!node || typeof node !== 'object') return node
    if (active.has(node)) {
        throw new RandomCallError(node, 'cyclic expression cannot be resolved')
    }
    active.add(node)
    try {
        const nodeType = knownType !== UNREAD ? knownType : ownProp(node, 'type')
        switch (nodeType) {
            case 'Random':
                return resolveCall(node, safeCtx, safePath, active, knownFn)
            case 'Binary': {
                const op = ownProp(node, 'op')
                const opLabel = formatDiagnosticValue(op)
                const left = numberOf(resolveRandomNode(ownProp(node, 'left'), safeCtx, [...safePath, pathSegment.operand(0)], active), `'${opLabel}'`)
                const right = numberOf(resolveRandomNode(ownProp(node, 'right'), safeCtx, [...safePath, pathSegment.operand(1)], active), `'${opLabel}'`)
                let value
                switch (op) {
                    case '+': value = left + right; break
                    case '-': value = left - right; break
                    case '*': value = left * right; break
                    case '%':
                    case '/':
                        if (right === 0) {
                            const err = new RandomCallError(node, op === '%' ? 'remainder by zero' : 'division by zero')
                            err.nonFinite = true
                            throw err
                        }
                        value = op === '%' ? left % right : left / right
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
            case 'Unary': {
                const op = ownProp(node, 'op')
                if (op !== '+' && op !== '-') {
                    throw new RandomCallError(node, `unsupported operator '${formatDiagnosticValue(op)}'`)
                }
                // Only unary minus adds an operand segment to a seeded draw key.
                const argPath = op === '+' ? safePath : [...safePath, pathSegment.operand(0)]
                const arg = resolveRandomNode(ownProp(node, 'arg'), safeCtx, argPath, active)
                const value = numberOf(arg, `'${op}'`)
                return withLoc({ type: 'Number', value: op === '-' ? -value : value }, node)
            }
            case 'ArrayLiteral': {
                const rawElements = ownProp(node, 'elements')
                const elements = Array.isArray(rawElements) ? rawElements : []
                const resolvedElements = []
                for (let i = 0, count = elements.length; i < count; i++) {
                    if (!Object.hasOwn(elements, i)) continue
                    resolvedElements.push(resolveRandomNode(elements[i], safeCtx, [...safePath, pathSegment.component(i)], active))
                }
                const position = ownProp(node, 'position')
                const resolved = cloneNode(node, { type: nodeType, position }, { elements: resolvedElements })
                if (position) Object.defineProperty(resolved, 'position', { value: position, enumerable: false })
                return resolved
            }
            case 'Object': {
                const rawProps = ownProp(node, 'properties')
                const properties = {}
                if (isPlainRecord(rawProps)) {
                    for (const [key, value] of Object.entries(rawProps)) {
                        Object.defineProperty(properties, key, {
                            value: resolveRandomNode(value, safeCtx, [...safePath, pathSegment.named(key)], active),
                            writable: true,
                            enumerable: true,
                            configurable: true,
                        })
                    }
                }
                return cloneNode(node, { type: nodeType }, { properties })
            }
            case 'Call': {
                const callName = ownProp(node, 'name')
                if (!isVectorCallName(callName)) return node
                const rawCallArgs = ownProp(node, 'args')
                const callArgs = Array.isArray(rawCallArgs) ? rawCallArgs : []
                const resolvedArgs = []
                for (let i = 0, count = callArgs.length; i < count; i++) {
                    if (!Object.hasOwn(callArgs, i)) continue
                    resolvedArgs.push(resolveRandomNode(callArgs[i], safeCtx, [...safePath, pathSegment.component(i)], active))
                }
                const callKwargs = ownProp(node, 'kwargs')
                const overrides = { args: resolvedArgs }
                if (isPlainRecord(callKwargs)) {
                    overrides.kwargs = Object.fromEntries(
                        Object.entries(callKwargs).map(([key, value]) => [
                            key,
                            resolveRandomNode(value, safeCtx, [...safePath, pathSegment.named(key)], active)
                        ])
                    )
                }
                return cloneNode(node, { type: nodeType, name: callName, kwargs: callKwargs }, overrides)
            }
            default: {
                const fields = typeof nodeType === 'string' && Object.hasOwn(AUTOMATION_ARGUMENTS, nodeType) ? AUTOMATION_ARGUMENTS[nodeType] : null
                if (!fields) return node
                const known = { type: nodeType }
                const overrides = {}
                for (const [field, name] of Object.entries(fields)) {
                    const fieldValue = ownProp(node, field)
                    if (fieldValue !== undefined) {
                        overrides[field] = resolveRandomNode(fieldValue, safeCtx, [...safePath, pathSegment.named(name)], active)
                    } else {
                        known[field] = undefined
                    }
                }
                return cloneNode(node, known, overrides)
            }
        }
    } finally {
        active.delete(node)
    }
}

function resolveCall(node, ctx, path, active, knownFn = UNREAD) {
    const fnName = knownFn !== UNREAD ? knownFn : ownProp(node, 'fn')
    const fnLabel = formatDiagnosticValue(fnName)
    if (typeof ctx.isShadowed === 'function' && ctx.isShadowed(fnName)) {
        throw new RandomCallError(node, `'${fnLabel}' is a variable here and cannot be called`)
    }
    if (fnName === 'choices') {
        resolveChoices(node, ctx)
        throw new RandomCallError(node, 'choices() produced a list where a single value was expected. Wrap it in pick()')
    }
    if (fnName === 'pick') return resolvePick(node, ctx, path, active, fnName, ownProp(node, 'kwargs'))

    const names = typeof fnName === 'string' && Object.hasOwn(SIGNATURES, fnName) ? SIGNATURES[fnName] : null
    if (!names) {
        throw new RandomCallError(node, `unknown random function '${fnLabel}'`)
    }
    const rawKwargs = ownProp(node, 'kwargs')
    const bound = bindArguments(node, names, fnName, rawKwargs)
    const value = Object.create(null)
    for (const name of names) {
        if (bound[name] !== undefined) {
            value[name] = resolveRandomNode(bound[name], ctx, [...path, pathSegment.named(name)], active)
        }
    }
    const u = drawFor(node, ctx, path, fnName, rawKwargs)
    recordDraw(node, u)
    try {
        switch (fnName) {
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
                const given = Object.create(null)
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

function resolvePick(node, ctx, path, active, fnName, rawKwargs) {
    const kwargs = isPlainRecord(rawKwargs) ? rawKwargs : {}
    const kwargNames = Object.keys(kwargs).filter(k => k !== 'seed')
    if (kwargNames.length) {
        throw new RandomCallError(node, `pick() has no argument '${kwargNames[0]}'`)
    }
    const items = []
    const rawPickArgs = ownProp(node, 'args')
    const pickArgs = Array.isArray(rawPickArgs) ? rawPickArgs : []
    for (let i = 0, count = pickArgs.length; i < count; i++) {
        if (!Object.hasOwn(pickArgs, i)) continue
        const arg = pickArgs[i]
        const argType = ownProp(arg, 'type')
        const argFn = argType === 'Random' ? ownProp(arg, 'fn') : UNREAD
        if (argType === 'Random' && argFn === 'choices') {
            if (typeof ctx.isShadowed === 'function' && ctx.isShadowed('choices')) {
                throw new RandomCallError(arg, "'choices' is a variable here and cannot be called")
            }
            items.push(...resolveChoices(arg, ctx))
        } else {
            items.push(resolveRandomNode(arg, ctx, [...path, pathSegment.arg(i)], active, argType, argFn))
        }
    }
    if (items.length === 0) {
        throw new RandomCallError(node, 'pick() needs at least one value')
    }
    const u = drawFor(node, ctx, path, fnName, rawKwargs)
    recordDraw(node, u)
    return items[pickIndex(u, items.length)]
}
