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
    const prev = effects
    effects = nextEffects
    try {
        return fn()
    } finally {
        effects = prev
    }
}
