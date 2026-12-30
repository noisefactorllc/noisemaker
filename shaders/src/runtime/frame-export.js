function validateAdapter(adapter) {
    if (!adapter || Array.isArray(adapter) || ArrayBuffer.isView(adapter) ||
        typeof adapter.createSlot !== 'function' ||
        typeof adapter.begin !== 'function' ||
        typeof adapter.poll !== 'function' ||
        typeof adapter.read !== 'function' ||
        typeof adapter.destroySlot !== 'function') {
        throw new TypeError('Frame export adapter must implement createSlot, begin, poll, read, and destroySlot')
    }
}

export class FrameExportQueue {
    constructor(adapter, options = {}) {
        validateAdapter(adapter)
        const opts = options && typeof options === 'object' && !Array.isArray(options) && !ArrayBuffer.isView(options) ? options : {}
        const rawSlots = Object.hasOwn(opts, 'slots') ? opts.slots : undefined
        const slots = rawSlots === undefined ? 3 : rawSlots
        const onError = Object.hasOwn(opts, 'onError') ? opts.onError : undefined
        if (!Number.isInteger(slots) || slots < 2 || slots > 8) {
            throw new RangeError('Frame export slots must be an integer from 2 through 8')
        }

        this.adapter = adapter
        this._onError = onError
        this._slots = Array.from({ __proto__: null, length: slots }, () => ({
            adapterSlot: null,
            created: false,
            pending: false,
            busy: false,
            sequence: 0,
            textureId: null,
            timestamp: undefined,
            onFrame: null,
            context: undefined
        }))
        this._configured = false
        this._closed = false
        this._closing = false
        this._backendLost = false
        this._generation = 0
        this._sequence = 0
        this.stats = { accepted: 0, dropped: 0, completed: 0, failed: 0 }
    }

    get available() {
        if (!this._configured || this._closed) return false

        for (let i = 0; i < this._slots.length; i++) {
            if (Object.hasOwn(this._slots, i) && !this._slots[i].pending) return true
        }
        return false
    }

    configure(descriptor) {
        if (this._closed) return

        const gen = ++this._generation
        const adapter = this.adapter
        this._configured = false
        const destroyResult = this._destroySlots(adapter, gen)
        if (destroyResult.hasError) throw destroyResult.error
        if (this._closed || this._generation !== gen) return

        try {
            for (let i = 0; i < this._slots.length; i++) {
                if (!Object.hasOwn(this._slots, i)) continue
                const record = this._slots[i]
                const adapterSlot = adapter.createSlot(i, descriptor)
                if (this._closed || this._generation !== gen) {
                    if (!this._backendLost) {
                        try {
                            adapter.destroySlot(adapterSlot)
                        } catch (cleanupError) {
                            this._report(cleanupError)
                        }
                    }
                    return
                }
                record.adapterSlot = adapterSlot
                record.created = true
            }
        } catch (error) {
            if (!this._closed && this._generation === gen) {
                const cleanupResult = this._destroySlots(adapter, gen)
                if (cleanupResult.hasError) this._report(cleanupResult.error)
            }
            throw error
        }
        if (this._closed || this._generation !== gen) return
        this._configured = true
    }

    enqueue(textureId, timestamp, onFrame, context) {
        if (typeof onFrame !== 'function') {
            throw new TypeError('Frame export callback must be a function')
        }
        if (!this._configured || this._closed) {
            this.stats.dropped++
            return false
        }

        let record = null
        for (let i = 0; i < this._slots.length; i++) {
            if (!Object.hasOwn(this._slots, i)) continue
            const slot = this._slots[i]
            if (!slot.pending) {
                record = slot
                break
            }
        }
        if (!record) {
            this.stats.dropped++
            return false
        }

        const gen = this._generation
        record.pending = true
        record.busy = true
        record.sequence = ++this._sequence
        record.textureId = textureId
        record.timestamp = timestamp
        record.onFrame = onFrame
        record.context = context
        try {
            this.adapter.begin(record.adapterSlot, textureId, timestamp)
        } catch (error) {
            if (this._closed || this._generation !== gen) return false
            this._release(record)
            this.stats.failed++
            this._report(error)
            return false
        }
        if (this._closed || !this._configured || this._generation !== gen) return false

        record.busy = false
        this.stats.accepted++
        return true
    }

    poll() {
        if (!this._configured || this._closed) return

        const gen = this._generation
        const adapter = this.adapter
        // Slot reuse changes physical order. Walk this bounded ring in capture order
        // without allocating a sorted copy or visiting replacements from callbacks.
        const last = this._sequence
        let visited = 0
        while (visited < last) {
            let record = null
            for (let i = 0; i < this._slots.length; i++) {
                if (!Object.hasOwn(this._slots, i)) continue
                const slot = this._slots[i]
                if (!slot.pending || slot.sequence <= visited || slot.sequence > last) continue
                if (!record || slot.sequence < record.sequence) record = slot
            }
            if (!record) break
            // A nested poll cannot consume a slot still being submitted or read.
            if (record.busy) return
            record.busy = true
            visited = record.sequence

            let frame
            let timestamp
            let onFrame
            let context
            try {
                const ready = adapter.poll(record.adapterSlot)
                if (this._closed || this._generation !== gen) return
                if (ready === false) {
                    record.busy = false
                    continue
                }
                if (ready !== true) {
                    throw new TypeError('Frame export adapter poll must return a boolean')
                }

                frame = adapter.read(record.adapterSlot)
                if (this._closed || this._generation !== gen) return
                timestamp = record.timestamp
                onFrame = record.onFrame
                context = record.context
            } catch (error) {
                if (this._closed || this._generation !== gen) return
                this._release(record)
                this.stats.failed++
                this._report(error)
                if (this._closed || this._generation !== gen) return
                continue
            }

            this._release(record)
            try {
                onFrame(frame, timestamp, context)
                this.stats.completed++
            } catch (error) {
                this.stats.failed++
                this._report(error)
            }
            if (this._closed || this._generation !== gen) return
        }
    }

    close(options = {}) {
        if (this._closed && !this._closing) return

        const opts = options && typeof options === 'object' && !Array.isArray(options) && !ArrayBuffer.isView(options) ? options : {}
        const backendLost = Object.hasOwn(opts, 'backendLost') && opts.backendLost === true
        if (this._closed) {
            // A destroySlot callback can report loss while teardown is in progress.
            if (this._closing && backendLost) {
                this._backendLost = true
                this._abandonSlots()
            }
            return
        }
        this._closed = true
        this._generation++
        this._backendLost = backendLost
        this._configured = false
        const adapter = this.adapter
        this.adapter = null
        let destroyResult = null
        if (this._backendLost) {
            this._abandonSlots()
        } else {
            this._closing = true
            try {
                destroyResult = this._destroySlots(adapter)
            } finally {
                this._closing = false
            }
        }
        if (destroyResult && destroyResult.hasError) throw destroyResult.error
    }

    _release(record) {
        record.busy = false
        record.pending = false
        record.textureId = null
        record.timestamp = undefined
        record.onFrame = null
        record.context = undefined
    }

    _drop(record) {
        if (record.pending) this.stats.dropped++
        this._release(record)
    }

    _destroySlots(adapter = this.adapter, expectedGen = undefined) {
        let hasError = false
        let firstError

        for (let i = 0; i < this._slots.length; i++) {
            if (expectedGen !== undefined && this._generation !== expectedGen) break
            if (!Object.hasOwn(this._slots, i)) continue
            const record = this._slots[i]
            if (!record.created) continue

            const adapterSlot = record.adapterSlot
            record.created = false
            record.adapterSlot = null
            this._drop(record)
            try {
                adapter.destroySlot(adapterSlot)
            } catch (error) {
                if (!hasError) {
                    hasError = true
                    firstError = error
                }
            }
        }
        return { hasError, error: firstError }
    }

    _abandonSlots() {
        for (let i = 0; i < this._slots.length; i++) {
            if (!Object.hasOwn(this._slots, i)) continue
            const record = this._slots[i]
            record.created = false
            record.adapterSlot = null
            this._drop(record)
        }
    }

    _report(error) {
        if (typeof this._onError !== 'function') return
        try {
            this._onError(error)
        } catch {
            // Export error reporters are isolated from queue progress.
        }
    }
}
