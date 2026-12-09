const defaultOps = Object.create(null)
let activeOps = defaultOps

export const ops = new Proxy(defaultOps, {
    get(_target, prop) {
        return Object.hasOwn(activeOps, prop) ? activeOps[prop] : undefined
    },
    set(_target, prop, value) {
        if (prop === '__proto__') {
            Object.defineProperty(activeOps, prop, {
                value,
                writable: true,
                enumerable: true,
                configurable: true,
            })
        } else {
            activeOps[prop] = value
        }
        return true
    },
    deleteProperty(_target, prop) {
        return delete activeOps[prop]
    },
    has(_target, prop) {
        return Object.hasOwn(activeOps, prop)
    },
    ownKeys() {
        return Reflect.ownKeys(activeOps)
    },
    getOwnPropertyDescriptor(_target, prop) {
        return Reflect.getOwnPropertyDescriptor(activeOps, prop)
    },
})

export function registerOp(name, spec) {
    ops[name] = spec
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
