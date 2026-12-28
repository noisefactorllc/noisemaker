// Keyword order is shared by the parser, scene compiler and source emitter.
export const SIGNAL_PARAMETERS = Object.freeze({
    map: Object.freeze(['x', 'from', 'to', 'clamp']),
    snoise: Object.freeze(['x', 'y', 'z', 'seed']),
    hsl: Object.freeze(['h', 's', 'l']),
    colorMix: Object.freeze(['a', 'b', 'amount', 'space'])
})

export const STATEFUL_PARAMETERS = Object.freeze({
    interp: Object.freeze(['from', 'to', 't', 'curve']),
    smooth: Object.freeze(['input', 'tau', 'initial']),
    inertia: Object.freeze(['input', 'stiffness', 'damping', 'initial']),
    pulse: Object.freeze(['input', 'edge']),
    hold: Object.freeze(['input', 'trigger', 'initial']),
    counter: Object.freeze(['trigger', 'min', 'max', 'initial', 'step', 'wrap', 'reset']),
    integrate: Object.freeze(['input', 'initial', 'min', 'max', 'wrap']),
    select: Object.freeze(['index', 'values'])
})

export function isStatefulSignalCall(name) {
    return typeof name === 'string' && Object.hasOwn(STATEFUL_PARAMETERS, name)
}

export const MATH_ARITY = Object.freeze({
    sin: 1, cos: 1, tan: 1, abs: 1, sqrt: 1, floor: 1, ceil: 1, round: 1, fract: 1,
    min: 2, max: 2, pow: 2
})

export function isSignalCall(name) {
    return typeof name === 'string' && (Object.hasOwn(MATH_ARITY, name) || Object.hasOwn(SIGNAL_PARAMETERS, name) || isStatefulSignalCall(name))
}
