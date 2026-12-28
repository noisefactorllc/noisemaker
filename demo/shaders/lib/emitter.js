/**
 * Lightweight event emitter for ProgramState
 *
 * Provides on/off/emit pattern without DOM dependencies,
 * enabling use in Node.js for testing and SSR.
 *
 * @module lib/emitter
 */

function formatEventName(event) {
    if (typeof event === 'string') return event
    if (typeof event === 'symbol') return event.toString()
    try {
        return String(event)
    } catch {
        try {
            return Object.prototype.toString.call(event)
        } catch {
            return '[unformattable event]'
        }
    }
}

export class Emitter {
    #listeners = new Map()
    #onceOriginals = new WeakMap()

    /**
     * Subscribe to an event
     * @param {string} event - Event name
     * @param {function} callback - Handler function
     */
    on(event, callback) {
        if (typeof callback !== 'function') {
            throw new TypeError('Emitter.on requires a function callback')
        }
        if (!this.#listeners.has(event)) {
            this.#listeners.set(event, new Set())
        }
        this.#listeners.get(event).add(callback)
    }

    /**
     * Unsubscribe from an event
     * @param {string} event - Event name
     * @param {function} callback - Handler to remove
     */
    off(event, callback) {
        const handlers = this.#listeners.get(event)
        if (!handlers || typeof callback !== 'function') return
        handlers.delete(callback)
        for (const handler of [...handlers]) {
            if (this.#onceOriginals.get(handler) === callback) {
                handlers.delete(handler)
            }
        }
        if (handlers.size === 0) {
            this.#listeners.delete(event)
        }
    }

    /**
     * Subscribe to an event (one-time)
     * @param {string} event - Event name
     * @param {function} callback - Handler function
     */
    once(event, callback) {
        if (typeof callback !== 'function') {
            throw new TypeError('Emitter.once requires a function callback')
        }
        const wrapper = (data) => {
            this.off(event, wrapper)
            callback(data)
        }
        this.#onceOriginals.set(wrapper, callback)
        this.on(event, wrapper)
    }

    /**
     * Emit an event to all subscribers
     * @param {string} event - Event name
     * @param {*} data - Event payload
     */
    emit(event, data) {
        const handlers = this.#listeners.get(event)
        if (!handlers) return
        const snapshot = [...handlers]
        for (const handler of snapshot) {
            const current = this.#listeners.get(event)
            if (current !== handlers || !current.has(handler)) continue
            try {
                handler(data)
            } catch (err) {
                console.error(`[Emitter] Error in ${formatEventName(event)} handler:`, err)
            }
        }
    }

    /**
     * Remove all listeners for an event (or all events)
     * @param {string} [event] - Event name (omit to clear all)
     */
    removeAllListeners(event) {
        if (event !== undefined) {
            this.#listeners.delete(event)
        } else {
            this.#listeners.clear()
        }
    }
}
