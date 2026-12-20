import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
// import { Effect } from '../src/runtime/effect.js';

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function formatVal(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return '[unprintable]'
    }
}

/**
 * Test Harness for individual Effects.
 * Simulates the runtime environment for an effect.
 */
export class EffectHarness {
    constructor(effectDef) {
        if (
            !effectDef ||
            (typeof effectDef !== 'function' && (typeof effectDef !== 'object' || Array.isArray(effectDef)))
        ) {
            throw new TypeError('EffectHarness requires an effect class or plain object definition')
        }
        this.def = effectDef
        this.instance = null

        // If the definition is a class, we need to instantiate it to access its properties (name, passes, etc.)
        if (typeof this.def === 'function') {
            try {
                this.instance = new this.def()
            } catch (e) {
                console.warn("Could not instantiate effect class for inspection:", e)
            }
        } else {
            this.instance = this.def
        }

        this.context = {
            time: 0,
            delta: 0.016,
            uniforms: {}
        }
    }

    validate() {
        // Validate the instance, not the class constructor
        const target = this.instance || this.def
        const errors = validateEffectDefinition(target)
        if (errors.length > 0) {
            throw new Error(`Effect Validation Failed:\n${errors.join('\n')}`)
        }
        return true
    }

    mount() {
        // Instance already created in constructor if possible
        if (!this.instance && typeof this.def === 'function') {
             this.instance = new this.def()
        }
        if (!isPlainRecord(this.instance)) {
            throw new TypeError('EffectHarness requires an effect instance before mount()')
        }

        // Initialize default uniforms from globals
        const globals = ownProp(this.instance, 'globals')
        if (isPlainRecord(globals)) {
            Object.entries(globals).forEach(([key, spec]) => {
                if (isPlainRecord(spec) && Object.hasOwn(spec, 'default')) {
                    Object.defineProperty(this.context.uniforms, key, {
                        value: spec.default,
                        enumerable: true,
                        writable: true,
                        configurable: true,
                    })
                }
            })
        }

        if (typeof this.instance.onInit === 'function') {
            this.instance.onInit()
        }
    }

    update(dt = 0.016) {
        if (typeof dt !== 'number' || !Number.isFinite(dt) || dt < 0) {
            throw new RangeError(`EffectHarness.update requires a non-negative finite dt (got ${formatVal(dt)})`)
        }
        if (!isPlainRecord(this.instance)) {
            throw new TypeError('EffectHarness requires an effect instance before update()')
        }
        const nextTime = this.context.time + dt
        if (!Number.isFinite(nextTime)) {
            throw new RangeError(`EffectHarness.update time overflowed finite bounds (dt=${formatVal(dt)})`)
        }
        this.context.time = nextTime
        this.context.delta = dt

        let runtimeUniforms = {}
        if (typeof this.instance.onUpdate === 'function') {
            const updated = this.instance.onUpdate(this.context)
            if (isPlainRecord(updated)) {
                runtimeUniforms = updated
            }
        }

        // Merge runtime uniforms with global uniforms
        return { ...this.context.uniforms, ...runtimeUniforms }
    }

    destroy() {
        if (this.instance && typeof this.instance.onDestroy === 'function') {
            this.instance.onDestroy()
        }
    }
}
