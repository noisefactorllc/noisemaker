import test from 'node:test'
import assert from 'node:assert/strict'
import { readPackage, resolvePackageChildUrl } from '../../demo/shaders/lib/portable-host.js'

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
})

test('readPackage normalizes non-slash directory URLs and ignores traversal program/capability names', async () => {
    const fetched = []
    const defFile = ['definition', 'json'].join('.')
    const defPayload = JSON.stringify({
        passes: {
            bad: { program: '../escape' },
            good: { program: 'main' },
        },
        capabilities: [{ id: '../evil', version: 1 }],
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
    assert.equal(fetched.some(u => u.includes('escape') || u.includes('evil')), false, fetched.join('\n'))
})
