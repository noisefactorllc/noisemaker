const defaultOps = Object.create(null)
let activeOps = defaultOps

export const ops = new Proxy(defaultOps, {
    get(_target, prop) {
        return Object.hasOwn(activeOps, prop) ? activeOps[prop] : undefined
    },
    set(_target, prop, value) {
        if (prop === '__proto__' || !Object.hasOwn(activeOps, prop)) {
            Object.defineProperty(activeOps, prop, {
                __proto__: null,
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
        const desc = Reflect.getOwnPropertyDescriptor(activeOps, prop)
        if (!desc) return undefined
        return { __proto__: null, ...desc, configurable: true }
    },
    defineProperty(_target, prop, descriptor) {
        // A permanent entry on the proxy target cannot disappear in another scope.
        if (descriptor.configurable === false ||
            (activeOps === _target && descriptor.configurable === undefined && !Object.hasOwn(activeOps, prop))) return false
        return Reflect.defineProperty(activeOps, prop, { __proto__: null, ...descriptor })
    },
    preventExtensions() {
        return false
    },
})

export function registerOp(name, spec) {
    if (typeof name !== 'string' || !name) return
    if (!spec || typeof spec !== 'object' || Array.isArray(spec) || ArrayBuffer.isView(spec)) return
    ops[name] = spec
}

export function withOpsMap(nextOps, fn) {
    if (!nextOps || typeof nextOps !== 'object' || Array.isArray(nextOps) || ArrayBuffer.isView(nextOps)) {
        throw new TypeError('withOpsMap requires a non-null object map')
    }
    if (typeof fn !== 'function') {
        throw new TypeError('withOpsMap requires a callback function')
    }
    const prev = activeOps
    activeOps = nextOps
    try {
        return fn()
    } finally {
        activeOps = prev
    }
}
