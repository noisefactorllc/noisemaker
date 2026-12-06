const defaultOps = {}
let activeOps = defaultOps

export const ops = new Proxy(defaultOps, {
    get(_target, prop) {
        return activeOps[prop]
    },
    set(_target, prop, value) {
        activeOps[prop] = value
        return true
    },
    deleteProperty(_target, prop) {
        return delete activeOps[prop]
    },
    has(_target, prop) {
        return prop in activeOps
    },
    ownKeys() {
        return Reflect.ownKeys(activeOps)
    },
    getOwnPropertyDescriptor(_target, prop) {
        return Reflect.getOwnPropertyDescriptor(activeOps, prop)
    },
})

export function registerOp(name, spec) {
    activeOps[name] = spec
}

export function withOpsMap(nextOps, fn) {
    const prev = activeOps
    activeOps = nextOps
    try {
        return fn()
    } finally {
        activeOps = prev
    }
}
