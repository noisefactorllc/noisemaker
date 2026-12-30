/**
 * The Portable package viewer, demo/shaders/package.html?package=<url>.
 *
 * It shows a package in the demo and reloads it when its files change. Each
 * revision loads in a fresh realm: an iframe of the demo in package mode
 * (index.html?package=1, lib/portable-realm.js), which receives the
 * revision's files as bytes and loads them through the public package API.
 * The visible realm is replaced only when the new one has compiled and
 * rendered the revision, and the revision is still the latest. A failed
 * revision leaves the last good realm in place, and a newer revision cancels
 * an older one still loading.
 *
 * `package` is the URL of a package directory (definition.json, help.md and
 * the shader files of its programs) or of a .zip archive, which carries any
 * other file too. `backend` is glsl or wgsl.
 *
 * The page keeps the harness of Portable's viewer, which shade-mcp drives:
 * #status (class success or error) and the window.__portable* globals.
 */

import { normalizePointAttributeLayout } from '../../../shaders/src/portable/point-attribute-layout.js'
import { validateDeclaredIncludes } from '../../../shaders/src/portable/includes.js'
import { fileMapFromZip } from '../../../shaders/src/portable/package.js'

const SOURCE = 'portable-viewer'
const REALM_URL = new URL('../index.html?package=1', import.meta.url)
const STARTER_URL = new URL('../../../shaders/portable/examples/gradient-sweep/', import.meta.url)
const POLL_MS = 1000

function isRecord(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

const arrayBufferByteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')?.get

function isArrayBuffer(value) {
    if (!value || typeof value !== 'object' || !arrayBufferByteLength) return false
    try {
        arrayBufferByteLength.call(value)
        return true
    } catch {
        return false
    }
}

function isZip(url) {
    return url.pathname.toLowerCase().endsWith('.zip')
}

// A file's change validator: Last-Modified, or the ETag that static servers
// send instead.
function validator(response) {
    return response?.ok && typeof response.headers?.get === 'function'
        ? (response.headers.get('Last-Modified') || response.headers.get('ETag'))
        : null
}

async function fetchFile(url, files, read, path, required, fetchImpl = fetch) {
    // A file that does not answer at all is watched too, with no stamp, so
    // the viewer reloads once it answers.
    read.set(url.href, null)
    const response = await fetchImpl(url, { cache: 'no-store' })
    read.set(url.href, validator(response))
    if (!response || !response.ok) {
        if (required) throw new Error(`Failed to load ${path} (${safeString(response?.status ?? 'unknown')})`)
        return
    }
    if (typeof response.arrayBuffer !== 'function') {
        throw new TypeError(`Invalid response for ${path}`)
    }
    const raw = await response.arrayBuffer()
    if (isArrayBuffer(raw)) {
        if (raw.detached) {
            throw new TypeError(`Invalid response for ${path}`)
        }
        files.set(path, new Uint8Array(raw).slice().buffer)
    } else if (ArrayBuffer.isView(raw)) {
        if (raw.buffer?.detached) {
            throw new TypeError(`Invalid response for ${path}`)
        }
        files.set(path, new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength).slice().buffer)
    } else {
        throw new TypeError(`Invalid response for ${path}`)
    }
}

/**
 * The files of the package at `url`, by path, as ArrayBuffers, and the
 * stamps of the files read, by URL. A read that fails throws an error that
 * carries the stamps of what it did read, so that the poll watches the
 * broken file and reloads once it changes. The caller watches the stamps only
 * if this read is still the latest one.
 */
export async function readPackage(url, fetchImpl = fetch) {
    const files = new Map()
    const read = new Map()
    try {
        await readFiles(url, files, read, fetchImpl)
    } catch (error) {
        if (error instanceof Error) {
            try {
                error.stamps = read
                throw error
            } catch (assignError) {
                if (assignError === error) throw error
            }
            const wrapped = new Error(errorText(error), { cause: error })
            if (Object.hasOwn(error, 'diagnostics')) wrapped.diagnostics = error.diagnostics
            wrapped.stamps = read
            throw wrapped
        }
        const wrapped = new Error(safeString(error))
        wrapped.stamps = read
        throw wrapped
    }
    return { files, stamps: read }
}

export function resolvePackageChildUrl(packageUrl, relativePath) {
    const href = packageUrl && typeof packageUrl === 'object' ? packageUrl.href : undefined
    if (typeof href !== 'string') {
        return null
    }
    if (typeof relativePath !== 'string' || !relativePath || relativePath.includes('\0') || relativePath.includes('\\')) {
        return null
    }
    const segments = relativePath.split('/')
    if (segments.some(seg => seg === '' || seg === '.' || seg === '..')) {
        return null
    }
    let baseUrl
    try {
        baseUrl = new URL(href)
    } catch {
        return null
    }
    if (!baseUrl.pathname.endsWith('/')) {
        baseUrl.pathname += '/'
    }
    const encoded = segments.map(encodeURIComponent).join('/')
    const resolved = new URL(encoded, baseUrl)
    if (resolved.origin !== baseUrl.origin || !resolved.pathname.startsWith(baseUrl.pathname)) {
        return null
    }
    return resolved
}

const isSafeSegment = (value) => typeof value === 'string' && value.length > 0 && !value.includes('/') && !value.includes('\\') && !value.includes('\0') && value !== '.' && value !== '..'

function declaredPrograms(declaredObj) {
    const rawPasses = ownProp(declaredObj, 'passes')
    const passes = []
    if (Array.isArray(rawPasses)) {
        for (let i = 0; i < rawPasses.length; i++) {
            if (Object.hasOwn(rawPasses, i)) passes.push(rawPasses[i])
        }
    } else if (isRecord(rawPasses)) {
        for (const value of Object.values(rawPasses)) passes.push(value)
    }
    return [...new Set(passes.map(pass => ownProp(pass, 'program')).filter(isSafeSegment))]
}

async function readFiles(url, files, read, fetchImpl = fetch) {
    const href = url && typeof url === 'object' ? url.href : undefined
    const pathname = url && typeof url === 'object' ? url.pathname : undefined
    if (
        typeof href !== 'string' ||
        typeof pathname !== 'string' ||
        href.includes('\0') ||
        pathname.includes('\0')
    ) {
        throw new TypeError('readPackage requires a URL object')
    }
    if (typeof fetchImpl !== 'function') {
        throw new TypeError('readPackage requires a fetch function')
    }
    if (pathname.toLowerCase().endsWith('.zip')) {
        read.set(href, null)
        const response = await fetchImpl(url, { cache: 'no-store' })
        read.set(href, validator(response))
        if (!response || !response.ok) throw new Error(`Failed to load ${pathname} (${safeString(response?.status ?? 'unknown')})`)
        if (typeof response.arrayBuffer !== 'function') throw new TypeError(`Invalid response for ${pathname}`)
        const raw = await response.arrayBuffer()
        let zipBytes = null
        if (isArrayBuffer(raw)) {
            if (!raw.detached) zipBytes = new Uint8Array(raw).slice()
        } else if (ArrayBuffer.isView(raw) && !raw.buffer?.detached) {
            zipBytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength).slice()
        }
        if (!zipBytes) throw new TypeError(`Invalid response for ${pathname}`)
        const archive = await fileMapFromZip(zipBytes)
        if (!archive.files) throw Object.assign(new Error('the archive does not read'), { diagnostics: archive.diagnostics })
        for (const [path, bytes] of archive.files) files.set(path, bytes.slice().buffer)
        return
    }
    const baseUrl = new URL(href)
    if (!baseUrl.pathname.endsWith('/')) {
        baseUrl.pathname += '/'
    }
    await fetchFile(new URL('definition.json', baseUrl), files, read, 'definition.json', true, fetchImpl)
    let declared
    try {
        declared = JSON.parse(new TextDecoder().decode(files.get('definition.json')))
    } catch (error) {
        throw new Error(`definition.json is not JSON: ${errorText(error)}`)
    }
    const declaredObj = isRecord(declared) ? declared : null
    const isSafeCapabilityId = (value) => {
        if (typeof value !== 'string') return false
        const parts = value.split('/')
        return parts.length === 2 && parts.every(isSafeSegment)
    }
    const programs = declaredPrograms(declaredObj)
    const wanted = new Set(['help.md'])
    for (const program of programs) {
        wanted.add(`glsl/${program}.glsl`)
        wanted.add(`wgsl/${program}.wgsl`)
    }
    const layout = ownProp(declaredObj, 'pointAttributeLayout')
    if (layout !== undefined) {
        const normalized = normalizePointAttributeLayout(layout).layout
        for (const attribute of normalized?.attributes ?? []) {
            const asset = ownProp(attribute, 'asset')
            if (asset) wanted.add(asset)
        }
    }
    const rawCapabilities = ownProp(declaredObj, 'capabilities')
    if (Array.isArray(rawCapabilities)) {
        for (let i = 0; i < rawCapabilities.length; i++) {
            if (!Object.hasOwn(rawCapabilities, i)) continue
            const declaration = rawCapabilities[i]
            const capId = ownProp(declaration, 'id')
            const capVersion = ownProp(declaration, 'version')
            if (isSafeCapabilityId(capId) && Number.isSafeInteger(capVersion) && capVersion >= 0) {
                wanted.add(`capabilities/${capId}/v${capVersion}.json`)
            }
        }
    }
    for (const includePath of validateDeclaredIncludes(ownProp(declaredObj, 'includes'), [])) {
        wanted.add(includePath)
    }
    await Promise.all([...wanted].map(path => {
        const childUrl = resolvePackageChildUrl(baseUrl, path)
        return childUrl ? fetchFile(childUrl, files, read, path, false, fetchImpl) : Promise.resolve()
    }))
    // A program without a .glsl file can have split GLSL stages.
    const split = programs.filter(program => !files.has(`glsl/${program}.glsl`))
        .flatMap(program => [`glsl/${program}.vert`, `glsl/${program}.frag`])
    await Promise.all(split.map(path => {
        const childUrl = resolvePackageChildUrl(baseUrl, path)
        return childUrl ? fetchFile(childUrl, files, read, path, false, fetchImpl) : Promise.resolve()
    }))
}

function readDefinition(files) {
    try {
        return JSON.parse(new TextDecoder().decode(files.get('definition.json')))
    } catch {
        return null
    }
}

// The backend a package can run on: the requested one when every program
// has its language, else the one language it has.
function backendFor(files, requested, declared, required) {
    const programs = declaredPrograms(declared)
    const has = language => programs.every(program => language === 'glsl'
        ? files.has(`glsl/${program}.glsl`) || files.has(`glsl/${program}.frag`)
        : files.has(`wgsl/${program}.wgsl`))
    if (has(requested)) return requested
    if (required) throw new Error(`This effect has no ${requested === 'wgsl' ? 'WGSL' : 'GLSL'} shader for every pass`)
    const alternate = requested === 'glsl' ? 'wgsl' : 'glsl'
    return has(alternate) ? alternate : requested
}

function safeString(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return Symbol.prototype.toString.call(value)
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

export function startPortableHost() {
    if (typeof window === 'undefined' || typeof document === 'undefined' || typeof location === 'undefined') {
        throw new Error('startPortableHost requires a browser window, document, and location')
    }
    const statusEl = typeof document.getElementById === 'function' ? document.getElementById('status') : null
    const frames = typeof document.getElementById === 'function' ? document.getElementById('realms') : null

    const params = new URLSearchParams(location.search)
    let packageUrl = resolvePackageUrl(params.get('package'))
    let currentEffectId = effectIdOf(packageUrl)
    let requestedBackend = params.get('backend') === 'wgsl' ? 'wgsl' : 'glsl'
    let currentBackend = requestedBackend

    // The definition of the latest revision read, whether or not it was accepted.
    let definition = null
    // The parameters the user changed, replayed in every later realm.
    let edits = Object.create(null)
    let pipelineGeneration = 0
    let revisionCounter = 0
    let latestRevision = 0
    // The visible realm: { frame, revision }.
    let visible = null
    // The realm loading the latest revision, if any.
    let candidate = null
    // The stamps of the files the latest revision read, by URL, and which have
    // been rebased against a HEAD response (see checkForChanges).
    let stamps = new Map()
    let headSeen = new Set()
    let manualLoads = 0
    let readingPackage = false
    let polling = false

    function resolvePackageUrl(value) {
        const url = value ? new URL(value, location.href) : new URL(STARTER_URL)
        if (!isZip(url) && !url.pathname.endsWith('/')) url.pathname += '/'
        return url
    }

    // The id shade-mcp knows the effect by: its directory or archive name until
    // the harness selects one by id.
    function effectIdOf(url) {
        const name = url.pathname.split('/').filter(Boolean).pop() || 'effect'
        return isZip(url) ? name.replace(/\.zip$/i, '') : name
    }

    function setStatus(message, type = '') {
        if (!statusEl) return
        statusEl.textContent = message
        statusEl.className = type
    }

function createRealm(backend) {
    const frame = document.createElement('iframe')
    frame.className = 'portable-realm'
    frame.title = 'Portable package'
    const src = new URL(REALM_URL)
    src.searchParams.set('backend', backend)
    frame.src = src.href
    if (typeof frames?.appendChild === 'function') frames.appendChild(frame)
    return frame
}

const disposed = new WeakSet()
async function disposeRealm(frame) {
    if (!frame || disposed.has(frame)) return
    disposed.add(frame)
    try {
        await frame.contentWindow?.__portableRealm?.dispose()
    } catch {
        // A realm that never started has nothing to dispose.
    }
    if (typeof frame.remove === 'function') frame.remove()
}

// A realm that has not started and reported on its revision by then is
// refused, so that no load waits on it for ever.
const REALM_TIMEOUT_MS = 60000
const SUPERSEDED = Symbol('superseded')

// The latest load. A load that a newer revision supersedes resolves with the
// newest load's outcome, so a harness call reports the package as it ends up.
let latestLoad = null

/**
 * Show the package's latest files in a new realm. Resolves with { ok } when
 * the latest revision is accepted and shown, or { error } when it is refused
 * or fails.
 */
function loadLatest(requiredBackend) {
    const revision = ++revisionCounter
    latestRevision = revision
    const run = loadRevision(revision, requiredBackend).then(result => (result === SUPERSEDED ? latestLoad : result))
    latestLoad = run
    return run
}

async function loadRevision(revision, requiredBackend) {
    let read
    readingPackage = true
    try {
        read = await readPackage(packageUrl)
    } catch (error) {
        if (revision !== latestRevision) return SUPERSEDED
        // Watch what this read found, the broken file among it, so the poll
        // reloads once that file changes and not before.
        stamps = error.stamps ?? new Map()
        headSeen = new Set()
        const message = `Failed to load effect: ${errorText(error)}`
        setStatus(message, 'error')
        return { error: message }
    } finally {
        if (revision === latestRevision) readingPackage = false
    }
    if (revision !== latestRevision) return SUPERSEDED
    const { files } = read
    const nextDefinition = readDefinition(files)
    const backend = backendFor(files, requiredBackend ?? requestedBackend, nextDefinition, Boolean(requiredBackend))
    stamps = read.stamps
    headSeen = new Set()
    definition = nextDefinition
    // A newer revision cancels the one still loading.
    if (candidate) {
        const superseded = candidate
        candidate = null
        superseded.cancel()
        await disposeRealm(superseded.frame)
        if (revision !== latestRevision) return SUPERSEDED
    }
    const frame = createRealm(backend)
    // The edits the realm is given; later ones are sent once it is shown.
    let sentEdits = null
    const outcome = await new Promise(resolve => {
        let timer = null
        const finish = result => {
            clearTimeout(timer)
            if (typeof window.removeEventListener === 'function') {
                window.removeEventListener('message', onMessage)
            }
            resolve(result)
        }
        const onMessage = event => {
            if (!frame.contentWindow || event.source !== frame.contentWindow || event.origin !== location.origin) return
            const message = event.data
            if (ownProp(message, 'source') !== SOURCE) return
            const msgType = ownProp(message, 'type')
            const msgRevision = ownProp(message, 'revision')
            if (msgType === 'ready') {
                const entries = [...files].map(([path, buffer]) => [path, buffer.slice(0)])
                sentEdits = edits
                if (typeof frame.contentWindow?.postMessage === 'function') {
                    frame.contentWindow.postMessage({ source: SOURCE, type: 'load', revision, files: entries, edits: { ...edits } },
                        location.origin, entries.map(([, buffer]) => buffer))
                }
            } else if (msgType === 'accepted' && msgRevision === revision) {
                finish({ ok: true, func: ownProp(message, 'func'), backend: ownProp(message, 'backend') })
            } else if (msgType === 'failed' && (msgRevision === revision || msgRevision === null)) {
                const rawErr = ownProp(message, 'error')
                const errText = rawErr === undefined || rawErr === null || rawErr === '' ? 'Failed to load effect' : safeString(rawErr)
                finish({ error: errText })
            }
        }
        candidate = { frame, revision, cancel: () => finish(SUPERSEDED) }
        timer = setTimeout(() => finish({ error: 'The viewer frame did not start or report on the package in time' }), REALM_TIMEOUT_MS)
        if (typeof window.addEventListener === 'function') {
            window.addEventListener('message', onMessage)
        }
    })
    if (candidate?.frame === frame) candidate = null
    // A final revision check: only the latest revision replaces the visible realm.
    if (outcome === SUPERSEDED || revision !== latestRevision) {
        await disposeRealm(frame)
        return SUPERSEDED
    }
    if (requiredBackend && outcome.ok && outcome.backend !== requiredBackend) {
        await disposeRealm(frame)
        throw new Error(`The effect did not load on the requested ${requiredBackend} backend`)
    }
    if (outcome.error) {
        await disposeRealm(frame)
        setStatus(outcome.error, 'error')
        console.error('Effect load error:', outcome.error)
        return { error: outcome.error }
    }
    const previous = visible
    visible = { frame, revision }
    if (typeof frame.classList?.add === 'function') frame.classList.add('active')
    currentBackend = outcome.backend
    if (requiredBackend) requestedBackend = requiredBackend
    // Edits made in the previous realm while this one compiled.
    if (edits !== sentEdits && typeof frame.contentWindow?.postMessage === 'function') {
        frame.contentWindow.postMessage({ source: SOURCE, type: 'edits', edits: { ...edits } }, location.origin)
    }
    await disposeRealm(previous?.frame)
    pipelineGeneration++
    setStatus(`Loaded: user.${safeString(outcome.func)} (${outcome.backend === 'wgsl' ? 'WebGPU' : 'WebGL'})`, 'success')
    return { ok: true }
}

// Edits of the visible realm's package steps, replayed in later realms.
if (typeof window.addEventListener === 'function') {
    window.addEventListener('message', event => {
        const visibleSource = visible?.frame?.contentWindow
        if (!visibleSource || event.origin !== location.origin || event.source !== visibleSource) return
        const message = event.data
        if (ownProp(message, 'source') !== SOURCE || ownProp(message, 'type') !== 'edit') return
        const editName = ownProp(message, 'name')
        if (
            typeof editName === 'string' &&
            editName !== '__proto__' &&
            editName !== 'constructor' &&
            editName !== 'prototype'
        ) {
            edits = Object.assign(Object.create(null), edits, { [editName]: ownProp(message, 'value') })
        }
    })
}

// A manual selection waits for the latest file load. Keep polling out of
// that queue until all pending selections have finished.
let queue = Promise.resolve()
function runLoad(prepare, requiredBackend) {
    manualLoads++
    const run = queue.then(async () => {
        try {
            prepare?.()
            return await loadLatest(requiredBackend)
        } finally {
            manualLoads--
        }
    })
    queue = run.catch(() => {})
    return run
}

function reloadOnChange(statusMessage) {
    if (manualLoads) return
    setStatus(statusMessage, 'success')
    // A file edit can supersede a pending file revision, even when its
    // realm is still compiling. Manual selections still wait on this load.
    queue = loadLatest().catch(() => {})
}

// A HEAD stamp that differs from the stored GET stamp is an edit, or a
// server whose HEAD and GET headers differ. A GET settles it.
async function stampDiffers(url, stored) {
    return validator(await fetch(url, { cache: 'no-store' })) !== stored
}

async function checkForChanges() {
    // Poll the new stamps once the package is read, without waiting for
    // its realm to start or finish compiling.
    if (manualLoads || readingPackage || polling) return
    polling = true
    // The stamps of the revision read last. A newer read replaces the map;
    // this tick then writes only into the one it is reading.
    const watched = stamps
    const seen = headSeen
    try {
        for (const [href, stored] of watched) {
            if (watched !== stamps) return
            const url = new URL(href)
            const head = validator(await fetch(url, { method: 'HEAD', cache: 'no-store' }))
            const message = url.pathname.endsWith('/definition.json') || isZip(url)
                ? 'Changes detected, reloading...'
                : 'Shader changes detected, reloading...'
            if (!seen.has(href)) {
                // The first tick after a load: a GET decides whether an edit
                // landed since the load; header skew is absorbed by rebasing.
                seen.add(href)
                if (head !== stored && await stampDiffers(url, stored)) {
                    if (watched === stamps) reloadOnChange(message)
                    return
                }
                watched.set(href, head)
                continue
            }
            if (head !== stored) {
                if (watched === stamps) reloadOnChange(message)
                return
            }
        }
    } catch {
        // A failed poll is retried on the next tick.
    } finally {
        polling = false
    }
}

// The harness shade-mcp drives, as Portable's viewer had it.
const realm = () => visible?.frame?.contentWindow?.__portableRealm ?? null
Object.defineProperty(window, '__portableCanvasRenderer', { get: () => realm()?.renderer ?? null, configurable: true })
Object.defineProperty(window, '__portableRenderingPipeline', { get: () => realm()?.renderer?.pipeline ?? null, configurable: true })
Object.defineProperty(window, '__portableFrameCount', { get: () => realm()?.renderer?.pipeline?.frameIndex ?? 0, configurable: true })
Object.defineProperty(window, '__portableCurrentEffect', {
    get: () => {
        const globals = ownProp(definition, 'globals')
        return { id: currentEffectId, instance: { globals: isRecord(globals) ? globals : {} } }
    },
    configurable: true,
})
Object.defineProperty(window, '__portablePipelineGeneration', { get: () => pipelineGeneration, configurable: true })
window.__portableCurrentBackend = () => realm()?.renderer?.backend ?? currentBackend
window.__portableSetPaused = paused => {
    const currentRealm = realm()
    return typeof currentRealm?.setPaused === 'function' ? currentRealm.setPaused(paused) : undefined
}
window.__portableSetPausedTime = time => {
    const currentRealm = realm()
    return typeof currentRealm?.setPausedTime === 'function' ? currentRealm.setPausedTime(time) : undefined
}
// Select an effect by its id and the URL its directory is served at.
window.__portableSelectEffect = (id, options = {}) => runLoad(() => {
    const opts = isRecord(options) ? options : {}
    const rawUrl = ownProp(opts, 'url')
    if (rawUrl !== undefined && rawUrl !== null && (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.includes('\0'))) {
        throw new TypeError('__portableSelectEffect options.url must be a non-empty string without NUL bytes')
    }
    const explicitUrl = typeof rawUrl === 'string' ? rawUrl.trim() : ''
    if (!explicitUrl && (typeof id !== 'string' || !id.trim() || id.includes('\0'))) {
        throw new TypeError('__portableSelectEffect requires a non-empty string id or options.url')
    }
    const child = explicitUrl ? null : resolvePackageChildUrl(resolvePackageUrl('../'), id.trim())
    if (!explicitUrl && !child) throw new TypeError('__portableSelectEffect requires a package id')
    const url = resolvePackageUrl(explicitUrl || child.href + '/')
    if (url.href !== packageUrl.href) {
        packageUrl = url
        edits = Object.create(null)
    }
    currentEffectId = typeof id === 'string' && id.trim() && !id.includes('\0') ? id.trim() : effectIdOf(url)
})
// Show the package on another backend. A package without that language for
// every program is refused.
window.__portableSetBackend = async backend => {
    const requested = backend === 'wgsl' ? 'wgsl' : 'glsl'
    return runLoad(null, requested)
}

    setStatus('Loading effect...')
    setInterval(checkForChanges, POLL_MS)
    runLoad()
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    startPortableHost()
}
