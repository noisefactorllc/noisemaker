import { colorMix, hexRgb, hsl } from './colors.js'
import { snoise } from './signal-noise.js'
import { SIGNAL_PARAMETERS, MATH_ARITY, STATEFUL_PARAMETERS, isStatefulSignalCall } from './signal-specs.js'

const MAP_HAS = Map.prototype.has
const MAP_GET = Map.prototype.get
const MAP_SET = Map.prototype.set
const MAP_DELETE = Map.prototype.delete
const MAP_FOR_EACH = Map.prototype.forEach
const SET_HAS = Set.prototype.has
const SET_ADD = Set.prototype.add
const SET_DELETE = Set.prototype.delete

function signalFields(value, type = ownProp(value, 'type')) {
    if (type !== 'SceneSignal') return null
    const op = ownProp(value, 'op')
    if (typeof op !== 'string') return null
    const args = ownProp(value, 'args')
    return Array.isArray(args) ? { op, args } : null
}

export function isSceneSignal(value) {
    return signalFields(value) !== null
}

/** The canonical field each descriptor kind is identified by once compiled. */
const DESCRIPTOR_DISCRIMINANT = Object.freeze(Object.assign(Object.create(null), {
    Oscillator: 'oscType',
    Midi: 'channel',
    Audio: 'band'
}))

/**
 * Is this compiled value one of the three animation descriptors?
 *
 * Shared with scene/bindings.js so the compiler and the per-frame evaluator
 * cannot disagree about what animates: a value the compiler let through but
 * bindings did not recognize would sit in a transform as an object and reach
 * the matrix math as NaN.
 *
 * @param {*} value - A value produced by litValue()
 * @returns {boolean}
 */
export function isAnimationDescriptor(value) {
    const type = ownProp(value, 'type')
    if (typeof type !== 'string') return false
    if (type === 'SceneSignal') return signalFields(value, type) !== null
    if (type === 'Midi' && Object.hasOwn(value, 'zone') && Number.isFinite(value.zone)) return true
    if (!Object.hasOwn(DESCRIPTOR_DISCRIMINANT, type)) return false
    const discriminant = DESCRIPTOR_DISCRIMINANT[type]
    return Object.hasOwn(value, discriminant) && Number.isFinite(value[discriminant])
}

function ownProp(obj, key) {
    return obj && typeof obj === 'object' && !Array.isArray(obj) && !ArrayBuffer.isView(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function safeLoc(loc) {
    const line = ownProp(loc, 'line') ?? 0
    const col = ownProp(loc, 'col') ?? 0
    return { line, col }
}

function diagnostic(ErrorType, message, loc) {
    const { line, col } = safeLoc(loc)
    const error = new ErrorType(`${message} at line ${line} col ${col}`)
    error.code = ErrorType === RangeError ? 'ERR_SCENE_SIGNAL_RANGE' : 'ERR_SCENE_SIGNAL_TYPE'
    error.loc = { line, col }
    return error
}

function compute(op, args, loc) {
    const a = Object.hasOwn(args, 0) ? args[0] : undefined
    const b = Object.hasOwn(args, 1) ? args[1] : undefined
    const c = Object.hasOwn(args, 2) ? args[2] : undefined
    const d = Object.hasOwn(args, 3) ? args[3] : undefined
    switch (op) {
        case 'negate': return -a
        case '+': return a + b
        case '-': return a - b
        case '*': return a * b
        case '/': return a / b
        case '%': return a % b
        case 'fract': return a - Math.floor(a)
        case 'map': {
            if (b[0] === b[1]) throw diagnostic(RangeError, 'map() from range has zero width', loc)
            const span = b[1] - b[0]
            let fraction
            if (Number.isFinite(span)) {
                const num = a - b[0]
                fraction = Number.isFinite(num) ? num / span : (a / span) - (b[0] / span)
            } else {
                const scale = Math.max(Math.abs(a), Math.abs(b[0]), Math.abs(b[1]))
                fraction = (a / scale - b[0] / scale) / (b[1] / scale - b[0] / scale)
            }
            const amount = d ? Math.max(0, Math.min(1, fraction)) : fraction
            // Outside the interval the two weighted endpoints can cancel or overflow.
            // Extrapolate from the nearer endpoint when the output span is representable.
            if (amount < 0 || amount > 1) {
                const delta = c[1] - c[0]
                if (Number.isFinite(delta)) {
                    // A tiny input span can overflow the fraction even when
                    // the slope and extrapolated value are both finite.
                    if (!Number.isFinite(amount)) {
                        const slope = delta / span
                        const end = amount < 0 ? 0 : 1
                        const offset = a - b[end]
                        return c[end] + (Number.isFinite(slope) ? offset * slope : offset * delta / span)
                    }
                    return amount < 0 ? c[0] + amount * delta : c[1] + (amount - 1) * delta
                }
            }
            return (1 - amount) * c[0] + amount * c[1]
        }
        case 'snoise': return snoise(a, b, c, d)
        case 'hsl': return hsl(a, b, c)
        case 'colorMix': return colorMix(a, b, c, d)
        case 'component': return a[b]
        default:
            if (Object.hasOwn(MATH_ARITY, op)) return Reflect.apply(Math[op], Math, args)
            throw diagnostic(TypeError, `Unknown scene operation '${op}'`, loc)
    }
}

function hasOwnFiniteNumbers(arr) {
    const length = arr.length
    for (let i = 0; i < length; i++) {
        if (!Object.hasOwn(arr, i) || !Number.isFinite(arr[i])) return false
    }
    return true
}

function parameterIndex(keys, name) {
    for (let i = 0; i < keys.length; i++) {
        if (Object.hasOwn(keys, i) && keys[i] === name) return i
    }
    return -1
}

function someOwnElement(arr, predicate) {
    const length = arr.length
    for (let i = 0; i < length; i++) {
        if (Object.hasOwn(arr, i) && predicate(arr[i])) return true
    }
    return false
}

function mapOwnElements(arr, fn) {
    return Array.from({ __proto__: null, length: arr.length }, (_, i) =>
        Object.hasOwn(arr, i) ? fn(arr[i]) : undefined)
}

function mapDense(arr, fn, length = arr.length) {
    return Array.from({ __proto__: null, length }, (_, i) =>
        fn(Object.hasOwn(arr, i) ? arr[i] : undefined, i))
}

function checked(op, args, loc) {
    const value = compute(op, args, loc)
    if (!(Array.isArray(value) ? hasOwnFiniteNumbers(value) : Number.isFinite(value))) {
        throw diagnostic(RangeError, `Scene signal '${op}' produced a non-finite result`, loc)
    }
    return value
}

// Fold closed subtrees with the same operations used by the live evaluator.
// Keep data only in the scene IR so a saved tree never carries executable code.
function expression(op, args, loc) {
    if (op !== 'stateful' && op !== 'time' && op !== 'binder' && !someOwnElement(args, v => Array.isArray(v) ? someOwnElement(v, isSceneSignal) : isSceneSignal(v))) {
        return checked(op, args, loc)
    }
    const signal = { type: 'SceneSignal', op, args: Object.freeze(args) }
    if (hasBinderSignal(signal) && containsSignal(signal, 'stateful')) {
        throw diagnostic(TypeError, 'A stateful signal cannot share an iterate binder across copies', loc)
    }
    Object.defineProperty(signal, 'loc', { __proto__: null, value: Object.freeze(safeLoc(loc)) })
    return Object.freeze(signal)
}

export function binderSignal(name, prop, loc) {
    return expression('binder', [name, prop], loc)
}

function containsSignal(value, op, path) {
    const array = Array.isArray(value)
    const fields = array ? null : signalFields(value)
    if (!array && !fields) return false
    if (fields && fields.op === op) return true
    if (!path) path = new Set()
    if (SET_HAS.call(path, value)) throw diagnostic(RangeError, 'Scene signal cycle', value.loc)
    SET_ADD.call(path, value)
    const found = someOwnElement(array ? value : fields.args, child => containsSignal(child, op, path))
    SET_DELETE.call(path, value)
    return found
}

export function hasBinderSignal(value) {
    return containsSignal(value, 'binder')
}

export function hasTimeSignal(value) {
    return containsSignal(value, 'time')
}

function readBinder(signal, binders) {
    const args = signal.args
    const name = Object.hasOwn(args, 0) ? args[0] : undefined
    const prop = Object.hasOwn(args, 1) ? args[1] : undefined
    if (name === undefined || prop === undefined) {
        throw diagnostic(ReferenceError, 'Iterate binder is not bound', signal.loc)
    }
    const entry = binders && typeof binders === 'object' && !Array.isArray(binders) && Object.hasOwn(binders, name)
        ? binders[name]
        : null
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !Object.hasOwn(entry, prop)) {
        throw diagnostic(ReferenceError, `Iterate binder '${name}.${prop}' is not bound`, signal.loc)
    }
    return entry[prop]
}

const RESOLVING = Symbol('resolving')
const HISTORY = Symbol('signal history')

// Sample dependencies before their consumers, once per id and simulation step.
export function statefulNodes(values) {
    const nodes = new Map()
    const path = new Set()
    function visit(value, stateful = null) {
        const array = Array.isArray(value)
        const fields = array ? null : signalFields(value)
        if (!array && !fields) return
        if (SET_HAS.call(path, value)) throw diagnostic(RangeError, 'Scene signal cycle', value.loc)
        SET_ADD.call(path, value)
        if (array) {
            const length = value.length
            let id
            for (let i = 0; i < length; i++) {
                if (!Object.hasOwn(value, i)) continue
                const item = value[i]
                if (i === 0) id = item
                visit(item)
            }
            if (stateful && id !== undefined) MAP_SET.call(nodes, id, stateful)
        } else {
            const { op, args } = fields
            visit(args, op === 'stateful' ? value : null)
        }
        SET_DELETE.call(path, value)
    }
    visit(values)
    const result = []
    MAP_FOR_EACH.call(nodes, value => {
        Object.defineProperty(result, result.length, {
            __proto__: null,
            value, writable: true, enumerable: true, configurable: true
        })
    })
    return result
}

export function sampleStateful(nodes, clock, phase, cache, options = null) {
    let time, stepCache
    const resolveNode = (signal, read) => {
        MAP_SET.call(stepCache, HISTORY, read)
        const args = signal.args
        const _id = Object.hasOwn(args, 0) ? args[0] : undefined
        const op = Object.hasOwn(args, 1) ? args[1] : undefined
        const node = { _id, op }
        const resolve = arg => isSceneSignal(arg) ? evaluateSignal(arg, time, stepCache) : arg
        const keys = STATEFUL_PARAMETERS[op]
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i]
            const arg = Object.hasOwn(args, i + 2) ? args[i + 2] : undefined
            if (arg != null) node[key] = Array.isArray(arg) ? mapOwnElements(arg, resolve) : resolve(arg)
        }
        return node
    }
    const skippedIds = options && typeof options === 'object' && Object.hasOwn(options, 'skippedIds')
        ? options.skippedIds
        : null
    const tick = clock.advance(phase, step => {
        time = step
        stepCache = new Map()
        return nodes
    }, resolveNode, skippedIds)
    const seedMissing = Boolean(options && typeof options === 'object' && Object.hasOwn(options, 'seedMissing') && options.seedMissing)
    if (seedMissing && (!tick || tick.steps.length === 0) && typeof clock.seedMissing === 'function') {
        const missing = []
        for (let i = 0; i < nodes.length; i++) {
            if (!Object.hasOwn(nodes, i)) continue
            const node = nodes[i]
            const args = node.args
            const id = Object.hasOwn(args, 0) ? args[0] : undefined
            const needsSeed = typeof clock.needsSeed === 'function'
                ? clock.needsSeed(id)
                : clock.get(id) === undefined
            if (id !== undefined && needsSeed) {
                Object.defineProperty(missing, missing.length, {
                    __proto__: null,
                    value: node, writable: true, enumerable: true, configurable: true
                })
            }
        }
        if (missing.length) {
            clock.seedMissing(step => {
                time = step
                stepCache = new Map()
                return missing
            }, resolveNode)
        }
    }
    MAP_SET.call(cache, HISTORY, id => clock.get(id))
}

function resolveSignal(signal, phase, cache, binders, bindOnly) {
    if (MAP_HAS.call(cache, signal)) {
        const cached = MAP_GET.call(cache, signal)
        if (cached === RESOLVING) throw diagnostic(RangeError, 'Scene signal cycle', signal.loc)
        return cached
    }
    let value
    if (signal.op === 'stateful') {
        if (bindOnly) return signal
        value = MAP_GET.call(cache, HISTORY)?.(signal.args[0])
        if (!Number.isFinite(value)) throw diagnostic(TypeError, 'Missing scene signal history', signal.loc)
    } else if (signal.op === 'time' || signal.op === 'binder') {
        if (signal.op === 'time' && bindOnly) return signal
        value = signal.op === 'time' ? phase : readBinder(signal, binders)
        if (!Number.isFinite(value)) {
            throw diagnostic(RangeError, `Scene signal '${signal.op}' produced a non-finite value`, signal.loc)
        }
    } else {
        MAP_SET.call(cache, signal, RESOLVING)
        try {
            const resolve = v => isSceneSignal(v) ? resolveSignal(v, phase, cache, binders, bindOnly) : v
            const args = mapOwnElements(signal.args, v => Array.isArray(v) ? mapOwnElements(v, resolve) : resolve(v))
            value = bindOnly ? expression(signal.op, args, signal.loc) : checked(signal.op, args, signal.loc)
        } catch (error) {
            MAP_DELETE.call(cache, signal)
            throw error
        }
    }
    MAP_SET.call(cache, signal, value)
    return value
}

export function bindSignal(signal, binders, cache = new Map()) {
    return isSceneSignal(signal) ? resolveSignal(signal, undefined, cache, binders, true) : signal
}

export function evaluateSignal(signal, phase, cache = new Map(), binders = null) {
    return resolveSignal(signal, phase, cache, binders, false)
}

/** Resolve nested AST values through the scene compiler, including lexical binders. */
export function compileSignal(node, read, anchor) {
    const loc = ownProp(node, 'loc') ?? ownProp(anchor, 'loc')
    const fail = (message, arg) => { throw diagnostic(TypeError, message, ownProp(arg, 'loc') ?? loc) }
    const scalar = (value, arg) => {
        if (!Number.isFinite(value) && !isSceneSignal(value)) fail('Expected a finite scalar scene signal', arg)
        return value
    }
    const number = arg => scalar(read(arg, anchor), arg)
    if (node.type === 'Number') throw diagnostic(RangeError, 'Scene signal produced a non-finite number', loc)
    if (node.type === 'Ident') return expression('time', [], loc)
    if (node.type === 'Unary') return node.op === '+' ? number(node.arg) : expression('negate', [number(node.arg)], loc)
    if (node.type === 'Binary') {
        const a = number(node.left)
        const b = number(node.right)
        if ((node.op === '/' || node.op === '%') && b === 0) {
            throw diagnostic(RangeError, `Scene signal '${node.op}' by zero is non-finite`, loc)
        }
        return expression(node.op, [a, b], loc)
    }

    const name = ownProp(node, 'name')
    const rawArgs = ownProp(node, 'args')
    const args = Array.isArray(rawArgs) ? rawArgs : []
    const argCount = args.length
    const rawKwargs = ownProp(node, 'kwargs')
    const kwargs = rawKwargs && typeof rawKwargs === 'object' && !Array.isArray(rawKwargs) ? rawKwargs : {}
    if (Object.hasOwn(MATH_ARITY, name)) {
        const count = MATH_ARITY[name]
        if (argCount !== count || Object.keys(kwargs).length) fail(`${name}() expects ${count} positional arguments`)
        return expression(name, mapDense(args, number, argCount), loc)
    }
    const stateful = isStatefulSignalCall(name)
    if (!stateful && !Object.hasOwn(SIGNAL_PARAMETERS, name)) fail(`Unknown scene signal '${name}'`)
    const keys = stateful ? STATEFUL_PARAMETERS[name] : SIGNAL_PARAMETERS[name]
    if (argCount > keys.length) fail(`Too many arguments to ${name}()`)
    const names = Object.keys(kwargs)
    for (let j = 0; j < names.length; j++) {
        const key = names[j]
        if (stateful && key === '_id') continue
        const i = parameterIndex(keys, key)
        if (i < 0) fail(`Unknown ${name}() argument '${key}'`, kwargs[key])
        if (i < argCount) fail(`Duplicate ${name}() argument '${key}'`, kwargs[key])
    }
    const fields = mapDense(keys, (k, i) => (i < argCount && Object.hasOwn(args, i) ? args[i] : undefined) ?? ownProp(kwargs, k))
    const at = (i, fallback) => {
        if (fields[i]) return number(fields[i])
        if (fallback !== undefined) return fallback
        fail(`${name}() requires ${keys[i]}`)
    }
    const vector = (arg, width) => {
        if (!arg) fail(`${name}() requires a vector`)
        if (arg.type === 'Color' && width === 3 && Object.hasOwn(arg.value, 3) && arg.value[3] === 1 && !arg.hasAlpha) {
            return Object.freeze(hexRgb(arg.value))
        }
        const value = arg.type === 'Call' && arg.name === 'vec' + width && !arg.kwargs
            ? mapDense(arg.args, number) : read(arg, anchor)
        if (!Array.isArray(value) || value.length !== width) fail(`${name}() requires a vec${width}`, arg)
        return Object.freeze(mapDense(value, component => scalar(component, arg)))
    }
    if (stateful) {
        const id = ownProp(kwargs, '_id')
        const idValue = ownProp(id, 'type') === 'String' ? ownProp(id, 'value') : undefined
        if (typeof idValue !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*$/.test(idValue)) {
            fail(name + '() requires a literal _id', id)
        }
        const values = mapDense(fields, (field, i) => {
            const key = keys[i]
            if (!field) {
                if (parameterIndex(['initial', 'step', 'curve', 'edge', 'min', 'max', 'wrap', 'reset'], key) >= 0) return null
                fail(name + '() requires ' + key)
            }
            if (key === 'values') {
                const items = read(field, anchor)
                if (!Array.isArray(items) || !items.length) fail('select() requires a nonempty array', field)
                return Object.freeze(mapDense(items, item => scalar(item, field)))
            }
            if (key === 'wrap' || key === 'reset') {
                if (field.type !== 'Boolean') fail(name + '() ' + key + ' must be boolean', field)
                return field.value
            }
            if (key === 'curve' || key === 'edge') {
                if (field.type !== 'String') fail(name + '() ' + key + ' must be a string', field)
                return field.value
            }
            return number(field)
        })
        const params = Array.from({ __proto__: null, length: values.length + 2 }, (_, i) =>
            i === 0 ? idValue : i === 1 ? name : values[i - 2])
        return expression('stateful', params, loc)
    }
    if (name === 'map') {
        const from = fields[1] ? vector(fields[1], 2) : Object.freeze([0, 1])
        const to = fields[2] ? vector(fields[2], 2) : Object.freeze([0, 1])
        if (fields[3] && fields[3].type !== 'Boolean') fail('map() clamp must be boolean', fields[3])
        if (from[0] === from[1]) throw diagnostic(RangeError, 'map() from range has zero width', loc)
        return expression(name, [at(0), from, to, fields[3]?.value ?? true], loc)
    }
    if (name === 'snoise') {
        const seed = at(3, 0)
        if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) fail('snoise() seed must be a static uint32', fields[3])
        return expression(name, [at(0), at(1, 0), at(2, 0), seed], loc)
    }
    let color
    if (name === 'hsl') {
        color = expression(name, [at(0, 0), at(1, 1), at(2, 0.5)], loc)
    } else {
        const space = fields[3]?.value ?? 'linear'
        if (parameterIndex(['linear', 'srgb', 'hsl'], space) < 0 || (fields[3] && fields[3].type !== 'String')) {
            fail('colorMix() space must be "linear", "srgb" or "hsl"', fields[3])
        }
        color = expression(name, [vector(fields[0], 3), vector(fields[1], 3), at(2, 0.5), space], loc)
    }
    // Component bindings share the vector evaluation for the current sample.
    return isSceneSignal(color) ? mapDense([0, 1, 2], i => expression('component', [color, i], loc)) : color
}
