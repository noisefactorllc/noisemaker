const EMPTY_DESCRIPTOR = Object.freeze({})
const MAP_CLEAR = Map.prototype.clear
const MAP_DELETE = Map.prototype.delete
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const SET_ADD = Set.prototype.add
const SET_DELETE = Set.prototype.delete
const SET_HAS = Set.prototype.has

function normalizeDescriptor(descriptor) {
    return descriptor === undefined ? EMPTY_DESCRIPTOR : descriptor
}

function writeRegistration(registrations, index, registration) {
    Object.defineProperty(registrations, index, {
        __proto__: null,
        value: registration, writable: true, configurable: true, enumerable: true
    })
}

function validateSink(sink) {
    if (!sink || Array.isArray(sink) || ArrayBuffer.isView(sink) ||
        typeof sink.configure !== 'function' || typeof sink.submit !== 'function' || typeof sink.close !== 'function') {
        throw new TypeError('Sink must implement configure, submit, and close')
    }
}

export class CanvasSink {
    /**
     * @param {object} backend
     * @param {function(): (string|null)} [gamutOf] - The current program's gamut directive, which present reads
     */
    constructor(backend, gamutOf = () => null) {
        if (!backend || Array.isArray(backend) || ArrayBuffer.isView(backend) || typeof backend.present !== 'function') {
            throw new TypeError('CanvasSink requires a backend with present()')
        }
        this.backend = backend
        this._gamutOf = typeof gamutOf === 'function' ? gamutOf : () => null
        this.descriptor = EMPTY_DESCRIPTOR
        this.closed = false
    }

    configure(descriptor) {
        if (this.closed) return
        this.descriptor = normalizeDescriptor(descriptor)
    }

    submit(textureId, time) {
        if (this.closed) return false
        this.backend.present(textureId, { gamut: this._gamutOf() ?? null })
        return true
    }

    close() {
        if (this.closed) return
        this.closed = true
    }
}

export class SinkManager {
    constructor(options = {}) {
        const opts = options && typeof options === 'object' && !Array.isArray(options) && !ArrayBuffer.isView(options) ? options : {}
        const onError = Object.hasOwn(opts, 'onError') ? opts.onError : undefined
        this._onError = onError
        this._registrations = []
        this._registrationsBySink = new Map()
        this._pendingAdds = new Set()
        this._stats = new Map()
        this._descriptor = EMPTY_DESCRIPTOR
        this._configured = false
        this._configGeneration = 0
        this._closed = false
        this._closeOptions = undefined
        this._iterationDepth = 0
        this._hasTombstones = false
    }

    get stats() {
        return this._stats
    }

    add(sink) {
        if (this._closed) {
            throw new Error('SinkManager is closed')
        }

        validateSink(sink)
        if (this._closed) throw new Error('SinkManager is closed')

        if (MAP_HAS.call(this._registrationsBySink, sink) || SET_HAS.call(this._pendingAdds, sink)) {
            throw new Error('Sink is already registered')
        }

        let configuredGeneration = 0
        if (this._configured) {
            SET_ADD.call(this._pendingAdds, sink)
            try {
                while (!this._closed && configuredGeneration < this._configGeneration) {
                    const configure = sink.configure
                    if (this._closed) break
                    configuredGeneration = this._configGeneration
                    Reflect.apply(configure, sink, [this._descriptor])
                }
            } finally {
                SET_DELETE.call(this._pendingAdds, sink)
                if (this._closed) {
                    try {
                        sink.close(this._closeOptions)
                    } catch {
                        // Preserve the configuration or closed-manager error.
                    }
                }
            }
            if (this._closed) throw new Error('SinkManager is closed')
        }

        const registration = {
            sink,
            stats: { accepted: 0, dropped: 0, failed: 0 },
            active: true,
            configuredGeneration
        }
        writeRegistration(this._registrations, this._registrations.length, registration)
        MAP_SET.call(this._registrationsBySink, sink, registration)
        MAP_SET.call(this._stats, sink, registration.stats)

        let removed = false
        return () => {
            if (removed) return
            removed = true
            this._removeRegistration(registration)
        }
    }

    remove(sink) {
        this._removeRegistration(MAP_GET.call(this._registrationsBySink, sink))
    }

    _removeRegistration(registration) {
        // During shutdown close() owns the remaining callbacks and their loss options.
        if (this._closed || !registration || !registration.active) return

        const sink = registration.sink
        registration.active = false
        this._hasTombstones = true
        if (MAP_GET.call(this._registrationsBySink, sink) === registration) {
            MAP_DELETE.call(this._registrationsBySink, sink)
            MAP_DELETE.call(this._stats, sink)
        }
        registration.sink = null

        try {
            sink.close()
        } finally {
            if (this._iterationDepth === 0) {
                this._compactRegistrations()
            }
        }
    }

    _compactRegistrations() {
        if (!this._hasTombstones) return

        let writeIndex = 0
        for (let readIndex = 0; readIndex < this._registrations.length; readIndex++) {
            if (!Object.hasOwn(this._registrations, readIndex)) continue
            const registration = this._registrations[readIndex]
            if (registration.active) {
                writeRegistration(this._registrations, writeIndex, registration)
                writeIndex++
            }
        }
        this._registrations.length = writeIndex
        this._hasTombstones = false
    }

    configure(descriptor) {
        if (this._closed) return

        const normalized = normalizeDescriptor(descriptor)
        const generation = ++this._configGeneration
        this._descriptor = normalized
        this._configured = true

        const end = this._registrations.length
        this._iterationDepth++
        try {
            for (let i = 0; i < end; i++) {
                if (this._closed || this._configGeneration !== generation) break
                if (!Object.hasOwn(this._registrations, i)) continue
                const registration = this._registrations[i]
                if (!registration.active || registration.configuredGeneration >= generation) continue
                const sink = registration.sink
                registration.configuredGeneration = generation

                try {
                    const configure = sink.configure
                    if (!registration.active || this._configGeneration !== generation) continue
                    Reflect.apply(configure, sink, [normalized])
                } catch (error) {
                    registration.stats.failed++
                    if (typeof this._onError === 'function') {
                        try {
                            this._onError(error, sink)
                        } catch {
                            // Sink error reporters are isolated from rendering.
                        }
                    }
                }
            }
        } finally {
            this._iterationDepth--
            if (this._iterationDepth === 0) {
                this._compactRegistrations()
            }
        }
    }

    /**
     * Report whether any active sink asks the renderer to skip drawing the
     * next frame, for example while its encoder works through a backlog.
     * Sinks opt in with an optional deferRender() method. A throwing sink is
     * counted as failed, reported, and does not defer rendering. A deferred
     * frame is not drawn at all, so the on-screen canvas also holds its image.
     * @returns {boolean}
     */
    shouldDeferRender() {
        if (this._closed) return false

        const end = this._registrations.length
        this._iterationDepth++
        try {
            for (let i = 0; i < end && !this._closed; i++) {
                if (!Object.hasOwn(this._registrations, i)) continue
                const registration = this._registrations[i]
                if (!registration.active) continue
                const sink = registration.sink
                try {
                    const deferRender = sink.deferRender
                    if (!registration.active || typeof deferRender !== 'function') continue
                    if (Reflect.apply(deferRender, sink, []) === true && registration.active) return true
                } catch (error) {
                    registration.stats.failed++
                    if (typeof this._onError === 'function') {
                        try {
                            this._onError(error, sink)
                        } catch {
                            // Sink error reporters are isolated from rendering.
                        }
                    }
                }
            }
            return false
        } finally {
            this._iterationDepth--
            if (this._iterationDepth === 0) {
                this._compactRegistrations()
            }
        }
    }

    submit(textureId, timestamp) {
        if (this._closed) return

        const end = this._registrations.length
        this._iterationDepth++
        try {
            for (let i = 0; i < end && !this._closed; i++) {
                if (!Object.hasOwn(this._registrations, i)) continue
                const registration = this._registrations[i]
                if (!registration.active) continue
                const sink = registration.sink
                let result

                try {
                    const submit = sink.submit
                    if (!registration.active) continue
                    result = Reflect.apply(submit, sink, [textureId, timestamp])
                } catch (error) {
                    registration.stats.failed++
                    if (typeof this._onError === 'function') {
                        try {
                            this._onError(error, sink)
                        } catch {
                            // Sink error reporters are isolated from rendering.
                        }
                    }
                    continue
                }

                if (result === true) {
                    registration.stats.accepted++
                } else if (result === false) {
                    registration.stats.dropped++
                }
            }
        } finally {
            this._iterationDepth--
            if (this._iterationDepth === 0) {
                this._compactRegistrations()
            }
        }
    }

    close(options) {
        if (this._closed) return

        this._closed = true
        this._closeOptions = options
        let hasError = false
        let firstError

        for (let i = 0; i < this._registrations.length; i++) {
            if (!Object.hasOwn(this._registrations, i)) continue
            const registration = this._registrations[i]
            if (!registration.active) continue
            const sink = registration.sink
            registration.active = false
            registration.sink = null

            try {
                sink.close(options)
            } catch (error) {
                if (!hasError) {
                    hasError = true
                    firstError = error
                }
            }
        }

        this._registrations.length = 0
        MAP_CLEAR.call(this._registrationsBySink)
        MAP_CLEAR.call(this._stats)
        this._hasTombstones = false

        if (hasError) throw firstError
    }
}
