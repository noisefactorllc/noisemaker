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
