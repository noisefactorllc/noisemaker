/**
 * The demo in package mode (index.html?package=1): one realm of the Portable
 * package viewer, demo/shaders/package.html.
 *
 * The viewer page owns hot reload. For each revision of a package it opens a
 * fresh realm, an iframe of this page, and sends it the revision's files as
 * bytes. The realm loads them through the public package API
 * (loadPortablePackage, then registerPortableEffect), compiles the package's
 * program in the demo, renders a frame, and reports whether it was accepted.
 * A realm loads one revision only: the engine's registries refuse a second
 * effect with the same name, so a new revision needs a new realm.
 *
 * Messages, all with `source: 'portable-viewer'`:
 *   realm to viewer: { type: 'ready' }
 *                    { type: 'accepted', revision, func, backend }
 *                    { type: 'failed', revision, error }, with a null
 *                      revision when the demo itself did not start
 *   viewer to realm: { type: 'edits', edits }, edits made while it loaded
 *                    { type: 'edit', revision, name, value }
 *   viewer to realm: { type: 'load', revision, files: [[path, ArrayBuffer]], edits }
 */

import { loadPortablePackage } from '../../../shaders/src/portable/package.js'
import { IDENTIFIER_PATTERN } from '../../../shaders/src/portable/grammar.js'
import { writeMigrationDirective } from '../../../shaders/src/lang/index.js'

const SOURCE = 'portable-viewer'
const IDENTIFIER = new RegExp(IDENTIFIER_PATTERN)

/** The language a backend name of the demo selects in a package. */
const PACKAGE_BACKEND = { glsl: 'webgl2', wgsl: 'webgpu' }

function isRecord(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

const isSharedBuffer = value => typeof SharedArrayBuffer === 'function' && value instanceof SharedArrayBuffer

/**
 * The program that shows a package: its defaultProgram, or, for a starter
 * without one, the effect alone (through render3d for a volume). It is a new
 * program on the 2.x line, so it carries the migration directive.
 */
export function packageProgram(definition, isStarter) {
    if (!isRecord(definition)) {
        throw new TypeError('packageProgram requires a definition object')
    }
    const defaultProgram = ownProp(definition, 'defaultProgram')
    if (typeof defaultProgram === 'string') {
        if (defaultProgram.includes('\0')) {
            throw new TypeError('packageProgram defaultProgram must not contain NUL bytes')
        }
        if (defaultProgram.trim()) return writeMigrationDirective(defaultProgram)
    }
    if (!isStarter) throw new Error('A portable filter or volume renderer needs a defaultProgram with its input chain.')
    const rawFunc = ownProp(definition, 'func')
    const func = typeof rawFunc === 'string' ? rawFunc.trim() : ''
    if (!func || func.includes('\0')) {
        throw new TypeError('packageProgram requires a non-empty string definition.func without NUL bytes for a starter without defaultProgram')
    }
    if (!IDENTIFIER.test(func)) throw new TypeError('packageProgram definition.func must be an identifier')
    const renderVolume = ownProp(definition, 'outputTex3d') ? '.render3d()' : ''
    return writeMigrationDirective(`search user, render\n${func}()${renderVolume}.write(o0)\nrender(o0)`)
}

function safeString(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    if (typeof value === 'bigint') return `${value}n`
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable value]'
        }
    }
}

function formatDiagnostic(entry) {
    if (entry && typeof entry === 'object') {
        try {
            if (typeof entry.message === 'string' && entry.message) return entry.message
        } catch {
            // Fall through to safe formatting on throwing message getter.
        }
        try {
            const json = JSON.stringify(entry)
            if (typeof json === 'string') return json
        } catch {
            // BigInt, cyclic reference, or throwing getter/toJSON.
        }
    }
    return safeString(entry)
}

/** The text of an error, with a package's diagnostics joined. */
export function errorText(error) {
    if (error && typeof error === 'object') {
        let diagnostics = null
        try {
            if (Array.isArray(error.diagnostics) && error.diagnostics.length) {
                diagnostics = error.diagnostics
            }
        } catch {
            // Fall through to error.message / safeString on throwing diagnostics getter.
        }
        if (diagnostics) {
            const parts = []
            let len = 0
            try {
                len = diagnostics.length >>> 0
            } catch {
                len = 0
            }
            for (let i = 0; i < len; i++) {
                let item
                try {
                    if (!Object.hasOwn(diagnostics, i)) {
                        parts.push(formatDiagnostic(undefined))
                        continue
                    }
                    item = diagnostics[i]
                } catch {
                    parts.push('[unformattable value]')
                    continue
                }
                parts.push(formatDiagnostic(item))
            }
            if (parts.length) return parts.join('; ')
        }
        try {
            if (typeof error.message === 'string' && error.message) return error.message
        } catch {
            // Fall through to safeString on throwing message getter.
        }
    }
    return safeString(error)
}

/**
 * Run this page as a realm of the package viewer.
 * @param {object} demo - The demo's renderer, UI controller and its compile
 *   step: { renderer, ui, compileDsl(dsl), setPaused(paused), setPausedTime(t) }
 */
export function startPackageRealm(demo) {
    if (!isRecord(demo)) {
        throw new TypeError('startPackageRealm requires a demo configuration object')
    }
    const renderer = ownProp(demo, 'renderer')
    const ui = ownProp(demo, 'ui')
    const compileDsl = typeof demo.compileDsl === 'function' ? (...args) => demo.compileDsl(...args) : null
    const setPaused = typeof demo.setPaused === 'function' ? (...args) => demo.setPaused(...args) : null
    const setPausedTime = typeof demo.setPausedTime === 'function' ? (...args) => demo.setPausedTime(...args) : undefined
    if (!isRecord(renderer) || !isRecord(ui) ||
        !isRecord(ui.programState) || typeof ui.programState.on !== 'function' ||
        typeof ui.programState.getStructure !== 'function' ||
        !compileDsl || !setPaused) {
        throw new TypeError('startPackageRealm requires renderer, ui (with programState), compileDsl, and setPaused')
    }
    if (typeof window === 'undefined' || !window || typeof location === 'undefined' || !location) {
        throw new Error('startPackageRealm requires a browser window and location')
    }
    const parent = window.parent !== window ? window.parent : null
    let disposed = false
    const post = message => {
        if (disposed) return
        if (typeof parent?.postMessage === 'function') {
            parent.postMessage({ source: SOURCE, ...message }, location.origin)
        }
    }
    // The demo sizes its canvas to its layout on a resize; its layout is
    // shown now, so size the canvas before the first frame.
    if (typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
        window.dispatchEvent(new Event('resize'))
    }
    let loading = null
    let func = null
    let revision = null
    let globals = {}

    // Apply the edits of earlier revisions on this package's steps, as a
    // control change applies them, and show them in the controls.
    function applyEdits(edits) {
        if (disposed || !func || !isRecord(edits)) return
        const structure = ui.programState.getStructure()
        if (!Array.isArray(structure)) return
        const steps = []
        for (let i = 0; i < structure.length; i++) {
            if (!Object.hasOwn(structure, i)) continue
            const entry = structure[i]
            if (isRecord(entry) && ownProp(entry, 'effectKey') === `user.${func}`) steps.push(entry)
        }
        const known = Object.entries(edits).filter(([name]) => Object.hasOwn(globals, name))
        if (!steps.length || !known.length) return
        if (typeof ui.programState.setValue !== 'function') return
        const apply = () => {
            for (const step of steps) {
                const stepIndex = ownProp(step, 'stepIndex')
                if (typeof stepIndex !== 'number' && typeof stepIndex !== 'string') continue
                for (const [name, value] of known) ui.programState.setValue(`step_${stepIndex}`, name, value)
            }
        }
        if (typeof ui.programState.batch === 'function') {
            ui.programState.batch(apply)
        } else {
            apply()
        }
        if (typeof ui._syncControlValuesFromState === 'function') {
            ui._syncControlValuesFromState()
        }
    }

    // Report an edit of the package's own step, so that the viewer can replay
    // it in the next revision's realm. Built-in effects keep their own values.
    const onStateChange = change => {
        if (disposed || !func || !isRecord(change)) return
        const stepKey = ownProp(change, 'stepKey')
        const paramName = ownProp(change, 'paramName')
        if (!stepKey || paramName === undefined) return
        const structure = ui.programState.getStructure()
        if (!Array.isArray(structure)) return
        let step = null
        for (let i = 0; i < structure.length; i++) {
            if (!Object.hasOwn(structure, i)) continue
            const entry = structure[i]
            if (!isRecord(entry)) continue
            const stepIndex = ownProp(entry, 'stepIndex')
            if ((typeof stepIndex === 'number' || typeof stepIndex === 'string') && `step_${stepIndex}` === stepKey) {
                step = entry
                break
            }
        }
        if (ownProp(step, 'effectKey') !== `user.${func}`) return
        post({ type: 'edit', revision, name: paramName, value: ownProp(change, 'value') })
    }
    const onStepChange = change => {
        if (disposed || !func) return
        const stepKey = ownProp(change, 'stepKey')
        const values = ownProp(change, 'values')
        if (!stepKey || !isRecord(values)) return
        for (const [paramName, value] of Object.entries(values)) {
            if (Object.hasOwn(globals, paramName)) onStateChange({ stepKey, paramName, value })
        }
    }
    const onReset = change => {
        const stepKey = ownProp(change, 'stepKey')
        if (disposed || !func || !stepKey || typeof ui.programState.getStepValues !== 'function') return
        onStepChange({ stepKey, values: ui.programState.getStepValues(stepKey) })
    }
    ui.programState.on('change', onStateChange)
    ui.programState.on('stepchange', onStepChange)
    ui.programState.on('reset', onReset)

    async function load({ revision: next, files, edits = {} }) {
        if (disposed) return
        revision = next
        try {
            if (!Array.isArray(files)) {
                throw new TypeError('load message requires a files array of [path, buffer] entries')
            }
            const bytes = new Map()
            for (let i = 0; i < files.length; i++) {
                if (!Object.hasOwn(files, i)) {
                    throw new TypeError('load message files entries must be [path, buffer] tuples')
                }
                const entry = files[i]
                if (!Array.isArray(entry) || entry.length < 2 || !Object.hasOwn(entry, 0) || !Object.hasOwn(entry, 1) || typeof entry[0] !== 'string') {
                    throw new TypeError('load message files entries must be [path, buffer] tuples')
                }
                const [filePath, buffer] = entry
                if (!filePath.trim() || filePath.includes('\0')) {
                    throw new TypeError('load message file path must be a non-empty string without NUL bytes')
                }
                if (buffer instanceof ArrayBuffer) {
                    if (buffer.detached) {
                        throw new TypeError(`load message file "${filePath}" buffer is detached`)
                    }
                    bytes.set(filePath, new Uint8Array(buffer))
                } else if (ArrayBuffer.isView(buffer)) {
                    if (buffer.buffer?.detached) {
                        throw new TypeError(`load message file "${filePath}" buffer is detached`)
                    }
                    const view = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
                    if (isSharedBuffer(view.buffer)) {
                        const copy = new Uint8Array(view.byteLength)
                        copy.set(view)
                        bytes.set(filePath, copy)
                    } else {
                        bytes.set(filePath, view)
                    }
                } else {
                    throw new TypeError(`load message file "${filePath}" requires an ArrayBuffer or view`)
                }
            }
            const backend = typeof renderer.backend === 'string' && Object.hasOwn(PACKAGE_BACKEND, renderer.backend)
                ? PACKAGE_BACKEND[renderer.backend]
                : undefined
            const loaded = loadPortablePackage(bytes, { backend })
            if (loaded.diagnostics.length) throw Object.assign(new Error('the package does not load'), { diagnostics: loaded.diagnostics })
            const definition = loaded.definition
            // Registration refuses a declared paramAliases in every profile;
            // name the fix, as scripts/validate-portable.mjs does.
            if (Object.hasOwn(definition, 'paramAliases')) {
                throw new Error('paramAliases is retired: use the canonical parameter names in the program')
            }
            const cached = await renderer.registerPortableEffect({ ...definition, shaders: loaded.shaders }, { files: loaded.files })
            if (disposed) return
            func = cached?.instance?.func ?? definition.func
            const dsl = packageProgram({ ...definition, func }, Boolean(cached?.instance?.starter))
            if (typeof ui.setDsl === 'function') {
                ui.setDsl(dsl)
            }
            await compileDsl(dsl)
            if (disposed) return
            const rawGlobals = ownProp(definition, 'globals')
            globals = isRecord(rawGlobals) ? rawGlobals : {}
            applyEdits(edits)
            await renderer.render(0)
            if (disposed) return
            setPaused(false)
            post({ type: 'accepted', revision: next, func, backend: renderer.backend })
        } catch (error) {
            if (disposed) return
            post({ type: 'failed', revision: next, error: errorText(error) })
        }
    }

    const onMessage = event => {
        if (disposed || !event) return
        if (!parent || event.source !== parent || event.origin !== location.origin) return
        const message = event.data
        if (!isRecord(message) || ownProp(message, 'source') !== SOURCE) return
        const msgType = ownProp(message, 'type')
        if (msgType === 'load' && !loading) {
            loading = load({
                revision: ownProp(message, 'revision'),
                files: ownProp(message, 'files'),
                edits: ownProp(message, 'edits') ?? {},
            })
        } else if (msgType === 'edits' && loading) {
            // Edits made in the previous realm while this one compiled.
            const nextEdits = ownProp(message, 'edits')
            loading.then(() => {
                if (!disposed) applyEdits(nextEdits)
            }).catch(() => {})
        }
    }
    if (typeof window.addEventListener === 'function') {
        window.addEventListener('message', onMessage)
    }

    // The viewer reads the visible realm through this object.
    window.__portableRealm = {
        get renderer() { return renderer },
        get ui() { return ui },
        setPaused,
        setPausedTime,
        async dispose() {
            if (disposed) return
            disposed = true
            if (typeof window.removeEventListener === 'function') {
                window.removeEventListener('message', onMessage)
            }
            if (typeof ui.programState.off === 'function') {
                ui.programState.off('change', onStateChange)
                ui.programState.off('stepchange', onStepChange)
                ui.programState.off('reset', onReset)
            }
            try {
                if (typeof renderer.stop === 'function') {
                    renderer.stop()
                }
            } finally {
                if (typeof renderer.dispose === 'function') {
                    await renderer.dispose()
                }
            }
        },
    }
    post({ type: 'ready' })
}
