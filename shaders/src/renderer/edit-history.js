const routes = new Set().add('controls').add('dsl').add('nodes').add('host').add('mcp')
const SET_HAS = Set.prototype.has
const encoder = new TextEncoder()

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function appendOwnArrayItem(target, value) {
    Object.defineProperty(target, target.length, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true
    })
}

function checkRoute(route) {
    if (!SET_HAS.call(routes, route)) throw new TypeError('Unknown edit route')
}

function program(dsl) {
    if (typeof dsl !== 'string') throw new TypeError('Expected authored DSL text')
    return dsl
}

/**
 * Authored edits for a live renderer with a program open. Ordinary calls to
 * renderer.compile() stay outside history. Each operation settles after its
 * compile, so the next operation observes the accepted program and cursor.
 */
export class EditHistory {
    #renderer
    #maxEntries
    #maxBytes
    #records = []
    #bytes = 0
    #cursor = 0
    #revision = 0
    #gesture = null
    #pending = Promise.resolve()

    constructor(renderer, options = {}) {
        if (!isRecord(renderer)) throw new TypeError('Expected a renderer object')
        const opts = isRecord(options) ? options : {}
        const rawMaxEntries = Object.hasOwn(opts, 'maxEntries') ? opts.maxEntries : undefined
        const rawMaxBytes = Object.hasOwn(opts, 'maxBytes') ? opts.maxBytes : undefined
        const maxEntries = rawMaxEntries === undefined ? 100 : rawMaxEntries
        const maxBytes = rawMaxBytes === undefined ? 8 * 1024 * 1024 : rawMaxBytes
        program(renderer.currentDsl)
        if (typeof renderer.compile !== 'function') throw new TypeError('Expected a renderer with compile()')
        if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0 || !Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
            throw new RangeError('History limits must be positive integers')
        }
        this.#renderer = renderer
        this.#maxEntries = maxEntries
        this.#maxBytes = maxBytes
    }

    /** A snapshot including redo entries. The cursor counts the applied prefix. */
    get entries() {
        const result = []
        for (let i = 0; i < this.#records.length; i++) {
            appendOwnArrayItem(result, this.#records[i].entry)
        }
        return result
    }

    get cursor() {
        return this.#cursor
    }

    #run(action, duringGesture = false) {
        const result = this.#pending.then(() => {
            if (Boolean(this.#gesture) !== duringGesture) {
                throw new Error(duringGesture ? 'No active gesture' : 'Finish the active gesture first')
            }
            return action()
        })
        // A rejected edit reports its diagnostic to its caller and leaves the
        // session available for the next edit.
        this.#pending = result.then(() => {}, () => {})
        return result
    }

    #checkRevision() {
        if (this.#revision === Number.MAX_SAFE_INTEGER) throw new RangeError('Edit history revision limit reached')
    }

    #record(route, before, after, revision = this.#revision + 1) {
        if (before === after) return null
        const entry = Object.freeze({ revision, route, before, after })
        const size = encoder.encode(JSON.stringify(entry)).byteLength
        // An unrelated program opened directly on the renderer starts a new
        // chain. Discard redo only once a new edit has succeeded.
        const keep = this.#cursor > 0 && this.#records[this.#cursor - 1].entry.after === before ? this.#cursor : 0
        for (let i = keep; i < this.#records.length; i++) {
            this.#bytes -= this.#records[i].size
        }
        this.#records.length = keep
        appendOwnArrayItem(this.#records, { entry, size })
        this.#bytes += size
        let drop = 0
        while (this.#records.length - drop > this.#maxEntries || this.#bytes > this.#maxBytes) {
            this.#bytes -= this.#records[drop].size
            drop++
        }
        if (drop > 0) {
            const retained = []
            for (let i = drop; i < this.#records.length; i++) {
                appendOwnArrayItem(retained, this.#records[i])
            }
            this.#records = retained
        }
        this.#cursor = this.#records.length
        this.#revision = revision
        return this.#cursor ? entry : null
    }

    async #apply(dsl) {
        const pipeline = await this.#renderer.compile(program(dsl))
        return pipeline !== null && this.#renderer.currentDsl === dsl
    }

    commit(dsl, route) {
        return this.#run(async () => {
            checkRoute(route)
            const before = program(this.#renderer.currentDsl)
            if (before === dsl) return null
            this.#checkRevision()
            if (!await this.#apply(dsl)) return null
            return this.#record(route, before, dsl)
        })
    }

    beginGesture(route) {
        return this.#run(() => {
            checkRoute(route)
            this.#checkRevision()
            const before = program(this.#renderer.currentDsl)
            this.#gesture = { route, before, after: before }
        })
    }

    updateGesture(dsl) {
        return this.#run(async () => {
            // The host may have opened a different program since the last accepted update.
            if (this.#renderer.currentDsl !== this.#gesture.after) return
            // A queued open can already show its proposed text when this compile settles.
            // Keep the accepted endpoint in case that open fails. endGesture checks it again.
            const pipeline = await this.#renderer.compile(program(dsl))
            if (pipeline !== null) this.#gesture.after = dsl
        }, true)
    }

    endGesture() {
        return this.#run(() => {
            const { route, before, after } = this.#gesture
            this.#gesture = null
            if (this.#renderer.currentDsl !== after) return null
            return this.#record(route, before, after)
        }, true)
    }

    undo() {
        return this.#move(-1)
    }

    redo() {
        return this.#move(1)
    }

    #move(direction) {
        return this.#run(async () => {
            const undo = direction < 0
            const index = undo ? this.#cursor - 1 : this.#cursor
            if (!Object.hasOwn(this.#records, index)) return null
            const { entry } = this.#records[index]
            if (this.#renderer.currentDsl !== (undo ? entry.after : entry.before)) return null
            if (!await this.#apply(undo ? entry.before : entry.after)) return null
            this.#cursor += direction
            return entry
        })
    }

    /** Validate the entire chain first. A compile failure keeps the accepted prefix. */
    async replay(entries) {
        if (!Array.isArray(entries)) throw new TypeError('Expected an array of edit history entries')
        const entryCount = entries.length
        if (!Number.isSafeInteger(entryCount) || entryCount < 0 || entryCount > 0xffffffff) {
            throw new RangeError('Invalid edit history entries length')
        }
        const chain = []
        for (let i = 0; i < entryCount; i++) {
            const entry = Object.hasOwn(entries, i) ? entries[i] : undefined
            if (!isRecord(entry)) throw new Error('Invalid edit history chain')
            const revision = Object.hasOwn(entry, 'revision') ? entry.revision : undefined
            const route = Object.hasOwn(entry, 'route') ? entry.route : undefined
            const before = Object.hasOwn(entry, 'before') ? entry.before : undefined
            const after = Object.hasOwn(entry, 'after') ? entry.after : undefined
            appendOwnArrayItem(chain, { revision, route, before, after })
        }
        return this.#run(async () => {
            if (this.#revision) throw new Error('Replay requires a fresh session')
            let source = this.#renderer.currentDsl
            let previous = 0
            for (let i = 0; i < chain.length; i++) {
                const { revision, route, before, after } = chain[i]
                checkRoute(route)
                if (!Number.isSafeInteger(revision) || revision <= previous || before !== source || before === after) {
                    throw new Error('Invalid edit history chain')
                }
                source = program(after)
                previous = revision
            }
            for (let i = 0; i < chain.length; i++) {
                const { revision, route, before, after } = chain[i]
                if (!await this.#apply(after)) return null
                this.#record(route, before, after, revision)
            }
            return this.#cursor
        })
    }
}
