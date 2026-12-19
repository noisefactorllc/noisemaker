import { colorMix, hexRgb, hsl } from './colors.js'
import { snoise } from './signal-noise.js'
import { SIGNAL_PARAMETERS, MATH_ARITY } from './signal-specs.js'

export function isSceneSignal(value) {
    return value?.type === 'SceneSignal' && typeof value.op === 'string' && Array.isArray(value.args)
}

function diagnostic(ErrorType, message, loc) {
    const error = new ErrorType(`${message} at line ${loc.line} col ${loc.col}`)
    error.code = ErrorType === RangeError ? 'ERR_SCENE_SIGNAL_RANGE' : 'ERR_SCENE_SIGNAL_TYPE'
    error.loc = loc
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
            const fraction = (a - b[0]) / (b[1] - b[0])
            const amount = d ? Math.max(0, Math.min(1, fraction)) : fraction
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

function checked(op, args, loc) {
    const value = compute(op, args, loc)
    if (!(Array.isArray(value) ? value.every(Number.isFinite) : Number.isFinite(value))) {
        throw diagnostic(RangeError, `Scene signal '${op}' produced a non-finite result`, loc)
    }
    return value
}

// Fold closed subtrees with the same operations used by the live evaluator.
// Keep data only in the scene IR so a saved tree never carries executable code.
function expression(op, args, loc) {
    if (op !== 'time' && !args.some(v => Array.isArray(v) ? v.some(isSceneSignal) : isSceneSignal(v))) {
        return checked(op, args, loc)
    }
    const signal = { type: 'SceneSignal', op, args: Object.freeze(args) }
    Object.defineProperty(signal, 'loc', { value: Object.freeze({ ...loc }) })
    return Object.freeze(signal)
}

export function evaluateSignal(signal, phase, cache = new Map()) {
    if (cache.has(signal)) return cache.get(signal)
    const resolve = v => isSceneSignal(v) ? evaluateSignal(v, phase, cache) : v
    const args = signal.args.map(v => Array.isArray(v) ? v.map(resolve) : resolve(v))
    const value = signal.op === 'time' ? phase : checked(signal.op, args, signal.loc)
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
