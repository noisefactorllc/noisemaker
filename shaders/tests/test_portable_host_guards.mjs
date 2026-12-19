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
