import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const workflow = name => readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8')
const pushBlock = text => text.match(/\n {2}push:\n([\s\S]*?)(?=\n {2}[a-z_]+:|\npermissions:|\njobs:)/)?.[1] ?? ''
const jobBlock = (text, name) => text.match(new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [a-zA-Z_-]+:|$)`))?.[1] ?? ''

test('scene-graph receives the test workflows', () => {
  for (const name of ['js', 'python', 'shaders']) {
    assert.match(pushBlock(workflow(name)), /branches:\s*\[[^\]]*\bscene-graph\b[^\]]*\]/, `${name} must test scene-graph pushes`)
  }
  assert.match(jobBlock(workflow('shaders'), 'gpu'), /github\.ref == 'refs\/heads\/scene-graph'/)
})

test('the GPU job checks the pixel pins on every push it runs for', () => {
  const step = jobBlock(workflow('shaders'), 'gpu').match(/\n {4}- name: Verify pixel pins on both GPU backends\n([\s\S]*?)(?=\n {4}- name:|$)/)?.[1] ?? ''
  assert.match(step, /run: npm run test:shaders:pins/)
  assert.doesNotMatch(step, /\bif:/, 'the pins step must not be limited to one branch')
})

test('the GPU job runs the scene suite on every push it runs for', () => {
  const step = jobBlock(workflow('shaders'), 'gpu').match(/\n {4}- name: Verify scenes on both GPU backends\n([\s\S]*?)(?=\n {4}- name:|$)/)?.[1] ?? ''
  assert.match(step, /run: npm run test:shaders:visual/)
  assert.doesNotMatch(step, /\bif:/, 'the scene step must not be limited to one branch')
})

test('scene-graph pushes cannot run publication jobs', () => {
  for (const [name, jobs] of [['js', ['build-bundles', 'build-standalone-linux', 'build-standalone-macos', 'build-standalone-windows']], ['shaders', ['bundle', 'deploy-site', 'deploy-shaders']]]) {
    for (const job of jobs) assert.match(jobBlock(workflow(name), job), /github\.ref == 'refs\/heads\/main'/, `${name}/${job} must remain restricted to main`)
  }
  for (const name of ['docker', 'downstream', 'export-kits', 'site']) {
    const push = pushBlock(workflow(name))
    assert.match(push, /branches:\s*\[\s*main\s*\]/, `${name} must remain restricted to main`)
  }
  // The docs site publishes each production branch: main at the site root and 2.x under /2.x/.
  // No other branch, scene-graph included, may reach it.
  const docsSitePush = pushBlock(workflow('docs-site'))
  const docsSiteBranches = (docsSitePush.match(/branches:\s*\[([^\]]*)\]/)?.[1] ?? '').split(',').map(name => name.trim()).sort()
  assert.deepEqual(docsSiteBranches, ['2.x', 'main'], 'docs-site must publish only the production branches, main and 2.x')
  assert.match(jobBlock(workflow('docs-site'), 'dispatch-release'), /if: github\.ref == 'refs\/heads\/main' \|\| github\.ref == 'refs\/heads\/2\.x'/, 'docs-site dispatches only from a production branch')
  assert.match(jobBlock(workflow('release'), 'verify-source'), /git merge-base --is-ancestor .*origin\/main/)
  for (const job of ['build-js-bundles', 'build-standalone-linux', 'build-standalone-macos', 'build-standalone-windows', 'build-shader-bundle']) {
    assert.match(jobBlock(workflow('release'), job), /needs:.*verify-source/, `release/${job} must require source verification`)
  }
  assert.match(pushBlock(workflow('release')), /tags:/)
  assert.doesNotMatch(pushBlock(workflow('release')), /branches:/)
  assert.match(jobBlock(workflow('dependabot-auto-merge'), 'auto-merge'), /workflow_run\.event == 'pull_request'/)
})

// The release gate: the verify-source step that requires a passed shaders.yml run on main for the release commit.
// Its own script runs here with stand-ins for git, gh and jq, and a sleep that moves the shell's clock by its argument
// at once. The shell's SECONDS is unset before the script runs, so the stand-in sleep is the only clock the gate
// reads and the number of questions it asks does not depend on how fast the host runs.
// The gh stand-in answers from a fixture of workflow runs, keeps the runs that the query's event names,
// and applies the step's own --jq filter. The jq stand-in evaluates the jq programs the gate and the gh stand-in
// use, so the suite needs no jq binary beyond the dependencies package.json declares. It runs under python3, which
// starts far faster than node: the gate asks its question 41 times, and a node start per question would make the
// suite's runtime depend on the host's process-start cost.
const GATE = 'Require a passed shaders.yml run on main for the release commit'
const gateStep = () => jobBlock(workflow('release'), 'verify-source')
  .match(new RegExp(`\\n {4}- name: ${GATE.replaceAll('.', '\\.')}\\n([\\s\\S]*?)(?=\\n {4}- |\\n {4}#|$)`))?.[1] ?? ''
const gateScript = () => {
  const lines = gateStep().split('\n'), start = lines.findIndex(line => /^ {6}run: \|$/.test(line))
  return start < 0 ? '' : lines.slice(start + 1).filter(line => line.startsWith('        ') || line === '').map(line => line.slice(8)).join('\n')
}
const runGate = (t, fixtures) => {
  const dir = mkdtempSync(join(tmpdir(), 'release-gate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const sha = 'b'.repeat(40)
  const tool = (name, body) => { writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`); chmodSync(join(dir, name), 0o755) }
  tool('git', '[ "$1" = rev-parse ] && [ "$2" = "$GITHUB_SHA^{commit}" ] && { echo "$GITHUB_SHA"; exit 0; }\nexit 2')
  // jq stand-in: evaluates exactly the jq programs the gate script and the gh stand-in
  // run, and refuses anything else. It runs under python3 so that the gate's 41 questions
  // stay cheap; the suite needs no jq binary.
  writeFileSync(join(dir, 'jq'), `#!/usr/bin/env python3
import json
import sys

args = sys.argv[1:]
named = {}
program = None
path = None
index = 0
while index < len(args):
    if args[index] == '--arg':
        named[args[index + 1]] = args[index + 2]
        index += 3
        continue
    if program is None:
        program = args[index]
    elif path is None:
        path = args[index]
    else:
        sys.stderr.write('jq stand-in: unexpected argument\\n')
        sys.exit(2)
    index += 1

with (open(path) if path else sys.stdin) as handle:
    data = json.load(handle)

shape = ' '.join(program.split())

FILTER = '.workflow_runs |= map(select($e == "" or .event == $e))'

# The gh stand-in asks for the fixture's event filter and the step's own program in one
# call: this stand-in applies the filter, then the program that follows it.
if shape.startswith(FILTER):
    event = named.get('e', '')
    data = dict(data, workflow_runs=[run for run in data.get('workflow_runs') or []
                                     if event == '' or run.get('event') == event])
    shape = shape[len(FILTER):].lstrip()
    if shape.startswith('|'):
        shape = shape[1:].strip()

if shape == '':
    pass
elif shape == '[.workflow_runs[] | select(.head_branch == "main") | {status, conclusion}]':
    data = [{'status': run.get('status'), 'conclusion': run.get('conclusion')}
            for run in data.get('workflow_runs') or [] if run.get('head_branch') == 'main']
elif shape == '[.[] | select(.conclusion == "success")] | length':
    data = len([run for run in data if run.get('conclusion') == 'success'])
elif shape == '[.[] | select(.status != "completed")] | length':
    data = len([run for run in data if run.get('status') != 'completed'])
else:
    sys.stderr.write('jq stand-in: unsupported program ' + program + '\\n')
    sys.exit(3)

print(json.dumps(data, indent=2))
`)
  chmodSync(join(dir, 'jq'), 0o755)
  // gh stand-in: shell builtins only, so each question the gate asks costs one jq start.
  writeFileSync(join(dir, 'gh'), `#!/bin/bash
[ "$1" = api ] && [ "$3" = --jq ] || exit 2
echo "$2" >> "$CALLS"
mapfile -t seen < "$CALLS"
n=\${#seen[@]}
fixture="$FIXTURES/$n.json"
[ -f "$fixture" ] || fixture="$FIXTURES/last.json"
event=\${2##*event=}
event=\${event%%&*}
[ "$event" = "$2" ] && event=""
jq --arg e "$event" '.workflow_runs |= map(select($e == "" or .event == $e)) | '"$4" "$fixture"
`)
  chmodSync(join(dir, 'gh'), 0o755)
  fixtures.forEach((runs, i) => writeFileSync(join(dir, i === fixtures.length - 1 ? 'last.json' : `${i + 1}.json`), JSON.stringify({ workflow_runs: runs })))
  const calls = join(dir, 'calls')
  writeFileSync(calls, '')
  const result = spawnSync('bash', ['-c', `unset SECONDS; SECONDS=0\nsleep() { SECONDS=$((SECONDS + $1)); }\n${gateScript()}`], { encoding: 'utf8', timeout: 20000,
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FIXTURES: dir, CALLS: calls, GITHUB_REPOSITORY: 'owner/repository', GITHUB_SHA: sha } })
  const why = `${result.stdout}${result.stderr}${result.error ? ` ${result.error.message}` : ''}${result.signal ? ` signal ${result.signal}` : ''}`
  return { ...result, why, sha, calls: readFileSync(calls, 'utf8').split('\n').filter(Boolean) }
}

test('a release needs a passed shaders.yml push run on main for its commit, before any build job', t => {
  const text = workflow('release')
  const step = gateStep()
  assert.ok(gateScript(), 'verify-source must require a passed shaders.yml run on main')
  assert.doesNotMatch(step, /^ {6}(if|continue-on-error):/m, 'the gate runs, and fails the job, on every release')
  assert.doesNotMatch(jobBlock(text, 'verify-source'), /^ {4}(if|continue-on-error):/m, 'verify-source runs, and fails the release, every time')
  assert.match(jobBlock(text, 'verify-source'), /\n {4}permissions:\n {6}contents: read\n {6}actions: read\n/, 'the gate can read workflow runs')
  for (const job of ['build-js-bundles', 'build-standalone-linux', 'build-standalone-macos', 'build-standalone-windows', 'build-shader-bundle']) {
    assert.match(jobBlock(text, job), /needs:.*verify-source/, `release/${job} must wait for the gate`)
  }
  const run = (head_branch, event, status, conclusion) => ({ head_branch, event, status, conclusion })
  const passed = runGate(t, [[run('main', 'push', 'completed', 'success')]])
  assert.equal(passed.status, 0, passed.why)
  assert.deepEqual(passed.calls, [`repos/owner/repository/actions/workflows/shaders.yml/runs?head_sha=${passed.sha}&event=push&per_page=50`])
  for (const [name, runs] of [['no run', []], ['a failed run', [run('main', 'push', 'completed', 'failure')]],
    ['a passed run on another branch', [run('2.x', 'push', 'completed', 'success')]],
    ['a passed dispatch run, since on main only a push run dispatches the release', [run('main', 'workflow_dispatch', 'completed', 'success')]]]) {
    const refused = runGate(t, [runs])
    assert.equal(refused.status, 1, `${name} is refused: ${refused.why}`)
    assert.match(refused.stdout, /No passed shaders\.yml run on main/, name)
  }
  const waited = runGate(t, [[run('main', 'push', 'in_progress', null)], [run('main', 'push', 'completed', 'success')]])
  assert.equal(waited.status, 0, `a run still finishing is waited for: ${waited.why}`)
  assert.equal(waited.calls.length, 2)
  const late = runGate(t, [[run('main', 'push', 'in_progress', null)]])
  assert.equal(late.status, 1, `a run that does not finish within the wait is refused: ${late.why}`)
  assert.match(late.stdout, /did not finish within the wait/)
  assert.equal(late.calls.length, 41, 'the gate asks every 15 seconds and gives up after 600')
})

// The downstream notice goes out only for a 1.x tree: a 2.x tree pushed to main by mistake queues no port work.
const notifySteps = () => [...jobBlock(workflow('downstream'), 'notify').matchAll(/\n {6}- name: ([^\n]+)\n([\s\S]*?)(?=\n {6}- name:|\n {6}#|$)/g)]
  .map(([, name, body]) => ({ name, body }))
const guardStep = () => notifySteps().find(step => step.name === 'Require a 1.x tree')
const guardScript = () => {
  const lines = guardStep().body.split('\n'), start = lines.findIndex(line => /^ {8}run: \|$/.test(line))
  return lines.slice(start + 1).filter(line => line.startsWith('          ') || line === '').map(line => line.slice(10)).join('\n')
}

// The guard reads the version with python3 and tomllib, which Python 3.11 added. CI's python3 has it; a developer's
// python3 can be older (macOS ships 3.9). The guard runs here with the first interpreter on PATH that has tomllib,
// under the name python3, so the script under test is the workflow's own.
const PYTHONS = ['python3', ...Array.from({ length: 10 }, (_, i) => `python3.${20 - i}`)]
const pythonWithTomllib = (env = process.env) => {
  for (const name of PYTHONS) {
    const found = spawnSync('bash', ['-c', `command -v ${name}`], { encoding: 'utf8', env, timeout: 10000 }).stdout?.trim() ?? ''
    if (found.startsWith('/') && spawnSync(found, ['-c', 'import tomllib'], { env, timeout: 10000 }).status === 0) return found
  }
  return null
}

test('the guard\'s interpreter is the first on PATH that imports tomllib', t => {
  const dir = mkdtempSync(join(tmpdir(), 'downstream-python-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // Each name the search tries is a stand-in here, so the host's own interpreters are never reached. A stand-in answers
  // only the probe, `-c import tomllib`, with its status, and any other call with 3.
  const shim = (name, status) => {
    writeFileSync(join(dir, name), `#!/bin/sh\n[ "$1" = "-c" ] && [ "$2" = "import tomllib" ] && exit ${status}\nexit 3\n`)
    chmodSync(join(dir, name), 0o755)
  }
  const env = { PATH: `${dir}:/bin` }
  for (const name of PYTHONS) shim(name, 1)
  assert.equal(pythonWithTomllib(env), null, 'none has tomllib')
  shim('python3.12', 127)
  shim('python3.11', 0)
  assert.equal(pythonWithTomllib(env), join(dir, 'python3.11'), 'a broken interpreter is passed over')
  shim('python3.12', 0)
  assert.equal(pythonWithTomllib(env), join(dir, 'python3.12'), 'the newest that has it, after python3')
  shim('python3', 0)
  assert.equal(pythonWithTomllib(env), join(dir, 'python3'), 'python3 first, when it has it')
})

test('the downstream guard reads the pushed version and refuses any major other than 1', t => {
  const dir = mkdtempSync(join(tmpdir(), 'downstream-guard-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const python = pythonWithTomllib()
  assert.ok(python, `the guard needs Python 3.11 or later, which has tomllib; none of ${PYTHONS.join(', ')} on PATH has it`)
  writeFileSync(join(dir, 'python3'), `#!/bin/sh\nexec '${python.replaceAll("'", "'\\''")}' "$@"\n`)
  chmodSync(join(dir, 'python3'), 0o755)
  // A stand-in for curl: it serves the fixture only for pyproject.toml at the pushed commit, and fails as an unreachable file does.
  const sha = 'a'.repeat(40)
  writeFileSync(join(dir, 'curl'), `#!/bin/sh\nfor last; do :; done\n[ "$last" = "https://raw.githubusercontent.com/owner/repository/${sha}/pyproject.toml" ] || exit 22\n[ -f "$FIXTURE" ] || exit 22\ncat "$FIXTURE"\n`)
  chmodSync(join(dir, 'curl'), 0o755)
  const run = metadata => {
    const fixture = join(dir, 'pyproject.toml')
    rmSync(fixture, { force: true })
    if (metadata !== null) writeFileSync(fixture, metadata)
    return spawnSync('bash', ['-c', guardScript()], { encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FIXTURE: fixture, GITHUB_REPOSITORY: 'owner/repository', GITHUB_SHA: sha } })
  }
  const project = version => `[project]\nname = "noisemaker"\nversion = "${version}"\n\n[tool.mypy]\npython_version = "3.11"\n`
  for (const version of ['1.0', '1.5']) assert.equal(run(project(version)).status, 0, `${version} notifies`)
  const refused = run(project('2.0'))
  assert.notEqual(refused.status, 0)
  assert.match(refused.stdout, /declares version 2\.0, of major 2/)
  for (const [name, metadata] of [['a missing version', '[project]\nname = "noisemaker"\n'], ['an unreadable version', project('two')],
    ['a file that is not TOML', 'version = "1.0\n'], ['an unreadable file', null]]) {
    const result = run(metadata)
    assert.notEqual(result.status, 0, `${name} is refused`)
    assert.match(result.stdout, /no downstream notice is sent/, name)
  }
})

test('the downstream guard runs before the token and the notice, every time', () => {
  const names = notifySteps().map(step => step.name)
  const guard = names.indexOf('Require a 1.x tree')
  assert.ok(guard >= 0, 'the guard step exists')
  assert.ok(guard < names.indexOf('Mint GitHub App token'), 'the guard is before the token step')
  assert.ok(guard < names.indexOf('Notify'), 'the guard is before the notice')
  assert.doesNotMatch(guardStep().body, /^ {8}(if|continue-on-error):/m, 'the guard has no condition and cannot be skipped')
})
