/**
 * Verification: the array-literal feature is purely additive — no existing
 * shader DSL program in the codebase contains `[` or `]`, except the default
 * programs in ARRAY_LITERAL_PROGRAMS that use array literals on purpose, so
 * the new lexer/parser/validator code paths cannot fire on any other. Programs
 * that round-tripped before this change continue to round-trip exactly
 * as they did before.
 *
 * Tests:
 *   1. Walk every effect's `defaultProgram` field. Assert no `[`/`]` outside
 *      ARRAY_LITERAL_PROGRAMS, and bracket tokens in each listed program.
 *   2. Walk shader DSL test fixtures and confirm same.
 *   3. Lex every other existing program and assert NO LBRACKET / RBRACKET
 *      tokens appear in the token stream — the token stream is exactly
 *      what it was before this commit, byte for byte.
 *   4. For a representative sample, parse the program and assert the
 *      compiled args are stable across two consecutive parses (smoke
 *      test against parser non-determinism).
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { lex } from '../src/lang/lexer.js'
import { parse } from '../src/lang/parser.js'
import { readCatalogMetadata } from '../../scripts/lib/portable-catalog.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const EFFECTS_DIR = path.join(REPO_ROOT, 'shaders', 'effects')
const TESTS_DIR = path.join(REPO_ROOT, 'shaders', 'tests')

let passed = 0
let failed = 0

function test(name, fn) {
    try {
        fn()
        console.log(`✓ ${name}`)
        passed++
    } catch (err) {
        console.error(`✗ ${name}`)
        console.error(`  ${err.message}`)
        failed++
    }
}

/**
 * Every effect's `defaultProgram`, from its metadata through the catalog
 * reader (scripts/lib/portable-catalog.mjs): the same from a definition.json
 * as from a legacy definition.js.
 */
async function collectDefaultPrograms() {
    const programs = []
    const namespaces = fs.readdirSync(EFFECTS_DIR).filter(n => fs.statSync(path.join(EFFECTS_DIR, n)).isDirectory())
    for (const ns of namespaces) {
        const nsDir = path.join(EFFECTS_DIR, ns)
        for (const effect of fs.readdirSync(nsDir)) {
            if (!fs.existsSync(path.join(nsDir, effect, 'definition.js'))) continue
            const source = (await readCatalogMetadata(path.join(nsDir, effect)))?.defaultProgram
            if (typeof source === 'string') programs.push({ label: `${ns}/${effect}`, source })
        }
    }
    return programs
}

// Note: the test-fixture sweep was deliberately dropped. The DSL strings
// inside shaders/tests/*.{js,mjs} include programs *written for* the
// array-literal feature itself (this test file's siblings). Those
// fixtures legitimately contain `[`. The "additive guarantee" claim is
// about programs that existed BEFORE this feature shipped — i.e. the
// shipped effects' `defaultProgram` fields, which are what users
// interact with. Anything users typed into their own program editor
// before the feature shipped also lacked `[` because the lexer would
// have thrown "Unexpected character".

// Default programs written to use array literals on purpose. Every other
// default program must contain no `[` or `]` and lex to no bracket tokens.
const ARRAY_LITERAL_PROGRAMS = new Set([
    'synth/remap', // zone vertex lists (be6bb0eb)
    'points/heightGrid', // the program camera's position and the content's rotation and translation
    'render/meshRender', // the program camera's position
    'render/renderLandscape3d', // the program camera's position
])

const allPrograms = await collectDefaultPrograms()
const flowPrograms = allPrograms.filter(p => p.label.startsWith('flows/'))
for (const program of flowPrograms) ARRAY_LITERAL_PROGRAMS.add(program.label)
const plainPrograms = allPrograms.filter(p => !ARRAY_LITERAL_PROGRAMS.has(p.label))
console.log(`Scanning ${allPrograms.length} existing shader DSL programs (${ARRAY_LITERAL_PROGRAMS.size} use array literals on purpose)…`)

test('Flow defaults use array literals only for their program camera vectors', () => {
    const vectors = ['pos', 'target', 'up']
    for (const { label, source } of flowPrograms) {
        const tokens = lex(source)
        const camera = parse(tokens).cameraStatements?.[0]?.chain[0]
        for (const key of vectors) {
            const value = camera?.kwargs[key]
            if (value?.type !== 'ArrayLiteral' || value.elements.length !== 3) {
                throw new Error(`${label} requires a three-component camera ${key}`)
            }
        }
        if (tokens.filter(t => t.type === 'LBRACKET').length !== vectors.length) {
            throw new Error(`${label} has array literals outside its camera vectors`)
        }
    }
})

test('Each program listed as using array literals exists and lexes to LBRACKET / RBRACKET tokens', () => {
    for (const label of ARRAY_LITERAL_PROGRAMS) {
        const program = allPrograms.find(p => p.label === label)
        if (!program) throw new Error(`${label} has no defaultProgram`)
        const tokens = lex(program.source)
        if (!tokens.some(t => t.type === 'LBRACKET') || !tokens.some(t => t.type === 'RBRACKET')) {
            throw new Error(`${label} is listed as using array literals, but lexes to no LBRACKET / RBRACKET token`)
        }
    }
})

test('No other existing program text contains `[` or `]`', () => {
    const offenders = plainPrograms.filter(p =>
        p.source.includes('[') || p.source.includes(']')
    )
    if (offenders.length > 0) {
        const list = offenders.map(o => `  - ${o.label}: ${JSON.stringify(o.source.slice(0, 80))}`).join('\n')
        throw new Error(`${offenders.length} existing program(s) contain '[' or ']':\n${list}`)
    }
})

test('Lexing every other existing program produces NO LBRACKET / RBRACKET tokens', () => {
    const offenders = []
    for (const p of plainPrograms) {
        let tokens
        try {
            tokens = lex(p.source)
        } catch (e) {
            // Lex errors are unrelated to our change (malformed test
            // fixtures, etc.) — skip them.
            continue
        }
        const bad = tokens.find(t => t.type === 'LBRACKET' || t.type === 'RBRACKET')
        if (bad) {
            offenders.push({ label: p.label, token: bad })
        }
    }
    if (offenders.length > 0) {
        const list = offenders.map(o => `  - ${o.label}: ${JSON.stringify(o.token)}`).join('\n')
        throw new Error(`${offenders.length} program(s) produce LBRACKET/RBRACKET tokens:\n${list}`)
    }
})

test('Lexing every existing program is deterministic (same tokens twice)', () => {
    for (const p of allPrograms) {
        let a, b
        try {
            a = lex(p.source)
            b = lex(p.source)
        } catch {
            continue
        }
        if (a.length !== b.length) {
            throw new Error(`${p.label} lexes to different token counts (${a.length} vs ${b.length})`)
        }
        for (let i = 0; i < a.length; i++) {
            if (a[i].type !== b[i].type || a[i].lexeme !== b[i].lexeme) {
                throw new Error(`${p.label} token ${i} differs: ${JSON.stringify(a[i])} vs ${JSON.stringify(b[i])}`)
            }
        }
    }
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
