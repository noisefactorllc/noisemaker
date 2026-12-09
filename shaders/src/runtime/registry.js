const defaultEffects = new Map()
let effects = defaultEffects

export function registerEffect(name, definition) {
    effects.set(name, definition)
}

export function unregisterEffect(name) {
    return effects.delete(name)
}

export function getEffect(name) {
    return effects.get(name)
}

export function getAllEffects() {
    return effects
}

export function withEffectsMap(nextEffects, fn) {
    if (!nextEffects || typeof nextEffects.get !== 'function' || typeof nextEffects.set !== 'function' || typeof nextEffects.delete !== 'function') {
        throw new TypeError('withEffectsMap requires a Map-compatible effects store')
    }
    if (typeof fn !== 'function') {
        throw new TypeError('withEffectsMap requires a callback function')
    }
    const prev = effects
    effects = nextEffects
    try {
        return fn()
    } finally {
        effects = prev
    }
}
