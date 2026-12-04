#!/usr/bin/env node
/**
 * The framing corpus: the existing 1.x programs that draw through
 * render/renderLandscape3d, render/pointsRender or render/pointsBillboardRender,
 * from the sources that shaders/tests/fixtures/camera/framing-corpus.json pins.
 * Each program is kept byte for byte in a case file named by its content hash,
 * so a program that several sources hold is one case with several IDs.
 *
 *   node shaders/scripts/framing-corpus.mjs cases --ports <dir> --noisedeck <repository>
 *   node shaders/scripts/framing-corpus.mjs verify --ports <dir> --noisedeck <repository>
 *   node shaders/scripts/framing-corpus.mjs check
 *
 * `cases` reads every source at its pinned commit with `git show`: the three
 * ports from <dir>/<repository>, noisedeck from <repository>, and this
 * repository's definitions, documentation and legacy camera tests from its own
 * history. It writes the case files, the fixture's `cases`, its `inventory` (every
 * source ID with its program's SHA-256, and how many programs each source holds)
 * and its `excluded` list. `verify` reads the sources the same way and fails
 * unless they give exactly the recorded inventory and case files. `check`
 * reads no network and no history: the case list holds exactly the inventory,
 * and every case file matches its hash.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { lex } from '../src/lang/lexer.js'
import { parse } from '../src/lang/parser.js'
import { migrate } from '../src/lang/migration.js'
import { ATTRACTOR, PLANE, SAMPLES, VOLUME, kindOf, legacyLandscape, legacyParticle, legacyValues, modeOf, nearOutput, provable, readProgram }
    from '../tests/camera-migration-projection.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const FIXTURE = 'shaders/tests/fixtures/camera/framing-corpus.json'
export const CASE_DIR = 'shaders/tests/fixtures/camera/framing-corpus'
// Byte-for-byte copies of the legacy camera tests and their hash fixtures at the pinned commit, so the binding
// needs no history: a CI checkout holds only its own commit. `verify` checks each copy against the history.
export const LEGACY_DIR = 'shaders/tests/fixtures/camera/framing-corpus-legacy'
export const legacyCopy = file => `${LEGACY_DIR}/${path.basename(file)}.txt`
export const RENDERERS = ['renderLandscape3d', 'pointsRender', 'pointsBillboardRender']

export const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
const readJson = file => JSON.parse(fs.readFileSync(path.join(repoRoot, file), 'utf8'))
const show = (repository, commit, file) => execFileSync('git', ['-C', repository, 'show', `${commit}:${file}`], { maxBuffer: 1 << 28 })
const list = (repository, commit, dir) => execFileSync('git', ['-C', repository, 'ls-tree', '-r', '--name-only', commit, '--', dir], { encoding: 'utf8' })
    .split('\n').filter(Boolean)
const namesRenderer = text => RENDERERS.some(name => new RegExp(`(^|[^A-Za-z0-9_])${name}\\s*\\(`).test(text))

/**
 * The renderers a program calls: an identifier token that names one, followed by `(`.
 * Text that does not lex is not a program, and calls none.
 */
export function renderersOf(program) {
    let tokens
    try { tokens = lex(program) } catch {
        return []
    }
    const found = new Set()
    for (let i = 0; i + 1 < tokens.length; i++) {
        if (tokens[i].type === 'IDENT' && RENDERERS.includes(tokens[i].lexeme) && tokens[i + 1].type === 'LPAREN') found.add(tokens[i].lexeme)
    }
    return RENDERERS.filter(name => found.has(name))
}

/** The numbered cases of the migration's report, the values it cannot migrate exactly, that a program raises, in order. */
export function exemptionsOf(program) {
    return [...new Set(migrate(program).report.filter(entry => entry.kind === 'case').map(entry => entry.case))].sort((a, b) => a - b)
}

/**
 * What the projection proof must check in a program, one entry per renderer call in text order: the count of
 * fixed content points that 1.x draws on or near each output the report lets the proof use, at each sample.
 * A renderer that proves no point records why: the report's entry for its line, a view mode that is not a
 * literal, flat particles (which no camera frames), or no content point near the output.
 */
export function proofPlan(program) {
    const { report } = migrate(program)
    const { renderers, lets } = readProgram(program)
    return renderers.map(call => {
        const entry = { renderer: call.name, line: call.loc.line }
        const kind = kindOf(call.name)
        const outputs = provable(report, call.loc.line)
        if (!outputs.length) {
            const own = report.filter(item => item.line === call.loc.line)
            const kinds = [...new Set(own.filter(item => item.kind === 'unsupported' || item.kind === 'skipped').map(item => item.kind))]
            const cases = [...new Set(own.filter(item => item.kind === 'case' && [3, 4, 5, 6, 9].includes(item.case)).map(item => item.case))].sort((a, b) => a - b)
            const reason = kinds.length ? `the report: ${kinds.join(', ')}` : `the report's case ${cases.join(', ')}`
            return { ...entry, points: 0, reason }
        }
        const mode = modeOf(call, kind)
        if (mode === null) return { ...entry, points: 0, reason: 'a view mode that is not a literal' }
        if (kind !== 'landscape' && mode === 'flat') return { ...entry, points: 0, reason: 'flat particles' }
        let points = 0
        for (const s of SAMPLES) {
            const values = legacyValues(call, lets, s)
            for (const out of outputs) {
                for (const p of kind === 'landscape' ? VOLUME : [...ATTRACTOR, ...PLANE]) {
                    const at = kind === 'landscape' ? legacyLandscape(p, values, out) : legacyParticle(p, values, out, kind === 'billboard')
                    if (at && nearOutput(at.pixel, out)) points++
                }
            }
        }
        return points ? { ...entry, points } : { ...entry, points: 0, reason: 'no content point near the output' }
    })
}

/** Walk an AST and return every Call node in program order. */
function walkCalls(node, out = []) {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) {
        for (const item of node) walkCalls(item, out)
        return out
    }
    if (node.type === 'Call') out.push(node)
    for (const value of Object.values(node)) walkCalls(value, out)
    return out
}

/**
 * What the rendered coverage check must observe in a program, one entry per renderer call in text order:
 * its renderer name, line, view mode, and — only when the program's own inputs legitimately draw zero 3D
 * content — the structural reason (`heightmap3d has no heightTex` for empty volumes, `pointsRender density
 * is 0` for zero-density particle calls). Every other renderer call must produce non-empty coverage on both
 * 1.x and 2.x.
 */
export function coveragePlan(program) {
    const ast = parse(lex(program))
    const heightmaps = walkCalls(ast).filter(node => node.name === 'heightmap3d')
    const emptyVolume = heightmaps.length > 0 && !heightmaps.some(node => node.kwargs && 'heightTex' in node.kwargs)
    const { renderers } = readProgram(program)
    return renderers.map(call => {
        const kind = kindOf(call.name)
        const mode = modeOf(call, kind)
        const entry = { renderer: call.name, line: call.loc.line, mode }
        if (kind === 'landscape' && emptyVolume) {
            return { ...entry, allowEmpty: 'exact', reason: 'heightmap3d has no heightTex' }
        }
        if (call.name === 'pointsRender' && call.kwargs?.density?.type === 'Number' && call.kwargs.density.value === 0) {
            return { ...entry, allowEmpty: 'optional', reason: 'pointsRender density is 0' }
        }
        return entry
    })
}

/**
 * The rendered coverage results against the corpus: `results` maps each case's first ID to an object keyed by
 * `${backend}:${width}x${height}`, each holding an array of `{ renderer, lit1, lit2, inter, uni, iou }` entries
 * aligned with `entry.coverage`. Fails on any missing/stray case, missing/stray backend-resolution pair, step
 * count or renderer mismatch, empty coverage where non-empty is required, asymmetric empty coverage, or IoU
 * below threshold outside named Section 8.4 exemptions (case 1: orthographic particles on non-square outputs).
 */
export function renderProblems(cases, results, check) {
    const problems = []
    const listed = new Set()
    const expectedKeys = []
    for (const backend of check.backends) {
        for (const [width, height] of check.resolutions) expectedKeys.push({ key: `${backend}:${width}x${height}`, backend, width, height })
    }
    const expectedKeySet = new Set(expectedKeys.map(item => item.key))
    const minIou = check.coverageIntersectionOverUnion
    for (const entry of cases) {
        const id = entry.ids[0].id
        listed.add(id)
        const plan = entry.coverage ?? []
        if (!plan.length) { problems.push(`${id} records no coverage plan`); continue }
        const caseResult = results.get(id)
        if (!caseResult) { problems.push(`${id} has no rendered result`); continue }
        for (const key of Object.keys(caseResult)) {
            if (!expectedKeySet.has(key)) problems.push(`${id}: unexpected render key ${key}`)
        }
        for (const { key, width, height } of expectedKeys) {
            const steps = caseResult[key]
            if (!Array.isArray(steps)) { problems.push(`${id} (${key}) has no step results`); continue }
            if (steps.length !== plan.length) {
                problems.push(`${id} (${key}): observed ${steps.length} renderer steps, expected ${plan.length}`)
                continue
            }
            for (let i = 0; i < plan.length; i++) {
                const expected = plan[i]
                const got = steps[i]
                const label = `${id} (${key}) step ${i} (${expected.renderer} line ${expected.line})`
                if (got.renderer !== expected.renderer) {
                    problems.push(`${label}: observed renderer ${got.renderer}`)
                    continue
                }
                if (expected.allowEmpty === 'exact') {
                    if (got.lit1 !== 0 || got.lit2 !== 0) {
                        problems.push(`${label}: expected empty volume (${expected.reason}), observed lit1=${got.lit1}, lit2=${got.lit2}`)
                    }
                    continue
                }
                if (expected.allowEmpty === 'optional' && got.lit1 === 0 && got.lit2 === 0) continue
                if (!(got.lit1 > 0) || !(got.lit2 > 0)) {
                    problems.push(`${label}: empty coverage (lit1=${got.lit1}, lit2=${got.lit2})`)
                    continue
                }
                const exemptCase1 = width !== height && expected.mode === 'ortho' &&
                    expected.renderer !== 'renderLandscape3d' && (entry.exempt ?? []).includes(1)
                if (!exemptCase1 && !(got.iou >= minIou)) {
                    problems.push(`${label}: IoU ${got.iou.toFixed(6)} is below ${minIou} (lit1=${got.lit1}, lit2=${got.lit2}, inter=${got.inter}, uni=${got.uni})`)
                }
            }
        }
    }
    for (const id of results.keys()) if (!listed.has(id)) problems.push(`${id} has a rendered result but is not a listed case`)
    return problems
}

/**
 * The proof results against the recorded plans: `results` maps each case's first ID to the count of points
 * its proof checked. Each case's count must be its plan's, so a program whose proof is skipped or cut short
 * fails even when the other programs' points are many; a renderer that proves no point must record why.
 */
export function proofProblems(cases, results) {
    const problems = []
    const listed = new Set()
    for (const entry of cases) {
        const id = entry.ids[0].id
        listed.add(id)
        for (const item of entry.proof ?? []) {
            if (!(item.points > 0) && !item.reason) problems.push(`${id}: ${item.renderer} on line ${item.line} proves no point and records no reason`)
        }
        const expected = (entry.proof ?? []).reduce((sum, item) => sum + item.points, 0)
        if (!entry.proof?.length) problems.push(`${id} records no proof plan`)
        if (!results.has(id)) problems.push(`${id} has no proof result`)
        else if (results.get(id) !== expected) problems.push(`${id}: its proof checked ${results.get(id)} points, and its plan records ${expected}`)
    }
    for (const id of results.keys()) if (!listed.has(id)) problems.push(`${id} has a proof result but is not a listed case`)
    return problems
}

/** The `.. code-block::` bodies of a reStructuredText file, each with the line its first body line is on. */
function rstBlocks(text) {
    const lines = text.split('\n'), blocks = []
    for (let i = 0; i < lines.length; i++) {
        if (!/^\s*\.\. code-block::/.test(lines[i])) continue
        const indent = /^(\s*)/.exec(lines[i])[1].length
        let j = i + 1
        while (j < lines.length && lines[j].trim() === '') j++
        const body = []
        const start = j + 1
        for (; j < lines.length; j++) {
            if (lines[j].trim() !== '' && /^(\s*)/.exec(lines[j])[1].length <= indent) break
            body.push(lines[j])
        }
        const strip = Math.min(...body.filter(line => line.trim()).map(line => /^(\s*)/.exec(line)[1].length))
        blocks.push({ line: start, text: body.map(line => line.slice(strip)).join('\n').replace(/\s+$/, '') + '\n' })
    }
    return blocks
}

/** The fenced code blocks of a Markdown file. */
function markdownBlocks(text) {
    const blocks = [], re = /^```[^\n]*\n([\s\S]*?)^```/gm
    for (let m; (m = re.exec(text));) blocks.push({ line: text.slice(0, m.index).split('\n').length + 1, text: m[1] })
    return blocks
}

/** The programs of a program list: `{ programs: { key: { dsl } } }`, or the same map at the top level. */
function programsOfList(json, label) {
    const map = json && typeof json.programs === 'object' && !Array.isArray(json.programs) ? json.programs : json
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error(`${label}: not a map of programs`)
    const entries = Object.entries(map)
    if (!entries.length || !entries.every(([, value]) => typeof value?.dsl === 'string')) throw new Error(`${label}: an entry has no dsl string`)
    return entries
}

/**
 * The legacy camera tests' cases at the pinned commit: the test's own table, expanded through its program
 * template, and bound to the hash fixture that the test records them in. Returns the programs, or throws.
 */
export function legacyPrograms(legacy, read) {
    const test = read(legacy.test)
    if (sha256(test) !== legacy.testSha256) throw new Error(`${legacy.test} is not the pinned test`)
    const hashes = read(legacy.hashFixture.path)
    if (sha256(hashes) !== legacy.hashFixture.sha256) throw new Error(`${legacy.hashFixture.path} is not the pinned hash fixture`)
    const lines = test.toString('utf8').split('\n')
    const template = /^const dsl = `(.*)`$/.exec(lines[legacy.templateLine - 1].trim())?.[1]
    if (!template) throw new Error(`${legacy.test}:${legacy.templateLine} is not the program template`)
    // The case table, as the test writes it, between its recorded lines.
    const table = lines.slice(legacy.tableLines[0] - 1, legacy.tableLines[1]).join('\n')
    const literal = legacy.tableForm === 'entries'
        ? /Object\.entries\((\{[\s\S]*\})\)\)/.exec(table)?.[1]
        : /of (\[[\s\S]*\])\)\s*\{/.exec(table)?.[1]
    if (!literal) throw new Error(`${legacy.test}:${legacy.tableLines.join('-')} is not the case table`)
    // A pinned test's literal table, evaluated to bind the recorded cases to it.
    const value = new Function(`return ${literal}`)()
    const table2 = legacy.tableForm === 'entries'
        ? Object.fromEntries(Object.entries(value).map(([name, args]) => [name, { args }]))
        : Object.fromEntries(value.map(([name, chain, args]) => [name, { chain, args }]))
    const problems = []
    if (JSON.stringify(table2) !== JSON.stringify(legacy.cases)) problems.push(`${legacy.name}: the recorded cases are not the table of ${legacy.test}`)
    const parsed = JSON.parse(hashes.toString('utf8'))
    const keySets = legacy.hashFixture.backends ? legacy.hashFixture.backends.map(backend => Object.keys(parsed[backend] ?? {})) : [Object.keys(parsed)]
    if (legacy.hashFixture.backends && JSON.stringify(Object.keys(parsed).sort()) !== JSON.stringify([...legacy.hashFixture.backends].sort())) {
        problems.push(`${legacy.hashFixture.path}: its backends are not ${legacy.hashFixture.backends.join(', ')}`)
    }
    for (const keys of keySets) {
        if (JSON.stringify([...keys].sort()) !== JSON.stringify(Object.keys(legacy.cases).sort())) {
            problems.push(`${legacy.hashFixture.path}: its case keys ${keys.join(', ')} are not the recorded cases ${Object.keys(legacy.cases).join(', ')}`)
        }
    }
    if (problems.length) throw new Error(problems.join('; '))
    return Object.entries(legacy.cases).map(([name, values]) => ({
        name, program: new Function(...Object.keys(values), `return \`${template}\``)(...Object.values(values)),
    }))
}

/** Collect every source program with its ID, and how many programs each source holds. */
export function collectPrograms({ fixture, ports, noisedeck }) {
    const out = [], excluded = [], scanned = {}
    for (const port of fixture.sources.ports) {
        const repository = path.join(ports, port.repository)
        const files = list(repository, port.commit, 'parity').filter(name => name.endsWith('.dsl'))
        scanned[`port/${port.repository}`] = files.length
        for (const file of files) {
            out.push({ id: `port/${port.repository}/${file}`, source: { kind: 'port', repository: port.repository, commit: port.commit, path: file },
                program: show(repository, port.commit, file).toString('utf8') })
        }
    }
    const nd = fixture.sources.noisedeck
    for (const [name, entry] of Object.entries(nd.lists)) {
        const bytes = show(noisedeck, nd.commit, entry.path)
        if (sha256(bytes) !== entry.sha256) throw new Error(`noisedeck ${entry.path} at ${nd.commit} is not the pinned list (${sha256(bytes)})`)
        const programs = programsOfList(JSON.parse(bytes.toString('utf8')), entry.path)
        scanned[`noisedeck/${name}`] = programs.length
        for (const [key, value] of programs) {
            out.push({ id: `noisedeck/${name}/${key}`, source: { kind: 'noisedeck', commit: nd.commit, path: entry.path, key }, program: value.dsl })
        }
    }
    const nm = fixture.sources.noisemaker
    const definitions = list(repoRoot, nm.commit, 'shaders/effects').filter(name => name.endsWith('/definition.json'))
    scanned['definition'] = definitions.length
    for (const file of definitions) {
        const definition = JSON.parse(show(repoRoot, nm.commit, file).toString('utf8'))
        if (typeof definition.defaultProgram === 'string') {
            out.push({ id: `definition/${path.dirname(file).slice('shaders/effects/'.length)}`,
                source: { kind: 'definition', commit: nm.commit, path: file, field: 'defaultProgram' }, program: definition.defaultProgram })
        }
    }
    const documents = [...list(repoRoot, nm.commit, 'docs').filter(name => name.endsWith('.rst')),
        ...list(repoRoot, nm.commit, 'shaders/effects').filter(name => name.endsWith('/help.md'))]
    scanned['documentation'] = documents.length
    for (const file of documents) {
        const text = show(repoRoot, nm.commit, file).toString('utf8')
        const blocks = file.endsWith('.md') ? markdownBlocks(text) : rstBlocks(text)
        for (const block of blocks) {
            if (!renderersOf(block.text).length) {
                if (namesRenderer(block.text)) excluded.push({ id: `documentation/${file}:${block.line}`, reason: 'a code block that names a renderer but is not a program: it does not lex' })
                continue
            }
            const wrap = nm.documentationWraps?.[`${file}:${block.line}`]
            if (wrap?.excluded) { excluded.push({ id: `documentation/${file}:${block.line}`, reason: wrap.excluded }); continue }
            // A block of one-line examples is one program per line: each line, wrapped as the fixture records.
            const parts = wrap?.split === 'lines'
                ? block.text.split('\n').map((text, i) => ({ text, line: block.line + i })).filter(part => part.text.trim() && !/^\s*\/\//.test(part.text))
                : [{ text: block.text, line: block.line }]
            for (const part of parts) {
                const body = part.text.endsWith('\n') ? part.text : part.text + '\n'
                const program = wrap ? `${wrap.before ?? ''}${body}${wrap.after ?? ''}` : part.text
                out.push({ id: `documentation/${file}:${part.line}`, source: { kind: 'documentation', commit: nm.commit, path: file, line: part.line, ...(wrap ? { wrapped: wrap } : {}) }, program })
            }
        }
        // A renderer named outside a code block is prose, not a program.
        const inline = text.split('\n').map((line, i) => [i + 1, line]).filter(([, line]) => namesRenderer(line))
            .filter(([n]) => !blocks.some(block => n >= block.line && n < block.line + block.text.split('\n').length))
        for (const [n] of inline) excluded.push({ id: `documentation/${file}:${n}`, reason: 'a renderer named in prose, not a program' })
    }
    for (const legacy of nm.legacy) {
        const programs = legacyPrograms(legacy, file => show(repoRoot, nm.commit, file))
        scanned[`legacy/${legacy.name}`] = programs.length
        for (const { name, program } of programs) {
            out.push({ id: `legacy/${legacy.name}/${name}`, source: { kind: 'legacy', commit: nm.commit, path: legacy.test, line: legacy.templateLine, values: legacy.cases[name] }, program })
        }
    }
    return { programs: out, excluded, scanned }
}

/** The corpus that the sources give: its cases, its inventory and its exclusions. */
export function corpusFromSources({ fixture, ports, noisedeck }) {
    const { programs, excluded, scanned } = collectPrograms({ fixture, ports, noisedeck })
    const byHash = new Map(), ids = {}
    for (const item of programs) {
        const renderers = renderersOf(item.program)
        if (!renderers.length) {
            // A saved program that does not lex but names a renderer is a corpus gap, not a non-program: refuse it.
            let lexes = true
            try { lex(item.program) } catch { lexes = false }
            if (namesRenderer(item.program) && !lexes) {
                if (item.source.kind !== 'documentation') throw new Error(`${item.id} names a renderer but does not lex`)
                excluded.push({ id: item.id, reason: 'a documentation block that is not a program: it does not lex' })
            }
            continue
        }
        const hash = sha256(item.program)
        ids[item.id] = hash
        if (!byHash.has(hash)) byHash.set(hash, { file: `${CASE_DIR}/${hash.slice(0, 16)}.dsl`, sha256: hash, renderers, ids: [], program: item.program })
        byHash.get(hash).ids.push({ id: item.id, source: item.source })
    }
    const cases = [...byHash.values()].map(entry => ({ ...entry, ids: entry.ids.sort((a, b) => a.id.localeCompare(b.id)) }))
        .sort((a, b) => a.ids[0].id.localeCompare(b.ids[0].id))
    const inventory = { scanned: Object.fromEntries(Object.entries(scanned).sort(([a], [b]) => a.localeCompare(b))),
        ids: Object.fromEntries(Object.entries(ids).sort(([a], [b]) => a.localeCompare(b))) }
    return { cases, inventory, excluded: excluded.sort((a, b) => a.id.localeCompare(b.id)) }
}

/** The SHA-256 of an inventory, which the fixture test pins apart from the fixture. */
export const inventoryDigest = inventory => sha256(JSON.stringify(inventory))

/** Write the case files and the fixture's case list, inventory and exclusions. */
export function writeCases({ ports, noisedeck }) {
    const fixture = readJson(FIXTURE)
    const { cases, inventory, excluded } = corpusFromSources({ fixture, ports, noisedeck })
    fs.mkdirSync(path.join(repoRoot, CASE_DIR), { recursive: true })
    const keep = new Set(cases.map(entry => path.basename(entry.file)))
    for (const name of fs.readdirSync(path.join(repoRoot, CASE_DIR))) {
        if (!keep.has(name)) fs.unlinkSync(path.join(repoRoot, CASE_DIR, name))
    }
    for (const entry of cases) fs.writeFileSync(path.join(repoRoot, entry.file), entry.program)
    fs.mkdirSync(path.join(repoRoot, LEGACY_DIR), { recursive: true })
    for (const legacy of fixture.sources.noisemaker.legacy) {
        for (const file of [legacy.test, legacy.hashFixture.path]) {
            fs.writeFileSync(path.join(repoRoot, legacyCopy(file)), show(repoRoot, fixture.sources.noisemaker.commit, file))
        }
    }
    fixture.cases = cases.map(({ file, sha256: hash, renderers, ids, program }) => ({
        file, sha256: hash, renderers, ids, exempt: exemptionsOf(program), proof: proofPlan(program), coverage: coveragePlan(program),
    }))
    fixture.inventory = inventory
    fixture.excluded = excluded
    fs.writeFileSync(path.join(repoRoot, FIXTURE), JSON.stringify(fixture, null, 2) + '\n')
    return { cases: cases.length, ids: Object.keys(inventory.ids).length, excluded: excluded.length, inventorySha256: inventoryDigest(inventory) }
}

/** Fail unless the sources give exactly the recorded inventory, cases and case files. */
export function verifySources({ ports, noisedeck }) {
    const fixture = readJson(FIXTURE)
    const { cases, inventory, excluded } = corpusFromSources({ fixture, ports, noisedeck })
    const problems = []
    if (JSON.stringify(inventory) !== JSON.stringify(fixture.inventory)) problems.push('the sources do not give the recorded inventory')
    if (JSON.stringify(excluded) !== JSON.stringify(fixture.excluded)) problems.push('the sources do not give the recorded exclusions')
    // The exemptions, proof plans and coverage plans come from the migration and AST, not the sources; the fixture test recomputes them.
    const recorded = JSON.stringify(fixture.cases.map(({ exempt, proof, coverage, ...entry }) => entry))
    if (JSON.stringify(cases.map(({ program, ...entry }) => entry)) !== recorded) problems.push('the sources do not give the recorded cases')
    for (const entry of cases) {
        const file = path.join(repoRoot, entry.file)
        if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== entry.program) problems.push(`${entry.file} is not the program its sources hold`)
    }
    for (const legacy of fixture.sources.noisemaker.legacy) {
        for (const file of [legacy.test, legacy.hashFixture.path]) {
            const copy = path.join(repoRoot, legacyCopy(file))
            if (!fs.existsSync(copy) || !fs.readFileSync(copy).equals(show(repoRoot, fixture.sources.noisemaker.commit, file))) {
                problems.push(`${legacyCopy(file)} is not ${file} at ${fixture.sources.noisemaker.commit}`)
            }
        }
    }
    return problems
}

/**
 * The offline check: the case list holds exactly the inventory, every ID in the one case whose program its
 * source holds; every listed case file holds its hash and calls its renderers; no other file is in the case
 * directory. `readCase(file)` returns a case file's text, or null when it is missing.
 */
export function checkFixture(fixture, readCase, listCaseDir) {
    const problems = []
    const inventory = fixture.inventory?.ids ?? {}
    const placed = new Map()
    for (const entry of fixture.cases ?? []) {
        const text = readCase(entry.file)
        if (text === null) { problems.push(`${entry.file} is missing`); continue }
        if (sha256(text) !== entry.sha256) problems.push(`${entry.file} does not hash to ${entry.sha256}`)
        if (JSON.stringify(renderersOf(text)) !== JSON.stringify(entry.renderers)) problems.push(`${entry.file} calls ${renderersOf(text).join(', ')}, not ${entry.renderers.join(', ')}`)
        if (!entry.ids?.length) problems.push(`${entry.file} has no ID`)
        for (const { id } of entry.ids ?? []) {
            if (placed.has(id)) problems.push(`${id} is listed twice`)
            placed.set(id, entry.sha256)
            if (!(id in inventory)) problems.push(`${id} is not in the inventory`)
            else if (inventory[id] !== entry.sha256) problems.push(`${id} is listed under ${entry.file}, but its source holds the program ${inventory[id]}`)
        }
    }
    for (const id of Object.keys(inventory)) if (!placed.has(id)) problems.push(`${id} is in the inventory but no case lists it`)
    const listed = new Set((fixture.cases ?? []).map(entry => path.basename(entry.file)))
    for (const name of listCaseDir()) if (!listed.has(name)) problems.push(`${CASE_DIR}/${name} is not listed`)
    return problems
}

/** The offline check against the fixture and case files on disk. */
export function checkCases() {
    const fixture = readJson(FIXTURE)
    return checkFixture(fixture, file => {
        const full = path.join(repoRoot, file)
        return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null
    }, () => fs.readdirSync(path.join(repoRoot, CASE_DIR)))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [command, ...rest] = process.argv.slice(2)
    const flag = name => { const i = rest.indexOf(name); return i === -1 ? null : rest[i + 1] }
    if (command === 'cases' || command === 'verify') {
        const ports = flag('--ports'), noisedeck = flag('--noisedeck')
        if (!ports || !noisedeck) throw new Error(`${command} needs --ports <dir> and --noisedeck <repository>`)
        if (command === 'cases') console.log(JSON.stringify(writeCases({ ports: path.resolve(ports), noisedeck: path.resolve(noisedeck) })))
        else {
            const problems = verifySources({ ports: path.resolve(ports), noisedeck: path.resolve(noisedeck) })
            for (const problem of problems) console.error(problem)
            if (problems.length) process.exit(1)
            console.log('the sources give the recorded inventory, cases and case files')
        }
    } else if (command === 'check') {
        const problems = checkCases()
        for (const problem of problems) console.error(problem)
        if (problems.length) process.exit(1)
        console.log(`${readJson(FIXTURE).cases.length} cases hold the inventory's ${Object.keys(readJson(FIXTURE).inventory.ids).length} IDs`)
    } else {
        console.error('Usage: framing-corpus.mjs cases|verify --ports <dir> --noisedeck <repository> | check')
        process.exit(2)
    }
}
