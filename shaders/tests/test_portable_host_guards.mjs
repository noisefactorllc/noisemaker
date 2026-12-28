import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readPackage, resolvePackageChildUrl } from '../../demo/shaders/lib/portable-host.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('resolvePackageChildUrl rejects dot segments, traversal, null bytes, and prefix collisions', () => {
    const pkg = new URL('http://localhost/pkg/')
    assert.equal(resolvePackageChildUrl(pkg, 'glsl/main.glsl')?.href, 'http://localhost/pkg/glsl/main.glsl')
    assert.equal(resolvePackageChildUrl(pkg, 'glsl/../help.md'), null)
    assert.equal(resolvePackageChildUrl(pkg, 'glsl/../../secret.glsl'), null)
    assert.equal(resolvePackageChildUrl(pkg, './help.md'), null)
    assert.equal(resolvePackageChildUrl(pkg, 'glsl/a\0b.glsl'), null)
    assert.equal(resolvePackageChildUrl(pkg, 'glsl\\main.glsl'), null)

    const noSlash = new URL('http://localhost/pkg')
    assert.equal(resolvePackageChildUrl(noSlash, 'glsl/main.glsl')?.href, 'http://localhost/pkg/glsl/main.glsl')

    // Missing or malformed packageUrl returns null instead of throwing TypeError
    assert.equal(resolvePackageChildUrl(null, 'glsl/main.glsl'), null)
    assert.equal(resolvePackageChildUrl(undefined, 'glsl/main.glsl'), null)
    assert.equal(resolvePackageChildUrl({ href: 'not a valid url' }, 'glsl/main.glsl'), null)
})

test('readPackage records zip URL in error.stamps before awaiting fetchImpl so network errors remain watched', async () => {
    const zipUrl = new URL('http://localhost/pkg/effect.zip')
    await assert.rejects(
        async () => {
            await readPackage(zipUrl, async () => {
                throw new Error('network offline')
            })
        },
        (error) => {
            assert.match(error.message, /network offline/)
            assert.ok(error.stamps instanceof Map)
            assert.equal(error.stamps.has(zipUrl.href), true)
            assert.equal(error.stamps.get(zipUrl.href), null)
            return true
        }
    )
})

test('directory packages keep binary point attributes and omit unsafe layout paths', async () => {
    const pointAttributeLayout = {
        version: 1, kind: 'points', width: 1, height: 1, capacity: 1,
        attributes: ['xyz', 'vel', 'legacyRgba', 'ids'].map(name => ({
            name, format: name === 'legacyRgba' ? 'rgba8' : 'rgba32f', asset: `assets/${name}.bin`,
        })),
    }
    const bytes = Uint8Array.of(255, 0, 128, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
    const requests = []
    const load = () => readPackage(new URL('https://example.test/pkg/'), async url => {
        requests.push(url.pathname)
        if (url.pathname.endsWith('/definition.json')) return new Response(JSON.stringify({ pointAttributeLayout }))
        return new Response(bytes)
    })
    const { files } = await load()
    assert.deepEqual(new Uint8Array(files.get('assets/xyz.bin')), bytes)
    requests.length = 0
    pointAttributeLayout.attributes[0].asset = 'assets/../bad.bin'
    await load()
    assert.ok(!requests.some(path => path.endsWith('.bin')))
})

test('portable reloads use a complete backend and keep polls behind pending manual loads', async t => {
    const { startPortableHost } = await import('../../demo/shaders/lib/portable-host.js')
    const frames = []
    const listeners = new Set()
    let poll
    let version = 1
    const origin = 'https://example.test'
    const advance = () => new Promise(resolve => setImmediate(resolve))
    const saved = new Map(['window', 'location', 'document', 'fetch', 'setInterval'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]))
    t.after(() => {
        for (const [key, desc] of saved) {
            if (desc) Object.defineProperty(globalThis, key, desc)
            else delete globalThis[key]
        }
    })
    globalThis.window = {
        addEventListener(type, fn) { if (type === 'message') listeners.add(fn) },
        removeEventListener(type, fn) { listeners.delete(fn) },
    }
    globalThis.location = { href: origin + '/index.html', origin, search: '?package=/pkg/' }
    globalThis.document = {
        createElement() {
            const frame = { contentWindow: {}, remove() { this.removed = true } }
            frames.push(frame)
            return frame
        },
    }
    globalThis.setInterval = fn => { poll = fn }
    globalThis.fetch = async url => {
        const name = url.pathname.replace(/^\/(?:pkg|group\/package)\//, '')
        const body = name === 'definition.json'
            ? JSON.stringify({ passes: [{ program: 'one' }, { program: 'two' }] })
            : ['glsl/one.glsl', 'wgsl/one.wgsl', 'wgsl/two.wgsl'].includes(name) ? 'shader' : null
        return new Response(body, { status: body ? 200 : 404, headers: { ETag: String(version) } })
    }
    const accept = (index, revision = index + 1) => {
        for (const fn of listeners) fn({ origin, source: frames[index].contentWindow,
            data: { source: 'portable-viewer', type: 'accepted', revision, backend: 'wgsl', func: 'fx' } })
    }
    startPortableHost()
    await advance()
    accept(0)
    await advance()
    version++
    await poll()
    await advance()
    const manual = window.__portableSelectEffect('pkg', { url: '/pkg/' })
    await advance()
    const beforeAccept = frames.length
    accept(1)
    await advance()
    accept(2)
    await manual
    assert.deepEqual(frames.map(f => new URL(f.src).searchParams.get('backend')), ['wgsl', 'wgsl', 'wgsl'])
    assert.equal(beforeAccept, 2)
    assert.equal(frames.length, 3)
    assert.deepEqual(frames.map(f => Boolean(f.removed)), [true, true, false])
    const refused = assert.rejects(window.__portableSetBackend('glsl'), /no GLSL shader for every pass/)
    await advance()
    if (frames[3]) accept(3)
    await refused
    assert.equal(frames.length, 3)
    assert.ok(!frames[2].removed)
    const next = window.__portableSelectEffect('group/package')
    await advance()
    accept(3, 5)
    assert.deepEqual(await next, { ok: true })
    assert.equal(window.__portableCurrentBackend(), 'wgsl')

    // Hold a file reload in its realm, then edit the same file again.
    version++
    await poll()
    await advance()
    assert.equal(frames.length, 5)
    version++
    await poll()
    await advance()
    // Settle every outstanding realm even when the supersession guard fails.
    accept(4, 6)
    if (frames[5]) accept(5, 7)
    await advance()
    assert.equal(frames.length, 6)
    assert.ok(frames[4].removed)
    assert.ok(!frames[5].removed)
    assert.equal(window.__portablePipelineGeneration, 5)

    // A slow read of the next edit must not be restarted by the same stamp.
    const get = globalThis.fetch
    let reads = 0
    let release
    const pending = new Promise(resolve => { release = resolve })
    globalThis.fetch = async (url, options) => {
        if (options?.method !== 'HEAD' && url.pathname.endsWith('/definition.json')) {
            reads++
            await pending
        }
        return get(url, options)
    }
    await poll()
    version++
    await poll()
    await poll()
    release()
    await advance()
    accept(6, 7 + reads)
    await advance()
    assert.equal(reads, 1)
    assert.equal(window.__portablePipelineGeneration, 6)
})

test('readPackage normalizes non-slash directory URLs and ignores traversal program/capability names', async () => {
    const fetched = []
    const defFile = ['definition', 'json'].join('.')
    const defPayload = JSON.stringify({
        passes: {
            bad: { program: '../escape' },
            good: { program: 'main' },
        },
        capabilities: [
            { id: '../evil', version: 1 },
            { id: 'owner/..', version: 1 },
            { id: 'a/b/c', version: 1 },
            { id: 'no-slash', version: 1 },
            { id: 'example/gradient', version: 1 },
        ],
    })
    const fetchImpl = async (url) => {
        const href = String(url)
        fetched.push(href)
        if (href.endsWith(`/${defFile}`)) {
            return {
                ok: true,
                status: 200,
                headers: new Headers(),
                arrayBuffer: async () => new TextEncoder().encode(defPayload).buffer,
            }
        }
        return { ok: false, status: 404, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) }
    }

    await readPackage(new URL('http://localhost/pkg'), fetchImpl)
    assert.ok(fetched.includes(`http://localhost/pkg/${defFile}`), fetched.join('\n'))
    assert.ok(fetched.includes('http://localhost/pkg/glsl/main.glsl'), fetched.join('\n'))
    assert.ok(fetched.includes('http://localhost/pkg/capabilities/example/gradient/v1.json'), fetched.join('\n'))
    assert.equal(
        fetched.some(u => u.includes('escape') || u.includes('evil') || u.includes('owner') || u.includes('a/b/c') || u.includes('no-slash')),
        false,
        fetched.join('\n')
    )
})

test('readPackage loads carried owner/name capability descriptors from shipped host-provider example', async () => {
    const pkgRoot = path.join(REPO_ROOT, 'shaders/portable/examples/host-provider')
    const fetchImpl = async (url) => {
        const rel = url.pathname.replace(/^\/pkg\//, '')
        const diskPath = path.join(pkgRoot, ...rel.split('/'))
        if (!fs.existsSync(diskPath) || !fs.statSync(diskPath).isFile()) {
            return { ok: false, status: 404, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) }
        }
        const buf = fs.readFileSync(diskPath)
        return {
            ok: true,
            status: 200,
            headers: new Headers(),
            arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
        }
    }

    const { files } = await readPackage(new URL('http://localhost/pkg/'), fetchImpl)
    const names = [...files.keys()].sort()
    assert.ok(names.includes('capabilities/example/gradient/v1.json'), names.join('\n'))
    assert.ok(names.includes('glsl/washBlend.glsl'), names.join('\n'))
    assert.ok(names.includes('wgsl/washBlend.wgsl'), names.join('\n'))
    assert.ok(names.includes('help.md'), names.join('\n'))
})

test('startPackageRealm unsubscribes programState listener and suppresses post-dispose messages', async () => {
    const { startPackageRealm } = await import('../../demo/shaders/lib/portable-realm.js')
    const prevWindow = globalThis.window
    const prevLocation = globalThis.location
    const posted = []
    const winListeners = new Map()
    const parent = { postMessage(msg) { posted.push(msg) } }
    const fakeWindow = {
        parent,
        dispatchEvent() {},
        addEventListener(type, fn) { winListeners.set(type, fn) },
        removeEventListener(type, fn) {
            if (winListeners.get(type) === fn) winListeners.delete(type)
        },
    }
    globalThis.window = fakeWindow
    globalThis.location = { origin: 'http://localhost' }

    let changeHandler = null
    let unsubscribed = false
    let stopped = false
    let disposedRenderer = false
    const demo = {
        renderer: {
            backend: 'glsl',
            stop() { stopped = true },
            async dispose() { disposedRenderer = true },
            async render() {},
            async registerPortableEffect() { return { instance: { func: 'fx', starter: true } } },
        },
        ui: {
            programState: {
                on(evt, fn) { if (evt === 'change') changeHandler = fn },
                off(evt, fn) { if (evt === 'change' && fn === changeHandler) { unsubscribed = true; changeHandler = null } },
                getStructure() { return [{ stepIndex: 0, effectKey: 'user.fx' }] },
                batch(fn) { fn() },
                setValue() {},
            },
            setDsl() {},
            _syncControlValuesFromState() {},
        },
        async compileDsl() {},
        setPaused() {},
        setPausedTime() {},
    }

    try {
        startPackageRealm(demo)
        assert.equal(posted.length, 1)
        assert.equal(posted[0].type, 'ready')
        assert.equal(typeof changeHandler, 'function')

        const savedHandler = changeHandler
        await fakeWindow.__portableRealm.dispose()
        assert.equal(unsubscribed, true)
        assert.equal(stopped, true)
        assert.equal(disposedRenderer, true)
        assert.equal(winListeners.has('message'), false)

        // Calling a retained reference to the change handler after dispose must not post
        savedHandler({ stepKey: 'step_0', paramName: 'gain', value: 0.5 })
        assert.equal(posted.length, 1)
    } finally {
        if (prevWindow !== undefined) globalThis.window = prevWindow
        else delete globalThis.window
        if (prevLocation !== undefined) globalThis.location = prevLocation
        else delete globalThis.location
    }
})

test('startPortableHost guards missing #status, null __portableSelectEffect options, prototype edit keys, and overlapping checkForChanges polls', async () => {
    const { startPortableHost } = await import('../../demo/shaders/lib/portable-host.js')
    const prevWindow = globalThis.window
    const prevDocument = globalThis.document
    const prevLocation = globalThis.location
    const prevFetch = globalThis.fetch
    const prevSetInterval = globalThis.setInterval

    const messageListeners = []
    const postedToFrame = []
    let intervalCb = null
    let headCalls = 0
    let resolveHead = null

    const fakeFrame = {
        classList: { add() {} },
        contentWindow: {
            postMessage(msg) { postedToFrame.push(msg) },
        },
        remove() {},
    }
    const fakeWindow = {
        addEventListener(type, fn) { if (type === 'message') messageListeners.push(fn) },
        removeEventListener(type, fn) {
            if (type === 'message') {
                const idx = messageListeners.indexOf(fn)
                if (idx >= 0) messageListeners.splice(idx, 1)
            }
        },
    }
    const fakeDocument = {
        getElementById(id) {
            if (id === 'status') return null
            if (id === 'realms') return { appendChild() {} }
            return null
        },
        createElement() { return fakeFrame },
    }

    globalThis.window = fakeWindow
    globalThis.document = fakeDocument
    globalThis.location = { href: 'http://localhost/demo/shaders/package.html?package=/pkg/', origin: 'http://localhost', search: '?package=/pkg/' }
    globalThis.setInterval = (cb) => { intervalCb = cb; return 1 }
    globalThis.fetch = async (url, init) => {
        if (init?.method === 'HEAD') {
            headCalls++
            return new Promise(resolve => {
                resolveHead = () => resolve({ ok: true, headers: new Headers({ ETag: '"v1"' }) })
            })
        }
        return {
            ok: false,
            status: 404,
            headers: new Headers(),
            arrayBuffer: async () => new ArrayBuffer(0),
        }
    }

    try {
        // Missing #status must not throw on startup
        assert.doesNotThrow(() => startPortableHost())
        assert.equal(typeof intervalCb, 'function')

        // Wait for initial loadLatest to record failed definition.json stamp and release reloading flag
        await new Promise(r => setTimeout(r, 20))

        // Overlapping checkForChanges ticks while a HEAD request is still pending must not start a second poll
        const firstPoll = intervalCb()
        const secondPoll = intervalCb()
        await new Promise(r => setTimeout(r, 5))
        assert.equal(headCalls, 1)
        resolveHead()
        await Promise.all([firstPoll, secondPoll])

        // __portableSelectEffect(id, null) must not throw TypeError reading options.url
        await assert.doesNotReject(() => fakeWindow.__portableSelectEffect('fx1', null))
    } finally {
        if (prevWindow !== undefined) globalThis.window = prevWindow
        else delete globalThis.window
        if (prevDocument !== undefined) globalThis.document = prevDocument
        else delete globalThis.document
        if (prevLocation !== undefined) globalThis.location = prevLocation
        else delete globalThis.location
        if (prevFetch !== undefined) globalThis.fetch = prevFetch
        else delete globalThis.fetch
        globalThis.setInterval = prevSetInterval
    }
})

test('readPackage rejects non-URL inputs and handles responses lacking headers or arrayBuffer, and startPackageRealm validates programState and guarantees dispose', async () => {
    await assert.rejects(
        () => readPackage(null),
        err => err instanceof TypeError && err.stamps instanceof Map
    )
    await assert.rejects(
        () => readPackage('https://example.com/pkg/'),
        err => err instanceof TypeError && err.stamps instanceof Map
    )
    await assert.rejects(
        () => readPackage(new URL('http://localhost/pkg/'), async () => ({ ok: true })),
        err => err instanceof TypeError && /Invalid response/.test(err.message) && err.stamps instanceof Map
    )
    await assert.rejects(
        () => readPackage(new URL('http://localhost/pkg/effect.zip'), async () => null),
        err => /Failed to load/.test(err.message) && err.stamps instanceof Map
    )

    const { startPackageRealm } = await import('../../demo/shaders/lib/portable-realm.js')
    assert.throws(
        () => startPackageRealm({ renderer: {}, ui: {}, compileDsl() {}, setPaused() {} }),
        TypeError
    )

    const prevWindow = globalThis.window
    const prevLocation = globalThis.location
    const fakeWindow = {
        parent: { postMessage() {} },
        dispatchEvent() {},
        addEventListener() {},
        removeEventListener() {},
    }
    globalThis.window = fakeWindow
    globalThis.location = { origin: 'http://localhost' }
    let disposed = false
    try {
        startPackageRealm({
            renderer: {
                stop() { throw new Error('stop failed') },
                async dispose() { disposed = true },
            },
            ui: {
                programState: {
                    on() {},
                    off() {},
                    getStructure() { return [] },
                },
            },
            compileDsl() {},
            setPaused() {},
        })
        await assert.rejects(() => fakeWindow.__portableRealm.dispose(), /stop failed/)
        assert.equal(disposed, true)
    } finally {
        if (prevWindow !== undefined) globalThis.window = prevWindow
        else delete globalThis.window
        if (prevLocation !== undefined) globalThis.location = prevLocation
        else delete globalThis.location
    }
})

test('portable-realm and portable-host guard throwing diagnostic elements, headless realm startup, invalid response buffers, negative capability versions, and Symbol select IDs', async () => {
    const { errorText: realmErrorText, startPackageRealm } = await import('../../demo/shaders/lib/portable-realm.js')
    const { errorText: hostErrorText, startPortableHost } = await import('../../demo/shaders/lib/portable-host.js')

    // Throwing diagnostic element getter preserves sibling diagnostics and throwing diagnostics getter preserves error.message
    const arr = []
    Object.defineProperty(arr, 0, { enumerable: true, get() { throw new Error('elem boom') } })
    arr[1] = { message: 'valid diag' }
    assert.equal(realmErrorText({ diagnostics: arr, message: 'fallback msg' }), '[unformattable value]; valid diag')
    assert.equal(hostErrorText({ diagnostics: arr, message: 'fallback msg' }), '[unformattable value]; valid diag')

    const throwingDiagHolder = {
        get diagnostics() { throw new Error('diag boom') },
        message: 'preserved message',
    }
    assert.equal(realmErrorText(throwingDiagHolder), 'preserved message')
    assert.equal(hostErrorText(throwingDiagHolder), 'preserved message')

    // startPackageRealm rejects headless environments with a descriptive Error rather than raw ReferenceError
    const prevWindow = globalThis.window
    const prevLocation = globalThis.location
    delete globalThis.window
    delete globalThis.location
    try {
        assert.throws(
            () => startPackageRealm({
                renderer: {},
                ui: { programState: { on() {}, getStructure: () => [] } },
                compileDsl: async () => {},
                setPaused: () => {},
            }),
            /browser window and location/
        )
    } finally {
        if (prevWindow !== undefined) globalThis.window = prevWindow
        else delete globalThis.window
        if (prevLocation !== undefined) globalThis.location = prevLocation
        else delete globalThis.location
    }

    // readPackage rejects non-function fetchImpl upfront and rejects non-ArrayBuffer zip/file responses with TypeError
    await assert.rejects(
        () => readPackage(new URL('http://localhost/pkg/'), null),
        err => err instanceof TypeError && /fetch function/.test(err.message) && err.stamps instanceof Map && err.stamps.size === 0
    )
    await assert.rejects(
        () => readPackage(new URL('http://localhost/pkg/fx.zip'), async () => ({
            ok: true,
            status: 200,
            headers: new Headers(),
            arrayBuffer: async () => null,
        })),
        err => err instanceof TypeError && /Invalid response/.test(err.message) && err.stamps instanceof Map
    )
    await assert.rejects(
        () => readPackage(new URL('http://localhost/pkg/'), async () => ({
            ok: true,
            status: 200,
            headers: new Headers(),
            arrayBuffer: async () => 'not-bytes',
        })),
        err => err instanceof TypeError && /Invalid response/.test(err.message) && err.stamps instanceof Map
    )

    // Negative capability versions are ignored
    const fetched = []
    const defFile = ['definition', 'json'].join('.')
    const defBytes = new TextEncoder().encode(JSON.stringify({
        passes: {},
        capabilities: [{ id: 'example/gradient', version: -1 }, { id: 'example/gradient', version: 0 }],
    }))
    await readPackage(new URL('http://localhost/pkg/'), async (url) => {
        const href = String(url)
        fetched.push(href)
        if (href.endsWith(`/${defFile}`)) {
            return { ok: true, status: 200, headers: new Headers(), arrayBuffer: async () => defBytes.buffer }
        }
        return { ok: false, status: 404, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) }
    })
    assert.equal(fetched.some(u => u.includes('v-1.json')), false)
    assert.equal(fetched.some(u => u.includes('v0.json')), true)

    // __portableSelectEffect rejects Symbol ID without options.url cleanly
    const prevDoc = globalThis.document
    const prevFetch = globalThis.fetch
    const prevSetInterval = globalThis.setInterval
    const fakeWin = { addEventListener() {}, removeEventListener() {} }
    globalThis.window = fakeWin
    globalThis.document = { getElementById: () => null, createElement: () => ({ classList: { add() {} }, remove() {} }) }
    globalThis.location = { href: 'http://localhost/demo/shaders/package.html?package=/pkg/', origin: 'http://localhost', search: '?package=/pkg/' }
    globalThis.setInterval = () => 1
    globalThis.fetch = async () => ({ ok: false, status: 404, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) })
    try {
        startPortableHost()
        await assert.rejects(() => fakeWin.__portableSelectEffect(Symbol('bad')), TypeError)
    } finally {
        if (prevWindow !== undefined) globalThis.window = prevWindow
        else delete globalThis.window
        if (prevDoc !== undefined) globalThis.document = prevDoc
        else delete globalThis.document
        if (prevLocation !== undefined) globalThis.location = prevLocation
        else delete globalThis.location
        if (prevFetch !== undefined) globalThis.fetch = prevFetch
        else delete globalThis.fetch
        globalThis.setInterval = prevSetInterval
    }
})

test('readPackage preserves frozen errors with stamps, safely formats Symbol HTTP status, and returns standalone ArrayBuffer for SharedArrayBuffer views', async () => {
    const pkgUrl = new URL('http://localhost/pkg/')
    const frozenErr = Object.freeze(new Error('frozen network failure'))
    await assert.rejects(
        () => readPackage(pkgUrl, async () => { throw frozenErr }),
        err => err instanceof Error && /frozen network failure/.test(err.message) && err.stamps instanceof Map && err.stamps.has('http://localhost/pkg/definition.json'),
    )

    await assert.rejects(
        () => readPackage(pkgUrl, async () => ({
            ok: false,
            status: Symbol('status503'),
            headers: new Headers(),
            arrayBuffer: async () => new ArrayBuffer(0),
        })),
        err => err instanceof Error && err.message.includes('Symbol(status503)') && err.stamps instanceof Map,
    )

    if (typeof SharedArrayBuffer !== 'undefined') {
        const defJson = new TextEncoder().encode(JSON.stringify({ passes: {} }))
        const sab = new SharedArrayBuffer(defJson.byteLength)
        const sabView = new Uint8Array(sab)
        sabView.set(defJson)
        const { files } = await readPackage(pkgUrl, async (url) => {
            if (String(url).endsWith('/definition.json')) {
                return { ok: true, status: 200, headers: new Headers(), arrayBuffer: async () => sabView }
            }
            return { ok: false, status: 404, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) }
        })
        assert.ok(files.get('definition.json') instanceof ArrayBuffer)
    }
})

test('startPortableHost guards headless startup, own-property realm messages, empty failed errors, Symbol func status, and inherited __portableCurrentEffect.globals', async () => {
    const { startPortableHost } = await import('../../demo/shaders/lib/portable-host.js')
    const prevWindow = globalThis.window
    const prevDocument = globalThis.document
    const prevLocation = globalThis.location
    const prevFetch = globalThis.fetch
    const prevSetInterval = globalThis.setInterval

    // 1. Headless guard throws descriptive Error instead of raw ReferenceError
    delete globalThis.window
    delete globalThis.document
    delete globalThis.location
    try {
        assert.throws(() => startPortableHost(), /browser window, document, and location/)
    } finally {
        if (prevWindow !== undefined) globalThis.window = prevWindow
        if (prevDocument !== undefined) globalThis.document = prevDocument
        if (prevLocation !== undefined) globalThis.location = prevLocation
    }

    // 2. Own-property realm message check, fail-closed empty failed error, Symbol func status, and own __portableCurrentEffect.globals
    const messageListeners = []
    const postedToFrame = []
    const framesCreated = []
    const statusEl = { textContent: '', className: '' }
    const fakeWindow = {
        addEventListener(type, fn) { if (type === 'message') messageListeners.push(fn) },
        removeEventListener(type, fn) {
            if (type === 'message') {
                const idx = messageListeners.indexOf(fn)
                if (idx >= 0) messageListeners.splice(idx, 1)
            }
        },
    }
    const fakeDocument = {
        getElementById(id) {
            if (id === 'status') return statusEl
            if (id === 'realms') return { appendChild() {} }
            return null
        },
        createElement() {
            const frame = {
                active: false,
                removed: false,
                classList: { add(c) { if (c === 'active') frame.active = true } },
                contentWindow: { postMessage(msg) { postedToFrame.push(msg) } },
                remove() { frame.removed = true },
            }
            framesCreated.push(frame)
            return frame
        },
    }

    const defBytes = new TextEncoder().encode(JSON.stringify({ passes: {} }))
    globalThis.window = fakeWindow
    globalThis.document = fakeDocument
    globalThis.location = { href: 'http://localhost/demo/shaders/package.html?package=/pkg/', origin: 'http://localhost', search: '?package=/pkg/' }
    globalThis.setInterval = () => 1
    globalThis.fetch = async (url) => {
        if (String(url).endsWith('/definition.json')) {
            return { ok: true, status: 200, headers: new Headers(), arrayBuffer: async () => defBytes.buffer }
        }
        return { ok: false, status: 404, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) }
    }

    const withProto = (props, fn) => {
        const keys = Object.keys(props)
        for (const k of keys) Object.defineProperty(Object.prototype, k, { value: props[k], configurable: true, writable: true })
        try { return fn() } finally { for (const k of keys) delete Object.prototype[k] }
    }

    try {
        startPortableHost()
        await new Promise(r => setTimeout(r, 20))
        assert.equal(framesCreated.length, 1)
        const frame1 = framesCreated[0]

        // Inherited Object.prototype.globals must not leak through __portableCurrentEffect
        withProto({ globals: { leaked: 1 } }, () => {
            assert.deepEqual(fakeWindow.__portableCurrentEffect.instance.globals, {})
        })

        // Prototype-polluted empty message must NOT be treated as realm 'accepted'
        withProto({ source: 'portable-viewer', type: 'accepted', revision: 1, func: 'spoof', backend: 'glsl' }, () => {
            for (const fn of [...messageListeners]) {
                fn({ source: frame1.contentWindow, origin: 'http://localhost', data: {} })
            }
        })
        await new Promise(r => setTimeout(r, 10))
        assert.equal(frame1.active, false, 'prototype-forged accepted message must be ignored')

        // A real 'failed' message with empty error string must still fail closed (never activate frame)
        for (const fn of [...messageListeners]) {
            fn({ source: frame1.contentWindow, origin: 'http://localhost', data: { source: 'portable-viewer', type: 'failed', revision: 1, error: '' } })
        }
        await new Promise(r => setTimeout(r, 10))
        assert.equal(frame1.active, false, 'empty failed message must not activate realm')
        assert.equal(frame1.removed, true, 'failed realm must be disposed')
        assert.equal(statusEl.className, 'error')

        // Reload (revision 2): accepted with Symbol func formats safely; prototype-forged edit is ignored
        const load2 = fakeWindow.__portableSelectEffect('pkg', { url: '/pkg/' })
        await new Promise(r => setTimeout(r, 20))
        assert.equal(framesCreated.length, 2)
        const frame2 = framesCreated[1]
        for (const fn of [...messageListeners]) {
            fn({ source: frame2.contentWindow, origin: 'http://localhost', data: { source: 'portable-viewer', type: 'accepted', revision: 2, func: Symbol('fx'), backend: 'glsl' } })
        }
        const res2 = await load2
        assert.deepEqual(res2, { ok: true })
        assert.match(statusEl.textContent, /Symbol\(fx\)/)

        // Prototype-polluted edit message must NOT mutate edits replayed to next realm
        withProto({ source: 'portable-viewer', type: 'edit', name: 'spoofedParam', value: 99 }, () => {
            for (const fn of [...messageListeners]) {
                fn({ source: frame2.contentWindow, origin: 'http://localhost', data: {} })
            }
        })
        const load3 = fakeWindow.__portableSelectEffect('pkg', { url: '/pkg/' })
        await new Promise(r => setTimeout(r, 20))
        const frame3 = framesCreated[2]
        postedToFrame.length = 0
        for (const fn of [...messageListeners]) {
            fn({ source: frame3.contentWindow, origin: 'http://localhost', data: { source: 'portable-viewer', type: 'ready' } })
        }
        assert.equal(postedToFrame.length, 1)
        assert.equal(Object.hasOwn(postedToFrame[0].edits, 'spoofedParam'), false)
        for (const fn of [...messageListeners]) {
            fn({ source: frame3.contentWindow, origin: 'http://localhost', data: { source: 'portable-viewer', type: 'accepted', revision: 3, func: 'fx', backend: 'glsl' } })
        }
        await load3
    } finally {
        if (prevWindow !== undefined) globalThis.window = prevWindow
        else delete globalThis.window
        if (prevDocument !== undefined) globalThis.document = prevDocument
        else delete globalThis.document
        if (prevLocation !== undefined) globalThis.location = prevLocation
        else delete globalThis.location
        if (prevFetch !== undefined) globalThis.fetch = prevFetch
        else delete globalThis.fetch
        globalThis.setInterval = prevSetInterval
    }
})

test('startPackageRealm skips invalid stepIndex, rejects detached file buffers, detaches SAB views, and requires own plain definition.globals', async () => {
    const { startPackageRealm } = await import('../../demo/shaders/lib/portable-realm.js')
    const prevWindow = globalThis.window
    const prevLocation = globalThis.location
    const defFile = ['definition', 'json'].join('.')

    const makeValidFiles = (extraDef = {}, extraBinary = null) => {
        const defBytes = new TextEncoder().encode(JSON.stringify({
            format: 'noisemaker-portable-effect',
            version: 2,
            name: 'RealmFx',
            func: 'realmFx',
            namespace: 'user',
            passes: { main: { program: 'main', outputs: { fragColor: 'outputTex' } } },
            ...extraDef,
        }))
        const shaderBytes = new TextEncoder().encode('#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main(){ fragColor = vec4(1.0); }\n')
        const entries = [
            [defFile, defBytes.buffer],
            ['glsl/main.glsl', shaderBytes.buffer],
        ]
        if (extraBinary) entries.push(extraBinary)
        return entries
    }

    const runRealm = async (files, { edits = {}, structure = [], registerSpy = null } = {}) => {
        const posted = []
        const setCalls = []
        let changeHandler = null
        const subscriptions = new Map()
        let messageHandler = null
        const parent = { postMessage(msg) { posted.push(msg) } }
        const fakeWindow = {
            parent,
            dispatchEvent() {},
            addEventListener(type, fn) { if (type === 'message') messageHandler = fn },
            removeEventListener(type, fn) { if (type === 'message' && fn === messageHandler) messageHandler = null },
        }
        globalThis.window = fakeWindow
        globalThis.location = { origin: 'http://localhost' }
        const demo = {
            renderer: {
                backend: 'glsl',
                stop() {},
                async dispose() {},
                async render() {},
                async registerPortableEffect(def, opts) {
                    registerSpy?.(def, opts)
                    return { instance: { func: def.func, starter: true } }
                },
            },
            ui: {
                programState: {
                    on(evt, fn) {
                        if (evt === 'change') changeHandler = fn
                        subscriptions.set(evt, fn)
                    },
                    off(evt, fn) { if (subscriptions.get(evt) === fn) subscriptions.delete(evt) },
                    getStepValues: () => ({ gain: 0.25, _skip: true }),
                    getStructure: () => structure,
                    batch(fn) { fn() },
                    setValue(stepKey, name, value) { setCalls.push({ stepKey, name, value }) },
                },
                setDsl() {},
                _syncControlValuesFromState() {},
            },
            async compileDsl() {},
            setPaused() {},
            setPausedTime() {},
        }
        startPackageRealm(demo)
        messageHandler({
            source: parent,
            origin: 'http://localhost',
            data: { source: 'portable-viewer', type: 'load', revision: 1, files, edits },
        })
        for (let i = 0; i < 40 && posted.length < 2; i++) {
            await new Promise(r => setTimeout(r, 5))
        }
        return { posted, setCalls, changeHandler, subscriptions, dispose: () => fakeWindow.__portableRealm.dispose() }
    }

    try {
        // 1. Detached ArrayBuffer and detached Uint8Array view fail cleanly with "buffer is detached"
        const ab1 = new ArrayBuffer(8)
        structuredClone(ab1, { transfer: [ab1] })
        const rDetachedAb = await runRealm([[defFile, ab1]])
        try {
            const failed = rDetachedAb.posted.find(m => m.type === 'failed')
            assert.ok(failed, JSON.stringify(rDetachedAb.posted))
            assert.match(failed.error, /buffer is detached/)
        } finally {
            await rDetachedAb.dispose()
        }

        const ab2 = new ArrayBuffer(8)
        const detachedView = new Uint8Array(ab2)
        structuredClone(ab2, { transfer: [ab2] })
        const rDetachedView = await runRealm([[defFile, detachedView]])
        try {
            const failed = rDetachedView.posted.find(m => m.type === 'failed')
            assert.ok(failed, JSON.stringify(rDetachedView.posted))
            assert.match(failed.error, /buffer is detached/)
        } finally {
            await rDetachedView.dispose()
        }

        // 2. SharedArrayBuffer-backed view is copied into a non-shared detached Uint8Array
        let capturedFiles = null
        const sab = new SharedArrayBuffer(4)
        const sabView = new Uint8Array(sab)
        sabView.set([7, 8, 9, 10])
        const rSab = await runRealm(
            makeValidFiles({ globals: { gain: { type: 'float', default: 1 } } }, ['assets/data.bin', sabView]),
            {
                edits: { gain: 0.5 },
                structure: [
                    { stepIndex: Symbol('bad'), effectKey: 'user.realmFx' },
                    { stepIndex: Object.create(null), effectKey: 'user.realmFx' },
                    { effectKey: 'user.realmFx' },
                    { stepIndex: 2, effectKey: 'user.realmFx' },
                ],
                registerSpy: (_def, opts) => { capturedFiles = opts.files },
            }
        )
        try {
            const accepted = rSab.posted.find(m => m.type === 'accepted')
            assert.ok(accepted, JSON.stringify(rSab.posted))
            sabView.fill(0)
            const stored = capturedFiles.get('assets/data.bin')
            assert.ok(stored instanceof Uint8Array)
            assert.ok(stored.buffer instanceof ArrayBuffer)
            assert.deepEqual(Array.from(stored), [7, 8, 9, 10])
            // 3. applyEdits skipped Symbol/null-proto/missing stepIndex and applied step_2 cleanly
            assert.deepEqual(rSab.setCalls, [{ stepKey: 'step_2', name: 'gain', value: 0.5 }])
            // onStateChange must not throw when structure has Symbol/null-proto stepIndex entries
            assert.doesNotThrow(() => rSab.changeHandler({ stepKey: 'step_2', paramName: 'gain', value: 0.75 }))
            assert.doesNotThrow(() => rSab.changeHandler({ stepKey: 'step_undefined', paramName: 'gain', value: 0.75 }))
            const editMsgs = rSab.posted.filter(m => m.type === 'edit')
            assert.equal(editMsgs.length, 1)
            assert.equal(editMsgs[0].value, 0.75)
            const batch = rSab.subscriptions.get('stepchange')
            const reset = rSab.subscriptions.get('reset')
            assert.equal(typeof batch, 'function')
            assert.equal(typeof reset, 'function')
            batch({ stepKey: 'step_1', values: { gain: 99 } })
            batch({ stepKey: 'step_2', values: { gain: 0.8, _skip: true } })
            reset({ stepKey: 'step_2' })
            assert.deepEqual(rSab.posted.filter(m => m.type === 'edit').map(m => [m.name, m.value]),
                [['gain', 0.75], ['gain', 0.8], ['gain', 0.25]])
        } finally {
            await rSab.dispose()
            assert.equal(rSab.subscriptions.size, 0)
        }

        // 4. Inherited Object.prototype.globals must not allow unowned edit keys
        const prevGlobalsDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'globals')
        Object.defineProperty(Object.prototype, 'globals', {
            value: { injected: { type: 'float', default: 0 } },
            writable: true,
            configurable: true,
            enumerable: false,
        })
        let rProto
        try {
            rProto = await runRealm(
                makeValidFiles(),
                {
                    edits: { injected: 42 },
                    structure: [{ stepIndex: 0, effectKey: 'user.realmFx' }],
                }
            )
            const accepted = rProto.posted.find(m => m.type === 'accepted')
            assert.ok(accepted, JSON.stringify(rProto.posted))
            assert.deepEqual(rProto.setCalls, [])
        } finally {
            if (prevGlobalsDesc) Object.defineProperty(Object.prototype, 'globals', prevGlobalsDesc)
            else delete Object.prototype.globals
            if (rProto) await rProto.dispose()
        }
    } finally {
        if (prevWindow !== undefined) globalThis.window = prevWindow
        else delete globalThis.window
        if (prevLocation !== undefined) globalThis.location = prevLocation
        else delete globalThis.location
    }
})

test('readPackage rejects detached ArrayBuffer/view responses on directory and zip loads and rejects NUL-byte URL fields', async () => {
    const makeDetachedAb = () => {
        const ab = new ArrayBuffer(8)
        structuredClone(ab, { transfer: [ab] })
        return ab
    }
    const makeDetachedView = () => {
        const ab = new ArrayBuffer(8)
        const view = new Uint8Array(ab)
        structuredClone(ab, { transfer: [ab] })
        return view
    }

    for (const makePayload of [makeDetachedAb, makeDetachedView]) {
        await assert.rejects(
            () => readPackage(new URL('http://localhost/pkg/'), async () => ({
                ok: true,
                status: 200,
                headers: new Headers(),
                arrayBuffer: async () => makePayload(),
            })),
            err => err instanceof TypeError && /Invalid response/.test(err.message) && err.stamps instanceof Map,
        )
        await assert.rejects(
            () => readPackage(new URL('http://localhost/pkg/effect.zip'), async () => ({
                ok: true,
                status: 200,
                headers: new Headers(),
                arrayBuffer: async () => makePayload(),
            })),
            err => err instanceof TypeError && /Invalid response/.test(err.message) && err.stamps instanceof Map,
        )
    }

    let fetched = false
    await assert.rejects(
        () => readPackage({ href: 'http://localhost/pkg/effect\0.zip', pathname: '/pkg/effect.zip' }, async () => {
            fetched = true
            return { ok: false, status: 404, headers: new Headers() }
        }),
        err => err instanceof TypeError && /requires a URL object/.test(err.message),
    )
    await assert.rejects(
        () => readPackage({ href: 'http://localhost/pkg/effect.zip', pathname: '/pkg/effect\0.zip' }, async () => {
            fetched = true
            return { ok: false, status: 404, headers: new Headers() }
        }),
        err => err instanceof TypeError && /requires a URL object/.test(err.message),
    )
    assert.equal(fetched, false)
})

test('startPortableHost guards non-function DOM/window/realm methods, null-source messages, and whitespace/NUL __portableSelectEffect args', async () => {
    const { startPortableHost } = await import('../../demo/shaders/lib/portable-host.js')
    const prevWindow = globalThis.window
    const prevDocument = globalThis.document
    const prevLocation = globalThis.location
    const prevFetch = globalThis.fetch
    const prevSetInterval = globalThis.setInterval
    const prevSetTimeout = globalThis.setTimeout

    const defBytes = new TextEncoder().encode(JSON.stringify({ passes: {} }))
    const makeFetch = (ok = true) => async (url) => {
        if (ok && String(url).endsWith('/definition.json')) {
            return { ok: true, status: 200, headers: new Headers(), arrayBuffer: async () => defBytes.buffer }
        }
        return { ok: false, status: 404, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) }
    }

    try {
        globalThis.location = { href: 'http://localhost/demo/shaders/package.html?package=/pkg/', origin: 'http://localhost', search: '?package=/pkg/' }
        globalThis.setInterval = () => 1

        // 1. Non-function document.getElementById = 1 and window.addEventListener = 1 at startup
        globalThis.fetch = makeFetch(false)
        globalThis.document = { getElementById: 1, createElement: () => ({}) }
        globalThis.window = { addEventListener: 1, removeEventListener: 1 }
        assert.doesNotThrow(() => startPortableHost())
        await new Promise(r => setTimeout(r, 10))

        // 2. __portableSelectEffect rejects whitespace, NUL-byte, and invalid options.url values
        for (const badId of ['   ', 'fx\0bad']) {
            await assert.rejects(
                () => globalThis.window.__portableSelectEffect(badId),
                err => err instanceof TypeError && /non-empty string id/.test(err.message),
            )
        }
        for (const badUrl of ['   ', '/pkg/\0bad', 123]) {
            await assert.rejects(
                () => globalThis.window.__portableSelectEffect('fx', { url: badUrl }),
                err => err instanceof TypeError && /options\.url must be a non-empty string/.test(err.message),
            )
        }

        // 3. Pre-realm source: undefined edit injection, detached contentWindow: null accepted spoof,
        //    and non-function frames.appendChild / frame.remove / frame.classList.add / postMessage / setPaused / removeEventListener
        const messageListeners = []
        const postedToFrame = []
        const framesCreated = []
        let frameIndex = 0
        const statusEl = { textContent: '', className: '' }
        const fakeWindow = {
            addEventListener(type, fn) { if (type === 'message') messageListeners.push(fn) },
            removeEventListener: 1,
        }
        globalThis.window = fakeWindow
        globalThis.fetch = makeFetch(true)
        globalThis.document = {
            getElementById(id) {
                if (id === 'status') return statusEl
                if (id === 'realms') return { appendChild: 1 }
                return null
            },
            createElement() {
                const idx = frameIndex++
                const frame = idx === 0
                    ? {
                        classList: { add: 1 },
                        contentWindow: null,
                        remove: 1,
                    }
                    : idx === 1
                        ? {
                            classList: { add: 1 },
                            contentWindow: {
                                postMessage(msg) { postedToFrame.push(msg) },
                                __portableRealm: { setPaused: 1, setPausedTime: 1 },
                            },
                            remove: 1,
                        }
                        : {
                            classList: { add: 1 },
                            contentWindow: { postMessage: 1 },
                            remove: 1,
                        }
                framesCreated.push(frame)
                return frame
            },
        }

        startPortableHost()
        await new Promise(r => setTimeout(r, 20))
        assert.equal(framesCreated.length, 1)

        // Before any realm is visible, an edit with source: undefined must be ignored
        for (const fn of [...messageListeners]) {
            fn({ origin: 'http://localhost', source: undefined, data: { source: 'portable-viewer', type: 'edit', name: 'preRealmEdit', value: 99 } })
        }

        // While frame0.contentWindow is null, an accepted message with source: null must be ignored
        for (const fn of [...messageListeners]) {
            fn({ origin: 'http://localhost', source: null, data: { source: 'portable-viewer', type: 'accepted', revision: 1, func: 'spoof', backend: 'glsl' } })
        }
        await new Promise(r => setTimeout(r, 10))
        assert.notEqual(statusEl.className, 'success')

        // Attach a real contentWindow on frame0 and fail revision 1 to exercise frame.remove = 1 and removeEventListener = 1
        const win0 = {}
        framesCreated[0].contentWindow = win0
        for (const fn of [...messageListeners]) {
            fn({ origin: 'http://localhost', source: win0, data: { source: 'portable-viewer', type: 'failed', revision: 1, error: 'boom' } })
        }
        await new Promise(r => setTimeout(r, 10))
        assert.equal(statusEl.className, 'error')

        // Revision 2 (frame1): verify preRealmEdit was NOT injected, accept with classList.add = 1, and call setPaused/setPausedTime = 1
        const load2 = fakeWindow.__portableSelectEffect('pkg', { url: '/pkg/' })
        await new Promise(r => setTimeout(r, 20))
        assert.equal(framesCreated.length, 2)
        const frame1 = framesCreated[1]
        for (const fn of [...messageListeners]) {
            fn({ origin: 'http://localhost', source: frame1.contentWindow, data: { source: 'portable-viewer', type: 'ready' } })
        }
        assert.equal(postedToFrame.length, 1)
        assert.equal(Object.hasOwn(postedToFrame[0].edits, 'preRealmEdit'), false)
        for (const fn of [...messageListeners]) {
            fn({ origin: 'http://localhost', source: frame1.contentWindow, data: { source: 'portable-viewer', type: 'accepted', revision: 2, func: 'fx1', backend: 'glsl' } })
        }
        assert.deepEqual(await load2, { ok: true })
        assert.equal(fakeWindow.__portableSetPaused(true), undefined)
        assert.equal(fakeWindow.__portableSetPausedTime(0.5), undefined)

        // Revision 3 (frame2, contentWindow.postMessage = 1): trigger both ready postMessage and post-accept edits-replay postMessage
        const load3 = fakeWindow.__portableSelectEffect('pkg', { url: '/pkg/' })
        await new Promise(r => setTimeout(r, 20))
        assert.equal(framesCreated.length, 3)
        const frame2 = framesCreated[2]
        for (const fn of [...messageListeners]) {
            fn({ origin: 'http://localhost', source: frame2.contentWindow, data: { source: 'portable-viewer', type: 'ready' } })
        }
        // Emit a real edit from still-visible frame1 so edits !== sentEdits when frame2 is accepted
        for (const fn of [...messageListeners]) {
            fn({ origin: 'http://localhost', source: frame1.contentWindow, data: { source: 'portable-viewer', type: 'edit', name: 'gain', value: 0.4 } })
        }
        for (const fn of [...messageListeners]) {
            fn({ origin: 'http://localhost', source: frame2.contentWindow, data: { source: 'portable-viewer', type: 'accepted', revision: 3, func: 'fx2', backend: 'glsl' } })
        }
        assert.deepEqual(await load3, { ok: true })

        // 4. Non-function window.addEventListener = 1 inside loadRevision must not throw
        fakeWindow.addEventListener = 1
        globalThis.setTimeout = (fn) => {
            queueMicrotask(fn)
            return 1
        }
        const load4 = await fakeWindow.__portableSelectEffect('pkg', { url: '/pkg/' })
        assert.match(load4.error, /did not start or report/)
    } finally {
        globalThis.setTimeout = prevSetTimeout
        if (prevWindow !== undefined) globalThis.window = prevWindow
        else delete globalThis.window
        if (prevDocument !== undefined) globalThis.document = prevDocument
        else delete globalThis.document
        if (prevLocation !== undefined) globalThis.location = prevLocation
        else delete globalThis.location
        if (prevFetch !== undefined) globalThis.fetch = prevFetch
        else delete globalThis.fetch
        globalThis.setInterval = prevSetInterval
    }
})
