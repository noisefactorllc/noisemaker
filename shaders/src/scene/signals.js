import { colorMix, hexRgb, hsl } from './colors.js'
import { snoise } from './signal-noise.js'
import { SIGNAL_PARAMETERS, MATH_ARITY } from './signal-specs.js'

export function isSceneSignal(value) {
    return Boolean(
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.hasOwn(value, 'type') &&
        value.type === 'SceneSignal' &&
        Object.hasOwn(value, 'op') &&
        typeof value.op === 'string' &&
        Object.hasOwn(value, 'args') &&
        Array.isArray(value.args)
    )
}

function diagnostic(ErrorType, message, loc) {
    const line = loc?.line ?? 0
    const col = loc?.col ?? 0
    const error = new ErrorType(`${message} at line ${line} col ${col}`)
    error.code = ErrorType === RangeError ? 'ERR_SCENE_SIGNAL_RANGE' : 'ERR_SCENE_SIGNAL_TYPE'
    error.loc = { line, col }
    return error
}

function compute(op, args, loc) {
    const [a, b, c, d] = args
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
            if (Object.hasOwn(MATH_ARITY, op)) return Math[op](...args)
            throw diagnostic(TypeError, `Unknown scene operation '${op}'`, loc)
    }
}

function hasOwnFiniteNumbers(arr) {
    for (let i = 0; i < arr.length; i++) {
        if (!Object.hasOwn(arr, i) || !Number.isFinite(arr[i])) return false
    }
    return true
}

function someOwnElement(arr, predicate) {
    for (let i = 0; i < arr.length; i++) {
        if (Object.hasOwn(arr, i) && predicate(arr[i])) return true
    }
    return false
}

function mapOwnElements(arr, fn) {
    const out = new Array(arr.length)
    for (let i = 0; i < arr.length; i++) {
        out[i] = Object.hasOwn(arr, i) ? fn(arr[i]) : undefined
    }
    return out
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
    if (op !== 'time' && op !== 'binder' && !someOwnElement(args, v => Array.isArray(v) ? someOwnElement(v, isSceneSignal) : isSceneSignal(v))) {
        return checked(op, args, loc)
    }
    const signal = { type: 'SceneSignal', op, args: Object.freeze(args) }
    Object.defineProperty(signal, 'loc', { value: Object.freeze({ line: loc?.line ?? 0, col: loc?.col ?? 0 }) })
    return Object.freeze(signal)
}

export function binderSignal(name, prop, loc) {
    return expression('binder', [name, prop], loc)
}

export function hasBinderSignal(value) {
    if (Array.isArray(value)) return someOwnElement(value, hasBinderSignal)
    if (!isSceneSignal(value)) return false
    if (value.op === 'binder') return true
    return someOwnElement(value.args, hasBinderSignal)
}

export function hasTimeSignal(value) {
    if (Array.isArray(value)) return someOwnElement(value, hasTimeSignal)
    if (!isSceneSignal(value)) return false
    if (value.op === 'time') return true
    return someOwnElement(value.args, hasTimeSignal)
}

function readBinder(signal, binders) {
    const [name, prop] = signal.args
    const entry = binders && typeof binders === 'object' && !Array.isArray(binders) && Object.hasOwn(binders, name)
        ? binders[name]
        : null
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !Object.hasOwn(entry, prop)) {
        throw diagnostic(ReferenceError, `Iterate binder '${name}.${prop}' is not bound`, signal.loc)
    }
    return entry[prop]
}

export function bindSignal(signal, binders, cache = new Map()) {
    if (!isSceneSignal(signal)) return signal
    if (cache.has(signal)) return cache.get(signal)
    let value
    if (signal.op === 'time') {
        value = signal
    } else if (signal.op === 'binder') {
        value = readBinder(signal, binders)
    } else {
        const resolve = v => isSceneSignal(v) ? bindSignal(v, binders, cache) : v
        const args = mapOwnElements(signal.args, v => Array.isArray(v) ? mapOwnElements(v, resolve) : resolve(v))
        value = expression(signal.op, args, signal.loc)
    }
    cache.set(signal, value)
    return value
}

export function evaluateSignal(signal, phase, cache = new Map(), binders = null) {
    if (cache.has(signal)) return cache.get(signal)
    let value
    if (signal.op === 'time') {
        value = phase
    } else if (signal.op === 'binder') {
        value = readBinder(signal, binders)
    } else {
        const resolve = v => isSceneSignal(v) ? evaluateSignal(v, phase, cache, binders) : v
        const args = mapOwnElements(signal.args, v => Array.isArray(v) ? mapOwnElements(v, resolve) : resolve(v))
        value = checked(signal.op, args, signal.loc)
    }
    cache.set(signal, value)
    return value
}

/** Resolve nested AST values through the scene compiler, including lexical binders. */
export function compileSignal(node, read, anchor) {
    const loc = node.loc ?? anchor.loc
    const fail = (message, arg) => { throw diagnostic(TypeError, message, arg?.loc ?? loc) }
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

    const { name, args = [], kwargs = {} } = node
    if (Object.hasOwn(MATH_ARITY, name)) {
        const count = MATH_ARITY[name]
        if (args.length !== count || Object.keys(kwargs).length) fail(`${name}() expects ${count} positional arguments`)
        return expression(name, args.map(number), loc)
    }
    if (!Object.hasOwn(SIGNAL_PARAMETERS, name)) fail(`Unknown scene signal '${name}'`)
    const keys = SIGNAL_PARAMETERS[name]
    if (args.length > keys.length) fail(`Too many arguments to ${name}()`)
    for (const key of Object.keys(kwargs)) {
        const i = keys.indexOf(key)
        if (i < 0) fail(`Unknown ${name}() argument '${key}'`, kwargs[key])
        if (i < args.length) fail(`Duplicate ${name}() argument '${key}'`, kwargs[key])
    }
    const fields = keys.map((k, i) => args[i] ?? kwargs[k])
    const at = (i, fallback) => {
        if (fields[i]) return number(fields[i])
        if (fallback !== undefined) return fallback
        fail(`${name}() requires ${keys[i]}`)
    }
    const vector = (arg, width) => {
        if (!arg) fail(`${name}() requires a vector`)
        if (arg.type === 'Color' && width === 3 && arg.value[3] === 1 && !arg.hasAlpha) {
            return Object.freeze(hexRgb(arg.value))
        }
        const value = arg.type === 'Call' && arg.name === 'vec' + width && !arg.kwargs
            ? arg.args.map(number) : read(arg, anchor)
        if (!Array.isArray(value) || value.length !== width) fail(`${name}() requires a vec${width}`, arg)
        return Object.freeze(value.map(component => scalar(component, arg)))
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
        if (!['linear', 'srgb', 'hsl'].includes(space) || (fields[3] && fields[3].type !== 'String')) {
            fail('colorMix() space must be "linear", "srgb" or "hsl"', fields[3])
        }
        color = expression(name, [vector(fields[0], 3), vector(fields[1], 3), at(2, 0.5), space], loc)
    }
    // Component bindings share the vector evaluation for the current sample.
    return isSceneSignal(color) ? [0, 1, 2].map(i => expression('component', [color, i], loc)) : color
}
