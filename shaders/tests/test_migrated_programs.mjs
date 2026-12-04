// The programs that the 2.x line rewrote from their 1.x text: renderer
// programs in the wide-gamut corpus, in the Portable render cases and in the
// effects' own data. Each one is migrate()'s text of its 1.x program, with the
// migration directive, so migrate() leaves it as it is.
// fixtures/migration/migrated-programs.json lists each program by its file and
// JSON pointer, with its 1.x text as the 2.x line held it at `source`.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { lex, parse, migrate, MIGRATION_REVISION } from '../src/lang/index.js'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const FIXTURE = JSON.parse(fs.readFileSync(new URL('./fixtures/migration/migrated-programs.json', import.meta.url), 'utf8'))

// The value at a JSON pointer (RFC 6901).
const at = (value, pointer) => pointer.split('/').slice(1)
    .reduce((item, token) => item?.[token.replace(/~1/g, '/').replace(/~0/g, '~')], value)
const readJson = file => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'))
const revisionOf = text => parse(lex(text)).migration?.value

/**
 * The listed programs whose text is not migrate()'s text of their 1.x
 * program, as `<file>#<pointer>`.
 * @param {Array<{file: string, pointer: string, program: string}>} programs
 * @param {(file: string) => object} read - The parsed file
 */
function drift(programs, read) {
    return programs
        .filter(({ file, pointer, program }) => at(read(file), pointer) !== migrate(program).source)
        .map(({ file, pointer }) => `${file}#${pointer}`)
}

// A program: optional comments, then a search line that ends with a newline.
const PROGRAM = /^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*search[ \t]+[A-Za-z_]\w*(?:[ \t]*,[ \t]*[A-Za-z_]\w*)*[ \t]*\r?\n/

function programsIn(value, pointer) {
    if (typeof value === 'string') return PROGRAM.test(value) ? [{ pointer, text: value }] : []
    if (Array.isArray(value)) return value.flatMap((item, i) => programsIn(item, `${pointer}/${i}`))
    if (value && typeof value === 'object') {
        return Object.entries(value).flatMap(([key, item]) => programsIn(item, `${pointer}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`))
    }
    return []
}

function filesUnder(dir) {
    return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(entry => {
        const relative = `${dir}/${entry.name}`
        return entry.isDirectory() ? filesUnder(relative) : [relative]
    })
}

// Where the 1.x programs that tests and tools read live: these files hold 1.x
// programs, and the migrated ones among them.
const HOLDERS = [
    ...filesUnder('shaders/tests/fixtures/wide-gamut/cases').filter(file => file.endsWith('.json')),
    'shaders/tests/fixtures/portable/render-cases.json',
    ...filesUnder('shaders/effects').filter(file => /\/(definition|parity-case)\.json$/.test(file)),
].sort()

test('the fixture lists 1.x programs, each once', () => {
    assert.match(FIXTURE.source, /^[0-9a-f]{40}$/)
    assert.ok(FIXTURE.programs.length > 0)
    const keys = FIXTURE.programs.map(({ file, pointer }) => `${file}#${pointer}`)
    assert.deepEqual([...new Set(keys)], keys, 'no program is listed twice')
    for (const { file, pointer, program } of FIXTURE.programs) {
        assert.equal(revisionOf(program), undefined, `${file}#${pointer}: a 1.x program has no migration directive`)
        assert.equal(migrate(program).changed, true, `${file}#${pointer}: migrate() rewrites the 1.x program`)
    }
})

test('each listed program is migrate() of its 1.x text, directive included', () => {
    assert.deepEqual(drift(FIXTURE.programs, readJson), [])
    for (const { file, pointer } of FIXTURE.programs) {
        assert.equal(revisionOf(at(readJson(file), pointer)), MIGRATION_REVISION, `${file}#${pointer}`)
    }
})

test('a program that differs from migrate() of its 1.x text fails the check', () => {
    const [first] = FIXTURE.programs
    // The files as read, with the first listed program edited.
    const editing = edit => file => {
        const value = readJson(file)
        if (file !== first.file) return value
        const tokens = first.pointer.split('/').slice(1).map(token => token.replace(/~1/g, '/').replace(/~0/g, '~'))
        const holder = tokens.slice(0, -1).reduce((item, token) => item[token], value)
        holder[tokens.at(-1)] = edit(holder[tokens.at(-1)])
        return value
    }
    const key = `${first.file}#${first.pointer}`
    const lastDigit = text => text.replace(/\d(?=\D*$)/, digit => String((Number(digit) + 1) % 10))
    assert.deepEqual(drift(FIXTURE.programs, editing(lastDigit)), [key], 'a changed value fails')
    const withoutDirective = text => text.split('\n').filter(line => !/^migration\s+\d+\s*$/.test(line)).join('\n')
    assert.deepEqual(drift(FIXTURE.programs, editing(withoutDirective)), [key], 'a program without its directive fails')
})

test('each program with the directive in the corpus, the render cases and the effects\' data is listed', () => {
    const listed = new Set(FIXTURE.programs.map(({ file, pointer }) => `${file}#${pointer}`))
    const marked = HOLDERS.flatMap(file => programsIn(readJson(file), '')
        .filter(({ text }) => revisionOf(text) !== undefined)
        .map(({ pointer }) => `${file}#${pointer}`))
    assert.deepEqual(marked.filter(key => !listed.has(key)), [], 'a migrated program here needs its 1.x text in migrated-programs.json')
    assert.deepEqual([...listed].filter(key => !marked.includes(key)), [], 'each listed program is in a file the check reads')
})
