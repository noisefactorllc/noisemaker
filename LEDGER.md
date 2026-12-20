# Out-of-Band Ledger

Some layers of the platform are allowed to lag behind feature work: the
primary development pass ships the feature, and a separate catch-up pass
tops these layers off later. This file is the checkpoint record for those
passes.

Each section records:

- **Checkpoint** — the commit (SHA, date) through which the category is
  known to be caught up. "Caught up through X" describes what was audited,
  not where the fix landed. Cross-repo categories list one checkpoint per
  repo.
- **Scope** — what the pass owns.
- **Gap detection** — how to compute outstanding work since the checkpoint.
- **Log** — one line per completed pass, newest first.

Running a catch-up pass: compute the gap over `<checkpoint>..HEAD`, do the
work, verify it, then update the checkpoint and append a log line.

## I18n strings

- **Checkpoint:** noisemaker `ed47815` (2026-10-01)
- **Scope:** Noisemaker effect catalogs
  `shaders/effects/strings.{de,es,fr,it,ja,pt}.json`. The English catalog
  `strings.en.json` is generated from effect definitions (`npm run strings`)
  and drift-tested by `npm run test:shaders:i18n`.
  Missing locale keys fall back to English at runtime, so gaps are invisible
  without the checks below.
- **Gap detection:** every key present in `strings.en.json` and absent from a
  locale file needs a translation. From `shaders/effects/`:

  ```
  node -e 'const fs=require("fs");const en=Object.keys(JSON.parse(fs.readFileSync("strings.en.json","utf8")));for(const l of["de","es","fr","it","ja","pt"]){const t=new Set(Object.keys(JSON.parse(fs.readFileSync("strings."+l+".json","utf8"))));const m=en.filter(k=>!t.has(k));if(m.length)console.log(l+":",m.join(", "))}'
  ```

  Keys stay in the same (sorted) order as the English catalog. Match each
  locale's existing conventions — parameter labels lowercase, effect names
  capitalized, description tone per locale — and reuse the file's existing
  translation for a term before inventing a new one. Run
  `npm run test:shaders:i18n` to enforce exact key order and non-empty values
  across all six translated catalogs, in addition to generated-English drift
  and runtime fallback behavior.
- **Log:**
  - 2026-10-01 — caught up through noisemaker `ed47815`: audited range
    `f24b525..ed47815` (zero diffs in `shaders/effects/`; all 3,677 keys remain
    in exact parity across all seven catalogs). Verified via gap detection
    (0 missing keys across all 6 locales), `npm run test:shaders:i18n` (5/5),
    and the Noisemaker JS test suite (all files pass, 0 failures). No catalog
    edits were required.
  - 2026-09-30 — caught up through noisemaker `f24b525`: audited range
    `6827390..f24b525` (zero diffs in `shaders/effects/`; all 3,677 keys remain
    in exact parity across all seven catalogs). Verified via gap detection
    (0 missing keys across all 6 locales), `npm run test:shaders:i18n` (5/5),
    and the Noisemaker JS test suite (200/200 passed across 9 files). No catalog
    edits were required.
  - 2026-09-29 — caught up through noisemaker `6827390`: audited range
    `5b81e04f..6827390` (zero diffs in `shaders/effects/`; all 3,677 keys remain
    in exact parity across all seven catalogs). Verified via gap detection
    (0 missing keys across all 6 locales) and `npm run test:shaders:i18n` (5/5).
    No catalog edits were required.
  - 2026-09-23 — caught up through noisemaker `5b81e04f`: audited range
    `dd38fdd2..5b81e04f`. Zero effect definitions or parameters were added or
    removed, leaving all 3,677 keys in exact parity across all seven catalogs
    (`en` and `de`, `es`, `fr`, `it`, `ja`, `pt`). Verified via gap detection
    (0 missing keys across all 6 locales), `npm run test:shaders:i18n` (5/5),
    and the Noisemaker JS test suite (63/63 passed). No catalog edits were required.
  - 2026-09-22 — caught up through noisemaker `dd38fdd2`: audited range
    `7ea31be3..dd38fdd2`, including `2f855c9c..36a519a2` through HEAD.
    Commit `36a519a2` added
    `render/renderLandscape3d.filtering`, `render/renderLandscape3d.filtering.isosurface`,
    and `render/renderLandscape3d.filtering.voxel` across all seven effect
    catalogs (`en` and `de`, `es`, `fr`, `it`, `ja`, `pt`), bringing the
    active catalog to 3,677 keys in exact parity. Verified via gap detection
    (0 missing keys across all 6 locales), `npm run test:shaders:i18n` (5/5),
    and the Noisemaker JS test suite (65/65 passed). No catalog edits were required.
  - 2026-09-21 — caught up through noisemaker `7ea31be3`: audited range
    `1086890d..7ea31be3`, including `c68fb3c8..2f855c9c`.
    Commit `2f855c9c` retired `filter/bc`, `filter/colorspace`, and `filter/hs`,
    removing their 15 effect string definitions across all seven catalogs
    (`en` and `de`, `es`, `fr`, `it`, `ja`, `pt`), bringing the active catalog
    to 3,674 keys in exact parity. Verified via gap detection,
    `npm run test:shaders:i18n` (5/5), and the Noisemaker JS test suite
    (57/57 passed). No catalog edits were required.
  - 2026-09-20 — caught up through noisemaker `1086890d`: audited range
    `da1b6985..1086890d`. All 3,689 effect strings remain in exact key parity
    with zero missing keys across all six translated catalogs. Verified via
    gap detection, `npm run test:shaders:i18n` (5/5), and the Noisemaker JS
    test suite (58/58 passed). No catalog edits were required.
  - 2026-09-17 — caught up through noisemaker `da1b6985`: audited range
    `c68fb3c8..da1b6985`. All 3,689 effect strings remain in exact key parity
    with zero missing keys across all six translated catalogs. Verified via
    gap detection, `npm run test:shaders:i18n` (5/5), and the Noisemaker JS
    test suite (58/58 passed). No catalog edits were required.
  - 2026-09-16 — caught up through noisemaker `c68fb3c8`: audited from the
    stale checkpoint forward, including `ff1bfbc1..c68fb3c8`, per this file's
    "audit the target's actual state" rule. Gap detection found zero missing
    keys in any locale. Spot-checked that the new effects
    (`synth3d/heightmap3d`, `render/renderLandscape3d`, `points/heightGrid`)
    already carry real, non-empty translations across all six locales
    (e.g. `synth3d/heightmap3d` → "Höhenkarte 3D" / "Mapa de alturas 3D" /
    "Carte de hauteur 3D" / "Mappa di altezza 3D" / "3D高さマップ" /
    "Mapa de altura 3D"), not just present-but-empty stand-ins.
    `npm run test:shaders:i18n` passed 5/5. The catalog work recorded on
    2026-09-12 (3,689 English keys, all six locales complete) was already
    correct and complete; only this checkpoint had never been advanced to
    reflect it. No translation work was needed.
  - 2026-09-12 — audited Noisemaker `7d6cc7127457..ff1bfbc1740c`.
    Removed four obsolete landscape-control keys from all seven effect
    catalogs. All six translations contain all 3,689 English keys.
    Browser validation exposed a Noisemaker state-expression serialization
    defect. The compiler and unparser fix passed the language, runtime,
    i18n, prescribed JavaScript, and parity-evidence checks. Browser replay
    of seed `110457923` passed all 500 mutations against the fixed source,
    with no skipped mutations. Publication was still pending at that point,
    and the I18n checkpoint remained unchanged. The compiler fix was then
    pushed as `c68fb3c8`.
    Shader CI exposed the same Linux landscape pixel failure as `ff1bfbc1`.
    A same-size WebGPU presentation copy was interpolating adjacent texels.
    A focused GPU regression failed before selecting the nearest sampler
    for same-size copies, then passed on Mac and Linux. Scaled copies still
    use linear filtering. The Linux landscape camera test now passes exact
    cross-backend parity. Setting the existing test resolution before the
    first run also resolved the controls audit timeout; all 100 Linux audit
    cases passed. Mac camera parity, runtime, JavaScript, and all registered
    parity evidence checks passed. The follow-up fix is pushed as `9a31314c`.
    Its CI camera checks passed, but the controls audit timed out on WebGPU.
    A second CI run with diagnostics (`b02b42ec`) instead timed out during
    initial editor loading. The audit now starts with a simple program,
    selects the required 256x256 resolution, and uses a separate 60-second
    compilation wait. Its five-second UI action limit and exact pixel checks
    remain unchanged. This test fix is pushed as `5fea6395`; all 100 local
    Linux audit cases passed. Its CI run was canceled after repeated
    control timeouts; it did not pass. Further harness inspection found
    that loading the reference page started an unrelated asynchronous
    homepage renderer. The reference now uses an empty same-origin fixture.
    The editor selects its test resolution before its first frame and stops
    before each program change. A full audit of these changes is in progress.
    That audit passed 69 cases, then rapid WebGPU mode changes settled on
    the older selection. A completed compile callback was restoring its old
    DSL state while a later compile was queued. The UI now lets only the latest
    request restore controls and report completion. A deterministic regression
    failed before the fix and passed afterward. All 100 browser audit cases
    then passed with unchanged source hashes. Language, runtime, i18n, and lint
    checks passed. The fix is pushed as `bb158566`. Its CI passed the
    earlier gates, then timed out waiting for screenshot stability within five
    seconds. The capture now brings the editor forward and has a separate
    30-second deadline; its pixel checks and control-action limits are unchanged.
    All four focused presentation cases passed. This harness fix is pushed as
    `6f60c815`. Its CI reached the same screenshot stability timeout at 30
    seconds. The audit now captures the visible canvas rectangle and explicitly
    verifies unchanged geometry across capture. All four presentation cases
    passed. This change is pushed as `f37bd787`; exact-commit CI and shader
    release verification remain pending.
  - 2026-09-18 — verified the Noisemaker fixes recorded above. All seven
    fixes (`c68fb3c8` through `f37bd787`) are merged to main; CI has passed
    on every push since, most recently `688c5146`.
  - 2026-09-07 — caught up through noisemaker `d30d1045`: all six effect
    catalogs retain all 3,639 English keys. Generated-English drift,
    key order, fallback, and locale checks passed. No catalog edits were required.
  - 2026-09-07 — caught up through noisemaker `d30d1045`: all six effect
    catalogs contain all 3,639 English keys. Generated-English drift,
    exact key order, non-empty values, fallback, and async locale checks
    passed. No catalog edits were required.
  - 2026-09-03 — caught up through noisemaker `691eea16`: verified that
    the updated Cell description is present in all six translated effect
    catalogs. Revalidated exact key order, non-empty values,
    generated-English drift, runtime fallback, and async locale selection;
    no catalog edits were required in this pass.
  - 2026-08-31 — caught up through noisemaker `c38316a1`: the generated
    English catalog and all six translated effect catalogs remained complete.
    Revalidated exact key parity, non-empty values, and async locale selection.
    No catalog edits were required in this pass.
  - 2026-08-29 — caught up through noisemaker `19c15cc0`: the generated
    English catalog and all six translated effect catalogs were already
    complete. Added durable key-order and non-empty-value checks.
  - 2026-08-19 — caught up through `1ee891a2`: audited the i18n
    catch-up range; the English catalog was unchanged and all six locale
    catalogs remain complete, so no additional translations were needed in
    this pass.
  - 2026-08-14 — caught up through `712ac2cf`: audited the i18n
    catch-up range; the English catalog was unchanged and all six locale
    catalogs are now complete, so no additional translations were needed in
    this pass.
  - 2026-08-14 — catch-up, 1,566 strings: 261 missing keys across all six
    locales, covering the new and expanded `filter/chrome` through
    `filter/wind` effect blocks.
  - 2026-07-10 — initial top-off, 37 strings: `filter/parallax` block
    (5 keys, de/fr/it/ja/pt), `filter/dither.type.errorDiffusion` and
    `filter/lighting.heightMap` (all six locales).

## Large-format tiling

- **Checkpoint:** noisemaker `f4a1382a`, 2026-11-27
- **Scope:** every effect must be classified for Noisedeck's large-format
  (tiled print) export. Tile-aware effects consume the global `tileOffset`
  and `fullResolution` uniforms in both GLSL and WGSL when their coordinates
  depend on the full canvas (packed WGSL layouts may need explicit
  `uniformLayout` slots); purely local kernels are also safe when their
  maximum source footprint fits inside the 1024 px overlap. Effects that
  cannot render tiled are classified as stateful (state textures cannot
  re-render at print resolution) or upscale-only (would seam at the
  1024 px tile overlap). An effect in none of the three states
  silently produces seamed prints.
- **Gap detection:** list effects added since the checkpoint
  (`git log --diff-filter=A --name-only <checkpoint>..HEAD --
  'shaders/effects/*/*/definition.js'`)
  and classify each as tile-aware, stateful, or upscale-only. Verify tile-aware
  claims with seam tests.
- **Log:**
  - 2026-11-27 — caught up through noisemaker `f4a1382a`; gap detection over
    `e1fbfd0d..f4a1382a` found
    no added effects, and every changed effect keeps its classification
    (`points/*` behaviors, `filter3d/flow3d`, `render/pointsBillboardRender`,
    `synth/roll`, and `synth3d/cellularAutomata3d` stay stateful;
    `classicNoisedeck/glitch`, `classicNoisedeck/kaleido`,
    `filter/flipMirror`, `filter/rotate`, and `synth3d/fractal3d` stay
    upscale-only (and `classicNoisedeck/effects` is excluded as
    upscale-only by seam tests); the in-scope effects
    including `filter3d/palette3d`, `render/renderCubemap3d`,
    `render/renderCubemapSurface`, `render/render3d`, `render/renderLit3d`,
    `filter/text`, `filter/glyphMap`, `synth/media`, `filter/stipple`, and
    `render/meshLoader` stay tile-aware). Tile-relevant shader edits across
    the span are `synth3d/fractal3d` (`10001d79`),
    `classicNoisedeck/effects` (`d0727f90`), `filter/glyphMap` (`6cb1a3c3`),
    and `synth/media` (`fde974e5`, `668b82ea`, `b6598330`) before
    `317c43cc`, plus `filter/stipple` (whose integer refactor keeps global
    `tileOffset` addressing), a `filter/scatter` comment, and
    `render/meshLoader`'s added `fullResolution` fallback in
    `317c43cc..f4a1382a` (`filter/lensWarp`'s change is PRNG-only). On
    GLSL, the seam harness passed every changed in-scope effect in
    `317c43cc..f4a1382a`, with `render/renderCubemap3d` and
    `render/renderCubemapSurface` sharded by invocation boundary only using
    the harness's own driver, geometry, and thresholds (stage1 maximum seam
    ratio 0, stage2 boundary scores 0.645 to 1.101 against a 3.0
    threshold). Against noisemaker `c732659b` using seam
    tests on Apple M4 (Metal): on WebGPU/WGSL, `filter/stipple` passed
    non-trivially (stage1 maximum seam ratio 0.020 against a 2.0 threshold,
    stage2 boundary scores 1.015 to 1.206 against a 3.0 threshold) and
    `render/meshLoader` passed trivially (stage1 maximum seam ratio 0
    because its default program loads no external mesh; `preview.wgsl`
    consumes `tileOffset` and the `fullResolution` fallback); every
    in-scope effect with shader edits in `e1fbfd0d..317c43cc`
    (`classicNoisedeck/noise`, `filter/crt`, `filter/glyphMap`,
    `render/render3d`, `render/renderLit3d`, `synth/media`) passed on both
    WebGL2/GLSL and WebGPU/WGSL with stage1 maximum seam ratio 0,
    non-trivial stage2 boundary scores of 0.198 to 1.407
    (`classicNoisedeck/noise`), 0.384 to 0.986 (`filter/crt`), 0.679 to
    1.141 (`render/render3d`), and 0.516 to 1.038 (`render/renderLit3d`)
    against a 3.0 threshold, `filter/glyphMap` passing stage2 with confirm
    score 0 under its recorded allowance in the seam harness, and
    `synth/media` passing trivially (stage1 maximum seam ratio 0 because
    its default program loads no external media; `mediaInput.glsl` and
    `mediaInput.wgsl` consume `tileOffset` and `fullResolution`).
  - 2026-10-08 — caught up through noisemaker `e1fbfd0d`: gap detection from
    `058d15dc` found zero added effects.
    The range (the WebGPU-matches-WebGL2 campaign through 1.0.271) changed
    34 definitions and the shaders of 98 effects; 58 of the 111 are in the
    harness scope and 53 are in a deny-list. Seam tests,
    run against bundles built at `e1fbfd0d`, gave 56/58 seam-pass on GLSL
    and the same on WGSL. `render/meshRender` passes only trivially (its
    default program has no mesh). `filter/spookyTicker` was in neither
    deny-list and is not tile-aware: its ticker rows are measured from the
    input texture's edge in tile-local coordinates, so the harness reports
    it cannot-test and every tile would draw its own band. It is classified
    as upscale-only (113/113 classifier and seam tests, 1385 Node tests).
  - 2026-10-03 — caught up through noisemaker `058d15dc`: gap detection from
    `1d581ffa` found zero added effects.
    Changed definitions were `filter/degauss`, `render/pointsEmit`, and
    `synth3d/cellularAutomata3d`. Degauss now binds `tileOffset` and
    `fullResolution` in its packed WGSL layout; both shader backends use
    global coordinates and clamp the tiled displacement against a 256-pixel
    budget. Seam validation passed `filter/degauss` on both
    GLSL and WGSL against the published Noisemaker 1.0.221 bundle. The two
    simulation definitions changed only `resetOnChange` UI metadata; both
    remain stateful. The subsequent `filter/octaveWarp` hash rewrite
    did not change its spatial sampling, and it remains
    upscale-only. No classification change was needed.
    Verified 84/84 Noisedeck classifier and seam enumerator tests and the
    Noisemaker JS suite. The checkout's older ignored `dist/` gave a false
    WGSL seam result because it lacked degauss's new uniform layout; live
    1.0.221 bundles passed, and `dist/` was restored after the check.
  - 2026-09-22 — caught up through noisemaker `1d581ffa`: gap detection (`git log
    --diff-filter=A`) identified zero
    new effects in range `eef25e91..1d581ffa`. Audited the one effect with changed
    definition in the range: `render/renderLandscape3d` (`36a519a2`), which
    added a pruned isosurface filtering mode. Both perspective and isometric
    isosurface raymarch paths derive global UV coordinates from `tileOffset`
    and `fullResolution` across GLSL and WGSL, preserving its tile-aware
    classification. No classification changes were required. Verified Noisemaker
    landscape tests
    (`npm run test:shaders:landscape`, 13/13 passing with dual WebGL2/WebGPU
    parity attestations for `synth3d/heightmap3d` and `render/renderLandscape3d`),
    Noisemaker JS test suite (65/65 passed), and Noisedeck classifier and seam
    harness tests (83/83 passed).
  - 2026-09-21 — caught up through noisemaker `eef25e91`: gap detection (`git log
    --diff-filter=A`) identified zero
    new effects in range `ead42a5d..eef25e91`. Audited the effects changed in the
    range: commit
    `2f855c9c` retired `filter/bc`, `filter/colorspace`, and `filter/hs`, none
    of which were classified as stateful or upscale-only. Verified 83/83
    classifier and seam tests. No classification changes were required.
  - 2026-09-18 — caught up through noisemaker `ead42a5d`: gap detection (`git log
    --diff-filter=A`) identified zero
    new effects in range `ff1bfbc1..ead42a5d`. Audited the two effects with
    changed definitions in the range: `synth3d/heightmap3d` and
    `render/renderLandscape3d` (`f2506d21`). Their definitions changed
    only `defaultProgram` to use discrete `write`/`read` pipelines instead
    of inline surface parameter calls; neither shader implementation (.glsl /
    .wgsl) or spatial coordinate handling was modified. Both effects remain
    tile-safe under their established classifications (`heightmap3d` volume
    bake pass upstream of canvas tiles; `renderLandscape3d` global-UV
    projection from `tileOffset`/`fullResolution`). No classification changes
    were required. Verified 83/83 classifier and seam tests.
  - 2026-09-15 — caught up through noisemaker `ff1bfbc1`: classified the
    perspective/depth-sort/defocus round's 3 new and 7 changed effects.
    `points/heightGrid` (new: writes agent state via MRT like the other
    `points/*` behaviors already listed) was classified as stateful. The other 9
    needed no routing change: `synth3d/
    heightmap3d` (new) is a volume-atlas bake pass upstream of the canvas
    tile boundary, the same structural class already documented for
    `palette3d`; `render/renderLandscape3d` (new, plus this round's own
    definition change for its perspective camera) correctly derives one
    tile-aware `uv` from `fullResolution`/`tileOffset` shared by both its
    isometric and new perspective branches, verified in both GLSL and
    WGSL; `render/pointsRender` and `render/pointsBillboardRender` were
    already deny-listed and this round's new perspective/depth-sort/
    defocus passes don't change that; `synth/remap`'s full zone-compositor
    rewrite preserved the tile-local-source-sampling / global-polygon-
    coordinate invariant fixed in the 2026-09-07 pass below; `filter/
    chrome`, `filter/grade`, and `mixer/alphaMask`'s premultiplied-alpha/
    gradient fixes didn't touch spatial handling and remain tile-safe.
    Verified 23/23 classifier and seam-enumerator tests.
    Ran live GLSL seam tests (headless Chromium) for
    `mixer/alphaMask` (pass) and `synth/remap` (trivial/uniform default
    DSL); could not run it for the two new 3D-landscape effects — this
    test environment could not load their newly published effect bundles.
    Their classification rests on direct source verification under this
    section's structural-safety criteria, not rendered seam-test pixels.
    A rendered check remained outstanding.
  - 2026-09-07 — caught up through noisemaker `827b2e91`: no new effects;
    rechecked the changed Remap definition and Text shader. Remap's active
    zones exposed a GLSL seam: source surfaces are tile-local, but sampling
    used global UV. Corrected the source lookup to use the packed resolution
    slot; polygon coordinates remain global and WGSL already uses local
    source sampling. Remap now has a zero-pixel source displacement and needs
    no deny-list entry. Both backends match full-frame captures exactly at
    2048x2048 and 2048x3000 using seam tests; four untiled
    before/after captures remain byte-identical. Added a nontrivial active-zone
    regression, renewed source-bound strict Remap parity evidence, and passed
    33 tile checks, 126 harness/classifier tests, Shade compilation/structure,
    and the full non-parity JS suite. Text's external-overlay tile regression
    also passes. No Noisedeck routing changes were required.

  - 2026-09-04 — caught up through noisemaker `ee523ab9`: audited 25 added
    artistic filters and seven changed effect
    definitions. Classified 23 additions as tile-safe, routed `spinBlur` and
    `pondRipples` to the upscale-only path, and kept `extrude` tiled with a
    pinned 768 px maximum source-dependency bound. Repaired `text` WGSL to
    sample its external overlay in global output space and added a behavioral
    WebGPU full-frame/offset-tile regression. Controlled captures eliminated
    a WebGPU test race, and diagnostic classification matched production.
    Revalidated 124 harness/classifier tests, 31 cross-backend tile checks,
    all 203 shader structures, and the full shader-language suite; no stateful
    routing changes were required.
  - 2026-07-10 — post-ship catch-up: parallax tile-clamped + synth WGSL
    ports (noisemaker `45a34489`); effects added since ship routed into
    deny-lists; seam validation improved.
  - 2026-05-16 — feature shipped (noisemaker `f1b0a919`).

## Documentation

- **Checkpoint:** noisemaker `badf1f9e` (2026-10-08)
- **Scope:** the Sphinx docs under `docs/` (published to docs.noisemaker.app
  by `.github/workflows/docs-site.yml`) and the per-effect
  `shaders/effects/*/*/help.md` files rendered by the live Effect Reference.
  `help.md` is normally written in-band with the effect; this pass catches
  stragglers and decides which shipped features merit a narrative guide.
- **Gap detection:**
  1. Effects missing `help.md`: compare `shaders/effects/*/*/definition.js`
     against the corresponding `help.md` paths.
  2. Features shipped since the checkpoint that merit a guide under
     `docs/shaders/features.rst` (pattern: `docs/shaders/cubemaps.rst`).
  3. Narrative statements invalidated by recent commits (grep the affected
     terms in `docs/`).
- **Log:**
  - 2026-10-08 — caught up through `badf1f9e`: audited
    `a1329096..badf1f9e` (212 commits, including the WebGPU-matches-WebGL2
    campaign through 1.0.271). All 210 definitions have `help.md`, and all
    1,258 documented parameters across 200 effects match their definitions
    (`node shaders/tests/test_effect_help_params.mjs`). No shipped feature
    needs a narrative guide: the engine changes are parity fixes, WebGPU
    device limits and canvas uploads, and host APIs. Two host-facing gaps
    were closed: `docs/shaders/integration.rst` now lists
    `renderer.pipeline.whenAsyncInitsSettled()` (`cabe6ee3`) for one-off
    captures of async CPU effects, and `docs/shaders/pipeline.rst` now says
    that WebGPU also records `ERR_MISSING_RENDER_TARGET` for MRT,
    storage-surface and copy-output targets (`5578cf7c`). Canvas sizing from
    `width`/`height` (`b805b365`), `getMediaSteps()` (`632820a8`) and
    `oscKind.noise2d` (`4e046a2d`) were documented in-band; the 128³ volume
    ceiling now holds on WebGPU too (`6a772479`), so no statement changed.
    `sphinx-build -b dirhtml docs` passes; its 19 warnings are the existing
    unregistered `dsl` lexer.
  - 2026-10-04 — caught up through `a1329096`: audited
    `63cfbb7..a1329096`, including work queue item 804's observed
    `378c8bf8..058d15dc` delivery. Both range endpoints are ancestors of
    the audited mainline tip. The shipped changes are portable-effect
    registration, live parameter aliases and reseed hints, degauss tile
    coordinates, and octaveWarp hash conversion; the latter two are filter
    fixes, not new authoring features. The portable registration path and
    live-parameter behavior were documented in-band in
    `docs/shaders/integration.rst`, `effects.rst`, and `pipeline.rst`.
    Effect coverage is unchanged: all 210 definitions have `help.md`, and
    all 1,258 documented parameters across 200 effects match their
    definitions (`test_effect_help_params.mjs`). The degauss and octaveWarp
    help files remain consistent with their definitions; no new feature
    guide or Sphinx narrative correction is needed. A fresh Sphinx
    `dirhtml` build succeeded with 18 existing warnings; docs static-path
    tests passed 4/4, ESLint passed, and the non-parity JS suite passed.
  - 2026-10-01 — caught up through `63cfbb7`: audited the job's trigger
    range `dd4606e..63cfbb7` (work queue item 704, delivered as
    `a02f73e..63cfbb7`; the trigger's start `dd4606e` sits in the
    non-contiguous history but is an ancestor of published main). The
    range is already fully documented: the GAP-007 final leg
    (`e24c844`, `a0e9bbf`), the in-band pipeline.rst alignment
    (`e105344`), and the test-only GAP-010 commits (`16c1997`,
    `ed47815`) were audited by the prior pass whose own checkpoint
    advance is this range's end commit `63cfbb7`, and `a02f73e` touches
    only LEDGER i18n checkpoints. Gap detection re-run: all 210
    `shaders/effects/*/*/definition.js` have their `help.md` (zero
    missing). No new end-user feature in the range, so no
    `docs/shaders/features.rst` guide; no narrative statements
    invalidated by `a02f73e`/`63cfbb7` (LEDGER-only + the prior pass's
    own docs edits). Verified the Sphinx docs build locally
    (`sphinx-build -b dirhtml docs docs/_build/dirhtml`: build
    succeeded, 18 pre-existing warnings, 0 errors), docs static asset
    paths (`node --test test/docs-static-paths.test.js`, 4/4 pass),
    ESLint (`npm run lint`, clean), and the non-parity JS test suite
    (`node scripts/run-js-tests.js --skip-parity`, 0 failures). Measured
    results above are archived in the job's run evidence (Automated
    job `d441d8a4`, evidence `noisemaker-ledger-docs-704.txt`: clean
    full Sphinx build after removing `docs/_build/dirhtml` — the
    "1 warning" incremental re-run in that file predates the clean
    rebuild and does not reflect a from-scratch build).
  - 2026-10-01 — caught up through `ed47815`: audited range
    `01e9d62..dd4606e` (work queue item 698; the trigger's start `01e9d62` had
    been force-pushed out of upstream main, so the objects were fetched
    directly by SHA and the observed delivery ranges
    `c2a19c70..dd4606e`, `a0e9bbffc..e24c844f`, `e24c844f..e105344` were
    diffed locally; all of them plus the later test-only commits
    `16c1997`/`ed47815` are ancestors of published main at `a02f73e`, 44
    commits in the audited range). Gap detection: all effect definitions
    still have their `help.md` (zero missing across
    `shaders/effects/*/*/definition.js`), so no help.md writes were needed.
    No new end-user feature shipped in the range that merits a
    `docs/shaders/features.rst` guide: the range's substantive changes are
    GAP-007..GAP-032 fixes (diagnostics union legs, audio capture, harness
    and metric tooling) plus GAP-026, which makes the already-documented
    lifecycle-hook authoring feature actually run in the production
    renderer — its documentation home stays `docs/shaders/effects.rst`
    (Lifecycle Method Contract) and `docs/shaders/pipeline.rst`, not a new
    features page. Invalidated-statement audit edits: `docs/shaders/pipeline.rst`
    §14.2 no longer claims the pipeline has no effect-lifecycle mechanism —
    it now documents the managed-effect set `initLifecycleEffects()`
    rebuilds (onInit once per pipeline lifetime, per-frame onUpdate with
    fallback-bound returned uniforms, dispose-time onDestroy joining the
    dispose error path), matching GAP-026's `initLifecycleEffects()`/
    `_invokeUpdateHooks()`/`_withRuntimeUniforms()`/`dispose()` in
    `shaders/src/runtime/pipeline.js`; `docs/shaders/effects.rst`'s
    lifecycle contract now states the production invocation and the
    fallback uniform-binding semantics (a returned key binds only when the
    pass does not already resolve it, verified against
    `_withRuntimeUniforms()`), and the dimension grammar now lists the
    validator-accepted `'input'`/`'resolution'` keywords that resolve to
    screen size without a fallback diagnostic (a0e9bbff), in both the
    `dimensionSpec` JSON schema description and the `resolveDimension`
    pseudocode. GAP-007's runtime-leg statements were already aligned
    in-band by e105344 (pipeline.rst + llms-full.txt); the audio capture,
    replaceEffect, preflight, and harness-metric changes invalidated no
    narrative statements (the MCP tool descriptions in
    `docs/coding-agents.rst` are unchanged by the range, and replaceEffect/
    preflight remain engine-internal APIs with no Sphinx page to correct).
    Verified the Sphinx docs build locally (`sphinx-build -b dirhtml docs
    docs/_build/dirhtml`: build succeeded, 18 pre-existing warnings, 0
    errors), docs static asset paths (`node --test
    test/docs-static-paths.test.js`, 4/4 pass), ESLint (`npm run lint`,
    clean), and the non-parity JS test suite (`node scripts/run-js-tests.js
    --skip-parity`, 0 failures). The live `noisemaker-site` and
    `noisemaker-docs-site` deployments serve `ed47815` per
    `deployment-meta.json`, so the pipeline.rst/effects.rst corrections in
    this commit reach the published docs with the next docs-site build.
  - 2026-09-26 — caught up through `01e9d62`: audited range
    `6a0af04d..01e9d62` (work queue item 586). The range contains exactly one
    commit, `01e9d62`, which is the prior Documentation pass's own Sphinx
    edits (GAP-006 texture-pooling opt-in and GAP-007 structured
    `ShaderDiagnostic` union in `docs/shaders/pipeline.rst` and
    `docs/shaders/compiler.rst`) — no engine changes. Gap detection
    confirmed zero missing `help.md` files across all 210 effect
    definitions and all 1,258 documented parameters across 200 effects
    match definitions (`node shaders/tests/test_effect_help_params.mjs`).
    No new features shipped in the range, so no `docs/shaders/features.rst`
    guide required. Invalidated-statement audit: spot-checked the documented
    symbols (`ShaderDiagnostic`/`ERR_SHADER_MISSING` in
    `shaders/src/runtime/backends/diagnostics.js` and the backends,
    `buildTexturePoolingPlan`/`getResourcePlan`/`releaseRegroupedTextures`/
    `applyTextureAliases` in `shaders/src/runtime/pipeline.js`) and grepped
    the affected terms in `docs/` — every remaining "virtual ID"/"allocation
    map" statement is qualified by the `texturePooling: true` opt-in and
    matches the source; nothing invalidated. Verified the Sphinx docs build
    locally (`sphinx-build -b dirhtml docs docs/_build/dirhtml`: build
    succeeded, 18 pre-existing warnings, 0 errors), docs static asset paths
    (`node --test test/docs-static-paths.test.js`, 4/4 pass), ESLint
    (`npm run lint`), and the non-parity JS test suite
    (`node scripts/run-js-tests.js --skip-parity`, 201 tests, 0 failures).
    Published-source CI and deployment evidence observed via the GitHub API:
    `docs-site.yml` succeeded at `01e9d62` (Verify docs asset paths and
    Dispatch static-site-release jobs both success; run 36213112409),
    `downstream.yml` succeeded at `01e9d62` (run 36213112296), and the live
    docs.noisemaker.app deployment serves
    `git_hash: 01e9d620d7ccc700cc8926a91145702dc69a8eeb` per
    `deployment-meta.json` — the deployed Sphinx HTML includes this range's
    `pipeline.rst`/`compiler.rst` edits. The follow-up checkpoint-advance
    commit `3968f6c` touches only `LEDGER.md`, which is outside the
    `docs-site.yml` push-trigger paths (`docs/**` with `*.md` excluded), so
    no workflow run applies to it and the deployment at `01e9d62` already
    serves all this pass's `.rst` content.
  - 2026-09-26 — caught up through `6a0af04d`: audited range
    `6c3f9a26..6a0af04d` (work queue item 571, covering trigger
    `8eeb7b5a..6a0af04d` delivered as `6c3f9a26..428ea29..9574362..6a0af04d`,
    audited linearly in the local checkout). Gap detection confirmed zero
    missing `help.md` files across all effect definitions. Shipped features
    documented in the Sphinx docs: GAP-006 texture-pooling consumption (the
    `texturePooling: true` opt-in, `Pipeline.buildTexturePoolingPlan()`
    grouping/aliasing, the identical-plain-2D-spec / producing-write /
    partial-and-non-clearing-write guard including the viewport-without-clear
    case from `9574362`, and `Pipeline.getResourcePlan()`) in
    `docs/shaders/pipeline.rst` Sections 2 and 7; GAP-007 structured
    diagnostics (one `ShaderDiagnostic` union with `backend`/`stage`/parsed
    `messages`, the added `ERR_SHADER_MISSING` code row, and the enumerated
    still-unstructured paths) in `docs/shaders/pipeline.rst` Section 11 and
    `docs/shaders/compiler.rst` Failures and Diagnostics (with a new
    `pipeline-error-codes` anchor). No new standalone guide required under
    `docs/shaders/features.rst` — both features are pipeline/runtime
    internals, matching the prior pass's precedent. Invalidated statements:
    corrected `docs/shaders/pipeline.rst` claims that the Pipeline creates
    textures by virtual ID and never uses the allocation map as a pool.
    Verified the Sphinx docs build locally
    (`sphinx-build -b dirhtml docs docs/_build/dirhtml`: build succeeded;
    only the pre-existing `pipeline-3d.rst` `dsl` lexer warning, unchanged),
    docs static asset paths (`node --test test/docs-static-paths.test.js`,
    4/4 pass), ESLint (`npm run lint`), and the non-parity JS test suite
    (`node scripts/run-js-tests.js --skip-parity`).
  - 2026-09-25 — caught up through `6c3f9a26`: audited range
    `69d83b80..6c3f9a26` (work queue item 557, covering `69d83b80..8eeb7b5a`
    and publication evidence at `6c3f9a26`). Gap detection confirmed zero
    missing `help.md` files across all 210 effect definitions and all 1,258
    documented parameters across 200 effects match definitions
    (`node shaders/tests/test_effect_help_params.mjs`). Shipped features:
    GAP-004 texture policies (`mipmaps`, `persistent`, 3D `filter`) in
    `docs/shaders/effects.rst` and `docs/shaders/pipeline.rst`; GAP-005 pass
    fields (`name`, `type`, `clear`, `samplerTypes`, `viewport`) and dynamic
    dimension viewport resolution (`viewportResolved`) documented in
    `docs/shaders/effects.rst` (passSpec schema updated with `type`, `clear`,
    `samplerTypes`, `viewport`, and `conditions`) and `docs/shaders/pipeline.rst`
    (Section 9.2 added for pass-field propagation and viewport resolution).
    No new standalone guide required under `docs/shaders/features.rst` as pass
    execution controls belong to core pipeline/effect schemas. Invalidated
    statements: corrected `docs/shaders/pipeline.rst` Section 9 to state that
    the expander copies authored `conditions` for per-frame dynamic pass
    skipping. Verified the Sphinx docs build locally
    (`sphinx-build -b dirhtml docs docs/_build/dirhtml`: build succeeded, 0 errors),
    docs static asset paths (`node --test test/docs-static-paths.test.js`, 4/4 pass),
    ESLint (`npm run lint`), and non-parity JS test suite
    (`node scripts/run-js-tests.js --skip-parity`).
  - 2026-09-25 — caught up through `69d83b80`: audited range
    `fa4b2f02..69d83b80` (work queue item 538, delivered as the observed ranges
    `2f47612c..63349a7d` and `fa4b2f0..69d83b80`; the trigger end is a
    force-push/non-contiguous delivery, so the range was diffed directly in
    the checkout). Gap detection confirmed zero missing `help.md` files
    across all 210 effect definitions and all 1,258 documented parameters
    across 200 effects match definitions
    (`node shaders/tests/test_effect_help_params.mjs`). The range's
    Documentation-scope changes are this pass's own prior Sphinx edits
    (`69d83b80`: GAP-003 `validateEffectDefinition` in
    `docs/shaders/pipeline.rst` and `docs/shaders/effects.rst`) plus
    `63349a7`'s `docs/releases.rst` rewrite for the retired per-push
    SNAPSHOT release (checked against the remaining workflow narrative —
    accurate); no invalidated narrative statements remained. The range's
    engine commits (`a021a28`, `62eb56f`, `2f47612`, GAP-004 texture
    policies and backend mip handling) and closure docs (`85ded3a`) were
    audited under the AI development contract section. Invalidated-statement
    audit of GAP-004 updated `docs/shaders/effects.rst` (textureSpec schema
    now documents `mipmaps`, `persistent`, and 3D `filter`) and
    `docs/shaders/pipeline.rst` (resize-behavior section documents both 2D
    allocation policies, mip-chain regeneration, persistent resample, and
    3D filtering; the blanket "does not blit old surface content" sentence
    no longer holds for persistent textures), with no new standalone
    narrative guide: the policy documentation lives in the existing
    `docs/shaders/effects.rst` and `docs/shaders/pipeline.rst` sections
    rather than a new `docs/shaders/features.rst`-linked page. Verified the
    Sphinx docs build locally at the exact source
    (`sphinx-build -b dirhtml docs` with `docs/sphinx-requirements.txt`:
    build succeeded, 18 pre-existing warnings, 0 errors), docs static paths
    (`node --test test/docs-static-paths.test.js`, 4/4 pass), ESLint
    (`npm run lint`), and non-parity JS test suite
    (`node scripts/run-js-tests.js --skip-parity`). Published-source CI and
    deployment evidence observed via the GitHub API: `docs-site.yml`
    succeeded at `69d83b80` (run 36164682935) and at `63349a7d` (run
    36174749632), with `downstream.yml` also succeeding at both SHAs
    (36164683019, 36174749672); the live docs.noisemaker.app deployment
    serves `git_hash: 63349a7d6b95da1e97f35b8570872db82c55d7da` per
    `deployment-meta.json` — `63349a7d` descends from `69d83b80`
    (verified with `git merge-base --is-ancestor`), so the deployed Sphinx
    HTML includes the `69d83b80` GAP-003 `.rst` edits. The GAP-004
    texture-policy `.rst` documentation added later in this pass is not yet
    in that deployment; it publishes with this documentation commit's own
    `docs-site.yml` run.
  - 2026-09-25 — caught up through `fa4b2f02`: audited range
    `cfccdf96..fa4b2f02` (covering work queue item #534 trigger `60b90af3..9d3474df`
    through HEAD). Gap detection confirmed zero missing `help.md` files across
    all 210 effect definitions. Verified all 1,258 documented parameters across
    200 effects match definitions (`node shaders/tests/test_effect_help_params.mjs`).
    Updated Sphinx docs in `docs/shaders/pipeline.rst` and `docs/shaders/effects.rst`
    to reflect GAP-003 runtime effect definition validation (`validateEffectDefinition`
    in `shaders/src/runtime/effect-validator.js`), correcting earlier abridged descriptions.
    Confirmed zero new narrative feature guides required under `docs/shaders/features.rst`.
    Verified docs static paths (`node --test test/docs-static-paths.test.js`, 4/4 pass),
    structure suite (`npm run test:shaders:structure`, 206/206 pass), ESLint
    (`npm run lint`), and non-parity JS test suite (`node scripts/run-js-tests.js --skip-parity`).
  - 2026-09-25 — caught up through `cfccdf96`: audited range
    `240740dd..cfccdf96` (covering work queue item #522 trigger `60b90af3..5f4b7c43`
    through HEAD). Range consists entirely of documentation, ledger, and AI contract
    updates (`5a58a325`, `c85db3f0`, `5f4b7c43`, `cfccdf96`). Gap detection confirmed
    zero missing `help.md` files across all 210 effect definitions. Verified all 1,258
    documented parameters across 200 effects match definitions
    (`node shaders/tests/test_effect_help_params.mjs`). Confirmed zero new narrative
    feature guides required under `docs/shaders/features.rst`. Verified docs static paths
    (`node --test test/docs-static-paths.test.js`, 4/4 pass), ESLint (`npm run lint`),
    and non-parity JS test suite (`node scripts/run-js-tests.js --skip-parity`).
  - 2026-09-25 — caught up through `240740dd`: audited range
    `bbdeb56c..240740dd` (covering work queue item #510 trigger `4891b995..60b90af3`
    through HEAD). Gap detection confirmed zero missing `help.md` files across
    all 210 effect definitions. Verified all 1,258 documented parameters across
    200 effects match definitions (`node shaders/tests/test_effect_help_params.mjs`).
    Invalidation audit updated `docs/shaders/language.rst` to document subchain argument
    separator rules, strict-mode option (`subchainArguments: 'strict'`), and added
    `P008` (Unknown subchain argument key), `P009` (Duplicate subchain argument key),
    and `P010` (Missing ',' between subchain arguments) to the DSL diagnostics table.
    Audited subchain-argument validation contract (`66b2c721`), registered differential
    gate baseline (`240740dd`), and AI contract checkpoint (`3886ecfa`); confirmed zero
    new narrative feature guides required under `docs/shaders/features.rst`. Verified
    docs static paths (`node --test test/docs-static-paths.test.js`, 4/4 pass), ESLint
    (`npm run lint`), and non-parity JS test suite (`node scripts/run-js-tests.js --skip-parity`).
  - 2026-09-24 — caught up through `bbdeb56c`: audited range
    `aa96726d..bbdeb56c` (covering work queue item #496 trigger `c9ee8a04..4891b995`
    through HEAD). Gap detection confirmed zero missing `help.md` files across
    all 210 effect definitions. Verified all 1,258 documented parameters across
    200 effects match definitions (`node shaders/tests/test_effect_help_params.mjs`).
    Invalidation audit updated `docs/shaders/language.rst` to add `P007` (Invalid
    call expression) to the DSL diagnostics table. Audited structured call-form and
    expectation diagnostics (`4891b995`), scanner source coordinate derivation (`9fa1a221`),
    numeric coercion array coordinate derivation (`fca611fd`), and GAP-002 closure
    provenance citations (`8a21c9ca`/`bbdeb56c`); confirmed zero new narrative feature
    guides required under `docs/shaders/features.rst`. Verified docs static paths
    (`node --test test/docs-static-paths.test.js`, 4/4 pass), ESLint (`npm run lint`),
    and non-parity JS test suite (`node scripts/run-js-tests.js --skip-parity`).
  - 2026-09-24 — caught up through `aa96726d`: audited range
    `30c47030..aa96726d` (covering work queue item #482 trigger `c9ee8a04..13853dff`
    through HEAD). Gap detection confirmed zero missing `help.md` files across
    all 210 effect definitions. Verified all 1,258 documented parameters across
    200 effects match definitions (`node shaders/tests/test_effect_help_params.mjs`).
    Confirmed zero narrative statements invalidated and zero new narrative feature
    guides required under `docs/shaders/features.rst`. Verified docs static paths
    (`node --test test/docs-static-paths.test.js`, 4/4 pass), ESLint (`npm run lint`),
    and non-parity JS test suite (`node scripts/run-js-tests.js --skip-parity`).
  - 2026-09-24 — caught up through `30c47030`: audited range
    `c7e9e09d..30c47030` (covering work queue item #474 triggers `c9ee8a04..13fa8b54`,
    GAP-002 subchain validation evidence `741333cb`, and site styling `30c47030`).
    Gap detection confirmed zero missing `help.md` files across all 210 effect
    definitions. Verified all 1,258 documented parameters across 200 effects match
    definitions (`node shaders/tests/test_effect_help_params.mjs`). Invalidation
    audit updated `docs/shaders/language.rst` to add `P006` (Invalid subchain) to
    the DSL diagnostics table. Confirmed zero new narrative feature guides required
    under `docs/shaders/features.rst`. Verified docs static paths (`node --test test/docs-static-paths.test.js`,
    4/4 pass), ESLint (`npm run lint`), and non-parity JS test suite (`node scripts/run-js-tests.js --skip-parity`).
  - 2026-09-24 — caught up through `c7e9e09d`: audited range
    `65ff358f..c7e9e09d` (covering work queue item #455 triggers through `823bbff1`
    and contract checkpoint advance `c7e9e09d`). Gap detection confirmed zero
    missing `help.md` files across all 210 effect definitions. Verified all 1,258
    documented parameters across 200 effects match definitions (`node shaders/tests/test_effect_help_params.mjs`).
    Verified `P005` in `docs/shaders/language.rst`; confirmed zero new narrative
    feature guides required. Verified docs static paths (`node --test test/docs-static-paths.test.js`,
    4/4 pass), ESLint (`npm run lint`), and non-parity JS test suite (`node scripts/run-js-tests.js --skip-parity`).
  - 2026-09-24 — caught up through `65ff358f`: audited range
    `7d0be45c..65ff358f` (covering work queue item #442 triggers `9b88e567..c9ee8a04`
    and `cc1ba268` through HEAD). Gap detection confirmed zero missing `help.md`
    files across all 210 effect definitions. Verified all 1,258 documented
    parameters across 200 effects match definitions (`node shaders/tests/test_effect_help_params.mjs`).
    Invalidation audit updated `docs/shaders/language.rst` to add `P005` (Invalid
    output operation) to the DSL diagnostics table. Audited structured output
    validation diagnostics (`7a54ab38`, P005 for invalid render targets,
    expression-context writes, and invalid write/write3d target arguments),
    AI development contract checkpoint advance (`c9ee8a04`), site header strip
    styling (`285e50f5`), and GAP-002 output validation reconciliation (`65ff358f`);
    no additional narrative feature guides under `docs/shaders/features.rst`
    required. Verified docs static paths (`node --test test/docs-static-paths.test.js`,
    4/4 pass), ESLint (`npm run lint`), and non-parity JS test suite (`node scripts/run-js-tests.js --skip-parity`).
  - 2026-09-23 — caught up through `7d0be45c`: audited range
    `ec952244..7d0be45c` (covering work queue item #433 triggers `0766743e..9b88e567`
    and `5b81e04f` through HEAD). Gap detection confirmed zero missing `help.md`
    files across all 210 effect definitions. Verified all 1,258 documented
    parameters across 200 effects match definitions (`node shaders/tests/test_effect_help_params.mjs`).
    Invalidation audit updated `docs/shaders/renderer-output.rst` to document
    the optional `deferRender()` sink method and `renderer.deferredFrameCount`
    shipped in `5b81e04f`. Audited `classicNoisedeck/glitch` zero-amount guards
    and parity attestation (`9b88e567`); no additional narrative feature guides
    under `docs/shaders/features.rst` required. Verified docs static paths
    (`node --test test/docs-static-paths.test.js`, 4/4 pass), ESLint (`npm run lint`),
    and non-parity JS test suite (`node scripts/run-js-tests.js --skip-parity`).
  - 2026-09-23 — caught up through `ec952244`: audited range
    `731b76e4..ec952244` (covering work queue item #417 triggers `9e188535..0766743e`
    through HEAD). Gap detection confirmed zero missing `help.md` files across
    all 210 effect definitions. Verified all 1,258 documented parameters across
    200 effects match definitions (`node shaders/tests/test_effect_help_params.mjs`).
    Invalidation audit updated `docs/shaders/language.rst` to add `P004` (Invalid
    search directive) to the DSL diagnostics table. Audited structured search
    directive diagnostics (`0766743e`, P004 in `parse(tokens)` / `compile(source)`),
    scoped texture size preservation on `setUniform` (`e2874c85`/`3a32b198`), and
    `classicNoisedeck/noise` zero-refract optimization and parity attestation
    (`fde2ea40`/`e11f0767`); none required additional narrative feature guides.
    Verified docs static paths (`node --test test/docs-static-paths.test.js`, 4/4 pass),
    ESLint (`npm run lint`), and non-parity JS test suite (`node scripts/run-js-tests.js --skip-parity`).
  - 2026-09-23 — caught up through `731b76e4`: audited range
    `eb46047b..731b76e4` (covering work queue item #402 triggers `44bc4ed4..9e188535`
    and `532ed647..e32a5a4a` through HEAD). Gap detection confirmed zero missing
    `help.md` files across all 210 effect definitions. Verified all 1,258 documented
    parameters across 200 effects match definitions (`node shaders/tests/test_effect_help_params.mjs`).
    Invalidation audit updated `docs/shaders/language.rst` to add `L003` (Unterminated
    comment), `L004` (Output surface reference out of range), and `P003` (Invalid
    automation arguments) to the DSL diagnostics table and remove duplicate `S005` entry.
    Audited automation argument diagnostics (`e32a5a4a`, P003 in `parse(tokens)` /
    `compile(source)` for `osc()`, `midi()`, `audio()`), documented in `llms-full.txt`
    and `docs/plans/active-framework-gap.md`. Verified docs static paths (`node --test
    test/docs-static-paths.test.js`, 4/4 pass), ESLint (`npm run lint`), and non-parity
    JS test suite (`node scripts/run-js-tests.js --skip-parity`).
  - 2026-09-22 — caught up through `eb46047b`: audited range
    `2779b409..eb46047b` (covering work queue item #394 trigger `e5bd2013..44bc4ed4`
    through HEAD). Gap detection confirmed zero missing `help.md` files
    across all 210 effect definitions. Verified all 1,258 documented
    parameters across 200 effects match definitions (`node shaders/tests/test_effect_help_params.mjs`,
    incremented from 1,257 due to `filtering` added to `renderLandscape3d` in
    `36a519a2`). Invalidation audit updated `docs/shaders/pipeline-3d.rst` to
    document `renderLandscape3d`'s new smooth `isosurface` mode alongside
    `voxel` mode. Audited parser expectation diagnostics (`44bc4ed4`,
    P001/P002 in `parse(tokens)` / `compile(source)`), already documented in
    `llms-full.txt` and `docs/plans/active-framework-gap.md`. Verified docs
    static paths (`node --test test/docs-static-paths.test.js`, 4/4 pass) and
    non-parity JS test suite (`node scripts/run-js-tests.js --skip-parity`,
    65 tests pass).
  - 2026-09-22 — caught up through `2779b409`: audited range
    `e5bd2013..2779b409` (covering work queue item #374 trigger `e5bd2013..643b2be1`
    through HEAD). Gap detection confirmed zero missing `help.md` files
    across all 210 effect definitions. Verified all 1,257 documented
    parameters across 200 effects match definitions (`node shaders/tests/test_effect_help_params.mjs`).
    Audit of commits in the range (`52ac841b` recording GAP-002 column
    verification, `b0364da0` docs ledger advance, `a0ff705a` contract ledger
    advance, `643b2be1` exposing structured DSL lexer diagnostics, and
    `2779b409` recording GAP-002 lexer verification) confirmed no narrative
    statements in `docs/` were invalidated and no new narrative feature guides
    under `docs/shaders/features.rst` were required. Verified docs static paths
    (`node --test test/docs-static-paths.test.js`, 4/4 pass) and non-parity JS
    test suite (`node scripts/run-js-tests.js --skip-parity`, 64 tests pass).
  - 2026-09-22 — caught up through `e5bd2013`: audited range
    `c9ca39ba..e5bd2013` (covering work queue item #343 trigger `62bd24bc..e5bd2013`
    through HEAD). Gap detection confirmed zero missing `help.md` files
    across all 210 effect definitions. Verified all 1,257 documented
    parameters across 200 effects match definitions (`node shaders/tests/test_effect_help_params.mjs`).
    Audit of commits in the range (`68d37721` excluding builtins from mutation
    introspection, `256d2d46` closing GAP-022 in docs plan, `3001db91` ledger
    coverage, and `e5bd2013` preserving source columns in DSL diagnostics)
    confirmed no narrative statements in `docs/` were invalidated and no new
    narrative feature guides under `docs/shaders/features.rst` were required.
    Verified docs static paths (`node --test test/docs-static-paths.test.js`,
    4/4 pass) and non-parity JS test suite (`node scripts/run-js-tests.js --skip-parity`,
    64 tests pass).
  - 2026-09-21 — caught up through `c9ca39ba`: audited range
    `9d522a31..c9ca39ba` (covering work queue item #327 trigger `50b8f909..62bd24bc`
    through HEAD). Gap detection confirmed zero missing `help.md` files
    across all 210 effect definitions. Verified all 1,257 documented
    parameters across 200 effects match definitions. Invalidation audit
    confirmed no further documentation statements invalidated (DSL output
    surface range enforcement in `docs/shaders/language.rst` already landed
    in `62bd24bc`). Verified docs static paths (`node --test test/docs-static-paths.test.js`,
    4/4 pass) and non-parity JS test suite (`node scripts/run-js-tests.js --skip-parity`,
    64 tests pass).
  - 2026-09-21 — caught up through `9d522a31`: audited range
    `f61ac073..9d522a31` (covering work queue item #315 trigger `2f855c9c..50b8f909`
    through HEAD). Gap detection confirmed zero missing `help.md` files
    across all 210 effect definitions. Invalidation audit identified that
    the DSL grammar definition for `OutputRef` in `docs/shaders/language.rst`
    allowed unbounded digits (`'o' Digit+`); updated it to `OutputDigit`
    (`'0'…'7'`) and documented compile-time range enforcement (resolved
    by GAP-001 in `50b8f909`). Verified `node --test test/docs-static-paths.test.js`
    (4/4 pass), `node shaders/tests/test_effect_help_params.mjs` (1257 documented
    parameters across 200 effects matching definitions), and `node scripts/run-js-tests.js --skip-parity`
    (57/57 passed).
  - 2026-09-21 — caught up through `f61ac073`: audited range
    `ac8a8d90..f61ac073` (covering work queue item #306 trigger `8ddf9e6e..2f855c9c`
    through HEAD). Gap detection confirmed zero missing `help.md` files
    across all 210 effect definitions (accounting for the removal of expired
    effects `bc`, `colorspace`, and `hs` in `2f855c9c`). Invalidation audit
    identified an outdated warning in `docs/shaders/renderer-output.rst`
    regarding frame-export queue reconfiguration/close accounting; corrected
    it to document that canceled pending frames are now accounted as `dropped`
    (resolved by GAP-028 in `0139e958`). Verified `node --test test/docs-static-paths.test.js`
    (4/4 pass), `node shaders/tests/test_effect_help_params.mjs` (1257 documented
    parameters across 200 effects matching definitions), and `node scripts/run-js-tests.js --skip-parity`
    (57/57 passed).
  - 2026-09-20 — caught up through `ac8a8d90`: audited range

    `beabda38..ac8a8d90`. Gap detection confirmed zero missing `help.md`
    files across all 213 effect definitions. Commits in the range consist of
    documentation and ledger synchronizations: active framework gap resolution
    (`b8332f16`, closing GAP-031), prior Documentation checkpoint and Sphinx
    narrative updates (`8ddf9e6e`), contract snapshot re-audit (`1086890d`),
    and I18n strings checkpoint advancement (`ac8a8d90`). None invalidated
    existing Sphinx narrative in `docs/` or required new feature guides under
    `docs/shaders/features.rst`. Verified `node --test test/docs-static-paths.test.js`
    (4/4 pass) and `node shaders/tests/test_effect_help_params.mjs` (1263
    documented parameters across 203 effects matching definitions). No
    documentation gaps to close.
  - 2026-09-20 — caught up through `beabda38`: audited range
    `f90a4d2a..beabda38`. Gap detection confirmed zero missing `help.md`
    files across all 213 effect definitions. Shipped commits in the range
    include borrowed VideoFrame texture upload support (`2df19feb`),
    dynamic surface/texture format recreation on format changes (`6e0166ce`,
    GAP-030), and static integer 1..16 channel enforcement for legacy MIDI
    modes (`beabda38`, GAP-031). Narrative audit identified an invalidated
    statement in `docs/shaders/midi-audio.rst` regarding legacy note mode
    channel handling, which was corrected to reflect static integer 1–16
    validation across all channel-based modes; also documented borrowed
    `VideoFrame` upload support in `docs/shaders/integration.rst`. Verified
    `node --test test/docs-static-paths.test.js` (4/4 pass) and
    `node shaders/tests/test_effect_help_params.mjs` (1263 documented
    parameters across 203 effects matching definitions).
  - 2026-09-19 — caught up through `f90a4d2a`: audited range
    `ead42a5d..f90a4d2a`. Gap detection confirmed zero missing `help.md`
    files across all 213 effect definitions. Shipped commits in the range
    include the compiler phase-2 harness nonzero exit status fix
    (`f1d2b46a`, GAP-023), related active framework gap status resolution
    (`f90a4d2a`), starter-position documentation in llms-full.txt (`f3d6f9a6`),
    agent doc unifications, and symlink ban enforcements. None invalidated
    existing Sphinx narrative in `docs/` or required new feature guides under
    `docs/shaders/features.rst`. Verified `node --test test/docs-static-paths.test.js`
    (4/4 pass) and `node shaders/tests/test_effect_help_params.mjs` (1263
    documented parameters across 203 effects matching definitions). No
    documentation gaps to close.
  - 2026-09-18 — caught up through `ead42a5d`: audited range
    `5a142567..ead42a5d`. Gap detection identified zero missing `help.md`
    files across all 213 effect definitions. Shipped commits in the range
    include the WebGPU frame export row-inversion orientation fix
    (`5ceb97ba`/`688c5146`), `defaultProgram` discrete-chain updates for
    `synth3d/heightmap3d` and `render/renderLandscape3d` (`f2506d21`), and
    associated parity attestations (`ead42a5d`). None invalidated existing
    Sphinx narrative in `docs/` or required new feature guides under
    `docs/shaders/features.rst`. Verified `node --test test/docs-static-paths.test.js`
    (4/4 pass). No documentation gaps to close.
  - 2026-09-16 — caught up through `5a142567`: the range (`c68fb3c8..5a142567`)
    contains no new or changed effect definitions and no other `docs/`
    edits — its only doc-relevant content is this section's own prior
    catch-up commit (`5a142567` itself, the four files logged below) plus
    unrelated dependency bumps (Playwright, eslint, ruff, types-requests)
    and browser/CI test-harness fixes (WebGPU presentation sampling,
    landscape capture timing, renderer pruning audit) that touch no
    Sphinx narrative or effect-help content. Confirmed via
    `git diff --stat c68fb3c8..5a142567 -- docs/
    'shaders/effects/*/*/definition.js' 'shaders/effects/*/*/help.md'`
    (only the four already-logged files) and re-ran the production
    `dirhtml` Sphinx build: same 18 pre-existing warnings, no new ones.
    No gaps to close.
  - 2026-09-15 — caught up through `c68fb3c8`: the range added three
    effects (`synth3d/heightmap3d`, `render/renderLandscape3d`,
    `points/heightGrid`) landing a native voxel-heightfield landscape
    renderer, plus a perspective camera and depth-sorted alpha/aperture
    defocus for `pointsBillboardRender`, and a full rewrite of `synth/remap`'s
    zone compositor. Wrote the two missing `help.md` files
    (`heightmap3d`, `renderLandscape3d`); `heightGrid`,
    `pointsRender`/`pointsBillboardRender`, and `remap` already carried
    accurate in-band `help.md` updates. Corrected `docs/shaders/smrticles.rst`:
    `pointsRender`'s parameter table was missing `posZ`/`fieldOfView`
    (present in the definition since before this checkpoint, so this was a
    pre-existing gap, not new this round) and still described `viewMode` as
    flat/ortho only; added a `pointsBillboardRender` reference section
    (shape modes, blend modes, depth sort, defocus) that did not exist
    despite the effect predating this checkpoint, replaced a stale note
    claiming billboards/textured sprites were "planned for future releases"
    when `pointsBillboardRender` already ships them, and added `heightGrid`
    to the behavior-middleware table. Corrected `docs/shaders/pipeline-3d.rst`:
    added `heightmap3d` to the generators list and `renderLandscape3d` to
    the renderers table, both previously absent. Confirmed the help-table
    checker passes (1,263 documented parameters across 203 effects) and the
    production-format Sphinx dirhtml build passes with the same 18
    pre-existing warnings as the prior checkpoint (all `Pygments lexer name
    'dsl' is not known`, unrelated to this pass).
  - 2026-09-07 — caught up through `d30d1045`: verified help coverage for
    all 210 effects and 1,223 documented parameters across the 200 effects
    recognized by the table checker. Documented lossless Remap vertex
    formatting in the language, effect-authoring, and effect-help references.
    Re-audited the in-band MIDI CC, CC14, NRPN, MPE, audio-channel, and capture
    capability guides; no additional feature guide was needed. The existing
    non-parity suite, six Remap round-trip tests, and four static-asset checks
    passed. The production-format Sphinx dirhtml build passed with 18 warnings
    in unchanged documentation and configuration.
  - 2026-09-04 — caught up through `acb26f80`: verified `help.md`
    file coverage for all 210 effect definitions and ran the existing
    parameter-table checker across the 200 definitions it recognizes. Corrected
    the affected shader-language narrative for mandatory namespace search,
    built-in I/O, current generators and namespaces, and schema-valid argument
    and partial-application examples. Aligned the compiler guide with its actual
    parse, validate, expand, allocate, graph-assembly, backend-compilation, and
    error contracts, and removed the same obsolete DAG, synthetic-texture,
    pass-field, and runtime-shape claims from the pipeline and effect-authoring
    guides. No effect or user-facing feature was added, so no new narrative
    guide was required. Revalidated the production `dirhtml` Sphinx build and
    static-document asset checks.
  - 2026-09-04 — caught up through `8cad384f`: verified `help.md`
    file coverage for all 210 effect definitions and ran the existing
    parameter-table checker across the 200 definitions it recognizes. Audited
    the documentation-only range: its refreshed AI development contract and
    corrected oscillator, normalized automation, selected-device, raw-audio,
    and nested-automation language are already reflected in the existing
    shader guides. No effect or user-facing feature was added, so no new
    narrative guide was required. Revalidated the production `dirhtml` Sphinx
    build and static-document asset checks.
  - 2026-09-04 — caught up through `5b0b7aa7`: verified `help.md`
    file coverage for all 210 effect definitions and ran the existing
    parameter-table checker across the 200 definitions it recognizes. Updated
    the existing CLI, general DSL language, and shader guides
    for strobe verdicts, magic-mashup input gating, normalized and nested
    MIDI/audio automation,
    selected external devices, raw audio, external-state exports, device-bound
    3D volume sizing, and MRT precision fallback. The remaining dependency,
    ledger, localization, and tiled-text changes did not require another
    narrative guide. Revalidated the production `dirhtml` Sphinx build and
    static-document asset checks.
  - 2026-08-19 — caught up through `1ee891a2`: verified `help.md`
    coverage for all 210 effects and audited the shader-parity attestation
    infrastructure, PixelSort parity repair, JS/Python parity corrections,
    fixture tooling, and dependency updates in the range; updated the release
    workflow narrative for the new CPU parity-attestation gate, while no new
    effect or user-facing feature required an additional feature guide.
  - 2026-08-14 — caught up through `24c7053c`: verified `help.md`
    coverage for all 210 effects and audited the renderer-output guide and
    navigation links, i18n catalogs, AI contract, CI, and vendored tooling in
    the range; the existing guide covers the only Sphinx-relevant feature, so
    no additional narrative changes were needed in this pass.
  - 2026-08-14 — caught up through `0d34e10d`: verified `help.md`
    coverage for all 210 effects, added the renderer-output guide for sinks
    and bounded asynchronous frame export, and audited the in-band export-kit,
    static-site, effect-authoring, and repository-link changes; no other
    Sphinx narrative was invalidated.
  - 2026-08-11 — caught up through `f33b5bfb`: verified `help.md`
    coverage for all 210 effects and audited the AI development contract
    refresh plus the prior documentation catch-up; neither shipped a shader
    feature nor invalidated Sphinx narrative, so no guide or narrative edits
    were needed.
  - 2026-08-11 — caught up through `7cc4894b`: verified `help.md`
    coverage for all 210 effects, corrected the remaining stale pre-move
    repository URL in the CLI help snapshot, and audited the Playwright and
    Ruff dependency bumps; no additional shader feature guides needed.
  - 2026-08-10 — caught up through `7cdf2b6d`: verified `help.md`
    coverage for all 210 effects (including 25 effects added since the
    checkpoint), corrected four stale pre-move noisemaker repository links,
    and audited the in-band coding-agents guide plus runtime fixes; no
    additional shader feature guides needed.
  - 2026-07-10 — initial catch-up: added `help.md` for
    `mixer/channelCombine` and `filter/temporalAberration`; added feature
    guides for parallax, the 3D pipeline, and mashup.

## AI development contract (llms-full.txt)

- **Checkpoint:** noisemaker `a08dc448c14b4d946295a2f835592d4303d37c9d` / shade-mcp `5fdbd18368002545dbaea41950f97b1b65e7752c`, 2026-12-04
- **Scope:** compatibility between Noisemaker and Shade MCP, recorded in
  this shared ledger and the hand-authored agent contract `llms-full.txt` — the
  executable-source companion served at the site root that describes
  *current* runtime behavior across nine surfaces (DSL, effect definition,
  parameters/globals, passes/graph, textures, compatibility/mutation,
  rendered output, cross-backend parity, Shade MCP tool contracts), a fully
  worked validated effect and the surface × capability traceability matrix.
  Gap records live in repository issues. The file pins its
  own audited SHAs in the "Source snapshots used for this contract" block at
  its head. For a completed pass, that block and this checkpoint contain the
  same two SHAs. Exact-source CI requires a published candidate. During that
  CI and live readback, the candidate snapshot can lead this checkpoint.
  Record the candidate SHAs and pending checks in the log. Do not call the
  pass complete. Keep the last completed checkpoint until all checks pass.
  Then make the checkpoint and snapshot equal again. There is no generator.
  Verify every hand edit against live source.
  `llms-full.txt` states current behavior and open gaps only. A closed gap's
  row is deleted, and every reference to it goes with it. Never add closure
  notes, audit or re-capture history, commit provenance, CI run IDs, or
  verification timestamps to it; record those in this section's log.
  The short public index `llms.txt` carries no pinned snapshot and is kept
  current in-band with its links, so it is not part of this pass.
  Work spans both repositories even when only one changed. Noisemaker owns
  the engine, effects, viewer, MCP configuration, and vendored integration;
  Shade MCP owns its parsers, analysis, knowledge, browser tools, and harness
  exports. Fix affected integration code in its owning repository before
  describing the pair as compatible. Preserve valid DSL behavior, rendered
  output, defaults, saved programs, step indexes, and public tool result
  shapes. Unrelated engine gap closure is outside this pass.
- **Delivery evidence:** record four identities separately in each completed
  pass: Noisemaker source SHA, Shade MCP source SHA, the immutable Shade MCP
  commit configured in `.mcp.json`, and the release tag/source SHA delivered
  to `vendor/shade-mcp/`. The MCP pin and vendored harness are independent
  delivery paths. A local Shade build or source fix proves neither release
  nor installation. Use the existing release and `pull-shade-mcp` process;
  never hand-edit generated vendor bundles or replace the immutable pin
  with a floating branch. Commit, push, release, and deployment actions
  still require explicit operator authorization.
- **Gap detection:**
  1. Noisemaker drift — inspect changes since this section's current
     Noisemaker checkpoint, including source consumed by Shade and changes
     to either delivery path:

     ```
     git log --oneline <noisemaker-checkpoint>..HEAD -- shaders/src/ shaders/effects/ shaders/tests/ demo/shaders/ .mcp.json vendor/shade-mcp/ pull-shade-mcp .github/workflows/pull-shade-mcp.yml test/mcp-config.test.js
     ```

     Each can invalidate a behavior statement, typed grammar, or validator
     message, catalog reference, viewer bridge, harness API, or gap status.
     Check Shade's consumers against these changes, re-audit the affected
     contract sections, and re-check gaps whose "Source evidence" changed.
  2. Shade MCP drift — `.mcp.json` runs the Shade MCP server through
     `npx -y` from an immutable package pin
     (GAP-013 closed). Check upstream `noisefactorllc/shade-mcp` for new
     commits since the Shade checkpoint and for newer releases. Compare
     tool schemas/results, harness exports, and browser behavior with
     Noisemaker's viewer, vendor imports, and configured MCP. Reconcile both
     delivery paths with the tested Shade source and record their provenance.
     A newer release does not reopen GAP-013: that gap tracks immutable
     pinning, not freshness.
  3. Audit both complete checkpoint-to-source ranges. A queue trigger range
     is not evidence that an earlier pass completed. Missing vendor
     provenance, pending source fixes, undelivered releases, and unavailable
     checks are explicit blockers, not grounds to advance a checkpoint.
- **Validation and completion:** run Noisemaker's prescribed JS tests and
  lint, Shade's typecheck and tests, relevant structure/compile/render checks
  on WebGL2 and WebGPU through the configured MCP and vendored harness, and
  Shade's real viewer smoke test (`NOISEMAKER` set to the Noisemaker checkout,
  `node scripts/browser-smoke.mjs`). Build Shade when needed under its
  instructions; never build Noisemaker dist locally. Re-capture MCP
  initialization, `tools/list`, the server/protocol version triple, and the
  affected worked request/response from one session at the tested immutable
  pin. Unit tests or a tool count alone do not prove browser compatibility.
  Verify required CI for each changed repository's exact published commit
  and verify the resulting delivery state. Then update affected contract
  sections, the traceability matrix, and source-evidence gaps, and advance
  both checkpoints together with the contract's snapshot block, or advance
  the checkpoint to an already published candidate after its exact-source CI
  and live readback pass. Include all four identities and validation evidence
  in the log. If any part remains unverified, keep the last completed
  checkpoints and record remaining work here. Historical entries below do
  not retroactively certify these added delivery checks.
- **Log:**
  - 2026-12-20 — candidate pair repair over `29f8667077668e463496c1a3101daeba559c51fd`
    (audited Noisemaker source `c6e427f0867f4df52ae6789255c0946d9e82151d`;
    Shade trigger range `96eaccae9ffd6434e9656509016307003cb2ac15..f3dda3ee4f7587fb8c9d9a107a0e51f56e3ba582`,
    tested Shade source `f3dda3ee4f7587fb8c9d9a107a0e51f56e3ba582`, configured
    immutable server pin `5fdbd18368002545dbaea41950f97b1b65e7752c` release
    v0.7.1, vendored delivery release v0.7.5 at `8f7ac085f88fc142b8ffc1a388e369c7773fcd9c`;
    checkpoint stays at `a08dc448c14b4d946295a2f835592d4303d37c9d` /
    `5fdbd18368002545dbaea41950f97b1b65e7752c` until exact-source CI clears).
    Updated `llms-full.txt` byte-packer rules (`shaders/src/runtime/backend.js`)
    to state the maximum-end 16-byte-floor buffer size, the input-length bound
    alongside slot capacity when `components` is omitted, and `Number()` boolean
    conversion; qualified both non-finite `defaultFrom` fallback statements
    (`shaders/src/lang/validator.js`) to state that `defaultFrom` reads the
    already-resolved argument in parameter declaration order and falls back to
    `def.default` when `undefined`. Verified with Node probes against
    `shaders/src/runtime/backend.js` and `shaders/src/lang/validator.js` and the
    contract guard tests.
  - 2026-12-19 — candidate pair: Noisemaker
    `c6e427f0867f4df52ae6789255c0946d9e82151d` and Shade MCP
    `5fdbd18368002545dbaea41950f97b1b65e7752c` (release v0.7.1). The four
    identities. The Noisemaker source is `c6e427f`. The Shade source is
    `5fdbd18`. The configured immutable pin stays `5fdbd18` (release v0.7.1).
    The vendor delivery stays release v0.7.5 (tag target `8f7ac08`). Audited
    Noisemaker drift `34b6d41..c6e427f`. It changes validator argument
    handling, the lexer reference boundary, uniform byte-layout packing, scene
    input validation, volume producer resolution, preflight format prediction,
    WebGPU texture and readback paths, audio input inventory, and the scene
    math guards. The corrected contract statements cover the reference-token
    boundary, the `vec2` validator branch, the non-finite argument fallback,
    the shared byte-layout packer, a non-finite scene `id`, the volume producer
    rule, and the preflight format sources. Audited Shade drift
    `8f7ac08..f3dda3e`. It changes knowledge text, its tests, and dependency
    ranges. Shade changed none of the delivered `ai/`, `analysis/`, `formats/`
    and `harness/` subtrees, and the newest release stays v0.7.5, so the
    delivery needs no new release or pin move. Verified: the source probes for
    every corrected statement (exit 0), the focused tests for the changed
    subsystems (exit 0), `npm run lint` (exit 0), `node
    scripts/run-js-tests.js --skip-parity` in four shards (exit 0), Shade `npm
    run typecheck` (exit 0) and `npm test` (exit 0), one stdio session at the
    pin (`shade-mcp` 0.7.1, protocol `2025-06-18`, 24 tools, `ok` for
    `checkEffectStructure`, `analyzeEffect`, WebGL2 and WebGPU
    `compileEffect`, and WebGL2 and WebGPU `renderEffectFrame` at time 0.25
    with mean_rgb 0.5493291022702783 on both backends), and the viewer smoke
    test with `NOISEMAKER` set, which passed every check at the documented
    120000 ms session timeout. A first run at a 45000 ms session timeout
    timed out one DSL batch. Unverified here: exact-source CI for this
    commit. The checkpoints stay at the last completed pair until it clears.
  - 2026-12-14 — candidate pair: Noisemaker
    `34b6d413f95e955d6d2fecdca9342a862c18f67a` and Shade MCP
    `8f7ac085f88fc142b8ffc1a388e369c7773fcd9c`. The four identities. The
    Noisemaker source is `34b6d41`. The Shade source is `8f7ac08`. The
    configured immutable pin stays `5fdbd18` (release v0.7.1). The vendor
    delivery is now release v0.7.5 (tag target `8f7ac085`), landed as
    `34b6d41`; its `ai/`, `analysis/`, `formats/` and `harness/` subtrees
    are byte-identical to a build of `8f7ac085`. The delivered
    `analysis/index.js` and `harness/index.js` await each timed redraw and
    re-select the readback candidate after it, and the pinned v0.7.1 server
    keeps the earlier readback. Updated the delivery paragraph, the snapshot
    block's Noisemaker source and the validation-transcript note to name
    v0.7.5, its tag target and the audited source; the checkpoint keeps the
    last completed pair until this candidate's CI passes. Audited
    Noisemaker drift `c525f99..09281e53` is unchanged from the entry below.
    A session against the delivered harness through this repository's viewer
    returned `renderEffectFrame` `ok` at time 0.25 on WebGL2 and WebGPU with
    mean_rgb 0.5418658088235294, byte-stable on a repeat capture.
    Verified: Shade `npm run typecheck` exited 0, `npm run build` exited 0,
    the three changed Shade test files passed 34 tests, the contract test
    modules selected by the changed paths exited 0 on this commit, and
    `npm run lint` exited 0. Exact-source CI passed for `8f79356`, and the
    upstream v0.7.5 release and quality runs passed.
  - 2026-12-14 — candidate pair: Noisemaker
    `09281e533b0f7164ee8aa524cae93109b68e0646` and Shade MCP
    `8f7ac085f88fc142b8ffc1a388e369c7773fcd9c`. The four identities. The
    Noisemaker source is `09281e53`. The Shade source is `8f7ac08`. The
    configured immutable pin stays `5fdbd18` (release v0.7.1). The vendor
    delivery stays release v0.7.4 (tag target `4bedce2`). Audited Shade
    drift `a724f15..8f7ac08` awaits every browser capture redraw before its
    readback and re-selects the readback candidate after each redraw, with
    its tests and `package.json` at 0.7.5. A build of `8f7ac08` reproduces
    the vendored `ai/` and `formats/` subtrees and changes
    `analysis/index.js` and `harness/index.js`, so both delivery paths carry
    the earlier readback and a release that names `8f7ac08` is needed
    before the pair includes that fix. Corrected the delivery paragraph to
    name `8f7ac08`, its two-commit range and that build result. Audited
    Noisemaker drift `c525f99..09281e53` is the prior contract commit and a
    `black` requirement raise in `pyproject.toml`, with no browser runtime
    change. Noisemaker `render()` awaits scene draws and runs 2D draws
    synchronously, so awaiting it in the Shade verbs changes no capture
    through this repository. Verified: Shade `npm run typecheck` exited 0,
    the three changed Shade test files passed 34 tests with exit 0, and
    `npm run build` exited 0. One stdio session at the pin returned
    `shade-mcp` 0.7.1, protocol `2025-06-18` and 24 tools,
    `checkEffectStructure` `ok` for `classicNoisedeck/cellNoise`, and
    `renderEffectFrame` at time 0.25 returned mean_rgb 0.5418658088235294 on
    WebGL2 and WebGPU; a build of `8f7ac08` returned the same values on both
    backends through this repository's viewer. Unverified here: exact-source
    CI for this Noisemaker commit is pending, and the Shade change awaits its
    release. The checkpoints stay at the last completed pair.
  - 2026-12-14 — candidate pair: Noisemaker
    `c525f9913b2b19a40b26d0575eaeae069221d82d` and Shade MCP
    `a724f158f8818bd9053bbfc3b43aa1bbcedec137`. The four identities. The
    Noisemaker source is `c525f99`. The Shade source is `a724f15`. The
    configured immutable pin stays `5fdbd18` (release v0.7.1). The vendor
    delivery is release v0.7.4 (tag target `4bedce2`): the delivered `ai/`,
    `analysis/`, `formats/` and `harness/` subtrees are byte-identical to
    the v0.7.4 release asset and to a build of `a724f15`. Audited Shade
    drift `6cc3338..a724f15` holds the `src/knowledge/shader-craft/`
    guidance refresh and the removal of the archived-repository dispatch
    from the trigger-downstream workflow; no delivered runtime module
    changes, so the delivery needs no new release or pin move. Corrected
    the delivery paragraph to name v0.7.4, its tag target and its commit
    list. Audited Noisemaker drift `70f83c8..c525f99` holds only contract
    commits, with no runtime change; the wider drift from the checkpoint is
    covered by the 2026-12-07, 2026-12-11 and 2026-12-12 entries below.
    Verified: `npm run lint` exited 0, and the contract tests selected by
    the changed paths exited 0. Shade `npm run typecheck` exited 0. Shade
    `npm test` ran 50 files and 591 tests, exit 0. Shade's viewer smoke
    test with `NOISEMAKER` set passed every check on a software-GL host
    (SwiftShader closed the WebGPU gap; the recorded session used no GPU
    driver), including both WebGPU legs, and exited 0. One stdio session at
    the pin returned `shade-mcp` 0.7.1, protocol `2025-06-18` and 24 tools.
    It returned `ok` for `checkEffectStructure`, WebGL2 and WebGPU
    `compileEffect`, WebGL2 and WebGPU `renderEffectFrame`,
    `testPixelParity` (maxDiff 0) and `testUniformResponsiveness`, `fail`
    for `benchmarkEffectFPS` at achieved_fps 6.86 under software GL, and
    `skipped` for `testNoPassthrough` (not a filter effect). Unverified
    here: exact-source CI for this commit is pending. The checkpoints stay
    at the last completed pair until it clears.
  - 2026-12-12 — candidate pair: Noisemaker
    `7b34f15536f3713786fba98c04a496ead13b0031` and Shade MCP
    `6cc3338d514b2e8fd382e1c1cdb52a4d21b1eefd`. The four identities. The
    Noisemaker source is `7b34f15`. The Shade source is `6cc3338`. The
    configured immutable pin stays `5fdbd18` (release v0.7.1). The vendor
    delivery stays release v0.7.3 (tag target `12626d9`). Audited Noisemaker
    drift `70f83c8..7b34f15` holds only the prior contract commit, with no
    runtime change. Audited Shade drift `5c392d0..6cc3338` is the
    `@anthropic-ai/sdk` and `openai` range raises. The wider drift from the
    v0.7.3 tag target `12626d9` to `6cc3338` holds six commits. `52fd46a`
    raises `cross-spawn` to `7.1.2` in the lockfile. `51ec83c` changes the
    knowledge text, adds an inline-starter smoke script with two test files,
    and adds that smoke step and a newer engine ref to the quality workflow.
    `bb09fba` changes the README link. `588d3e6` sets version `0.7.4` with its
    lockfile and no tag. `5c392d0` raises the playwright, vitest and
    `@types/node` ranges. `6cc3338` raises the anthropic and openai ranges.
    That drift changes no delivered runtime module: a build of `6cc3338`
    reproduces the vendored `ai/`, `analysis/`, `formats/` and `harness/`
    subtrees byte for byte, so the delivery needs no new release or pin move.
    Corrected the delivery paragraph to name `6cc3338` and its commit list.
    `npm run lint` exited 0. `node scripts/run-js-tests.js --skip-parity`
    exited 0 in each of four shards. Shade `npm run typecheck` exited 0. Shade
    `npm test` ran 50 files and 591 tests, exit 0. Shade's viewer smoke test
    with `NOISEMAKER` set passed every WebGL2 check and exited 1, because the
    harness counts the unavailable WebGPU leg as a failed check. Both WebGPU
    checks report skip for a lost WebGPU instance. One stdio session at the pin returned
    `shade-mcp` 0.7.1, protocol `2025-06-18` and 24 tools. It returned `ok`
    for `checkEffectStructure`, WebGL2 and WebGPU `compileEffect`, WebGL2
    `renderEffectFrame`, `testUniformResponsiveness` and
    `benchmarkEffectFPS`, and `skipped` for `testNoPassthrough`. Unverified
    here: `testPixelParity` fails closed on this host with a lost WebGPU
    instance, a WebGPU `renderEffectFrame` call does not return within its
    timeout, and exact-source CI for this commit is pending. The checkpoints
    stay at the last completed pair until both clear.
  - 2026-12-11 — candidate pair: Noisemaker
    `70f83c893c80ce800b952e168acddff8469688fe` and Shade MCP
    `5fdbd18368002545dbaea41950f97b1b65e7752c` (release v0.7.1); the
    configured pin stays `5fdbd18` and the vendor delivery stays release
    v0.7.3 (tag target `12626d9`). Audited drift `b018cf5..70f83c8` is
    unparser scene-number precision and `-0` preservation, the scene viewer
    removal, and documentation, CI and dependency commits. The delivery paragraph
    attributes each configured-server claim to the pinned commit `5fdbd18` and
    each harness claim to the v0.7.3 tag target `12626d9`. The guide bullets
    in `llms.txt` and `llms-full.txt` now state the re-emission layout that
    `unparse(compile(program))` produces at this source (`formatSceneAst` in
    `shaders/src/lang/unparser.js`), carried by the new `guideLimits` key,
    which the generator validates against a fixed key set while the site page
    keeps `limits`. Shade MCP `5c392d0` is past
    the v0.7.3 tag target: it changes the `S005` and `STARTER` knowledge text
    for 2.x inline starters, adds an inline-starter smoke script and its unit
    tests, sets the package to 0.7.4 with its lockfile and no tag, and raises
    the `playwright`, `vitest` and `@types/node` ranges. The vendored delivery
    holds no knowledge files and the 1.x starter rule still governs this
    repository, so no release or pin move is needed. Verified: `npm run lint`
    (exit 0); unparse probes;
    the six contract guards (exit 0); Shade `npm run typecheck` and `npm test`
    (exit 0, all files pass); the real viewer smoke test with `NOISEMAKER` set
    (WebGL2 render and DSL checks pass, and the two WebGPU checks skip for a
    missing adapter); the vendored `ai`, `analysis`, `formats` and `harness`
    subtrees match the v0.7.3 release asset byte for byte; one stdio session
    at the pin (`shade-mcp` 0.7.1, protocol `2025-06-18`, 24 tools, `ok` for
    `checkEffectStructure`, `analyzeEffect` and a WebGL2 `synth/noise` render).
    The WebGPU render leg stays unverified here: the harness refuses a
    SwiftShader fallback adapter by design, and a WebGPU run of the re-emitted
    scene program through the pinned server failed with `WebGPU device lost:
    Device was destroyed`, so the re-emitted scene render is measured on WebGL2
    only. The vendored subtrees match the release asset by sha256 for every
    file. Pending: exact-source CI on this commit and a WebGPU observation,
    which needs a hardware adapter.
  - 2026-12-07 — candidate pair: Noisemaker
    `b018cf5742acd8a2ec487c0bcfe264e4086359d8` and Shade MCP
    `5fdbd18368002545dbaea41950f97b1b65e7752c` (release v0.7.1). The four
    identities: the Noisemaker candidate source `b018cf5`; the Shade MCP
    source `5fdbd18`; the configured immutable pin stays `5fdbd18`; the
    vendor delivery stays release v0.7.3 (tag target `12626d9`). Audited
    Noisemaker drift `a08dc448..b018cf5`: `updateTexture()` records a run's
    latest overlay canvas and the pipeline uploads the recorded overlays once
    at the start of a rendered frame and once when that `asyncInit` run
    settles, a superseded run drops only its own generation's records,
    `Pipeline.render()` calls `backend.abortFrame()` when an error escapes
    the frame body, WebGL2 flushes an off-frame upload and drains the GL
    queue once cumulative off-frame upload bytes reach 64 MiB, and
    `swapGraph()` parks the accepted graph's texture records and framebuffers
    during a candidate rebuild, returns them with their contents on a
    refusal, and retires them on success. Contract corrections in
    `llms-full.txt` state those behaviors and advance the snapshot block's
    Noisemaker line to `b018cf5`. The Portable hook-input check requires
    function values and the delivered reader registers the fetched
    `definition.json` unchanged, so a package that carries a hook key fails
    before registration. The Shade MCP base `52fd46a` is a `cross-spawn`
    version bump, and the range `52fd46a..51ec83c` holds only `51ec83c`,
    which corrects the S005 guidance and the starter description in its DSL
    knowledge, adds inline-starter unit tests, a 1.x/2.x inline-starter smoke
    script, and moves a CI fixture checkout. No tool schema, result shape or harness
    export changes, so the delivered v0.7.3 runtime source is unchanged and
    no release is needed. Verified so far: `node scripts/run-js-tests.js
    --skip-parity` (exit 0, the four contract guard tests included),
    `npm run lint` (exit 0), Shade `npm run typecheck` (exit 0) and
    `npm test` (exit 0, 50 files, 591 tests), the vendored harness WebGL2 leg
    (`node shaders/tests/test-harness.js --effects synth/noise --backend
    webgl2`, exit 0, 1/1 passed), and the real viewer smoke test (exit 0, all
    checks, including the genuine WebGPU DSL render) against Shade source at
    0.7.3. The repository's WebGPU harness refuses a fallback adapter and
    this container offers only SwiftShader, so that leg recorded no result
    here. One `npx -y` session at the configured pin initialized shade-mcp
    0.7.1, negotiated protocol `2025-06-18`, returned 24 tools, and answered
    the worked `checkEffectStructure` and `analyzeEffect` calls on
    `synth/noise` with `outcome: "ok"` and `searchEffects` for `cellular`
    with nine results. Pending: exact-source CI. The checkpoint keeps the
    last completed pair until it passes.
  - 2026-12-04 — completed delivery pair: Noisemaker
    `a08dc448c14b4d946295a2f835592d4303d37c9d` and Shade MCP
    `5fdbd18368002545dbaea41950f97b1b65e7752c` (release v0.7.1). The four
    identities: the configured pin stays at the same pinned commit (its
    package path now resolves through the repository's current
    organization), and the vendor delivery moves to release v0.7.3
    (tag target `12626d903aa6a3b4b9579a800583701718894574`); the delivered
    `harness/`, `ai/`, `formats/`, and `analysis/` subtrees are
    byte-identical to the release tarball. The delivered delta against
    v0.7.1 is two source changes: the version 2 package reader keeps
    `outputTex`, `outputXyz`, `outputVel`, and `outputRgba`, and the
    browser capture verbs honor a backend's declared `readbackOrder`,
    which changes no behavior through this repository's backends because
    they declare none. This pass audited the drift since `fbfd91ba`: the
    engine's async-init change now delivers each node's compiled uniforms
    to `asyncInit(context.params)` on initial compile and hot recompile,
    and the contract documents those params; the pin-path fix and the
    remaining commits touch tests, lint configuration, and dependencies
    only. Verified at the audited tip: `run-js-tests.js --skip-parity`
    including the four contract guard tests, `npm run lint`,
    `test-shade-mcp`'s language, runtime, structure, and non-parity legs,
    one configured-pin MCP session (initialize, `tools/list` returning 24
    tools, and the eight worked calls, matching the recorded transcript on
    every constant field), and Shade's viewer smoke test against this
    checkout. The local WebGL2 render-suite leg stopped in an element
    screenshot timeout unrelated to these changes; the vendor drop's own
    hosted gate ran that suite for the delivered tarball before it landed.
    The checkpoint and the snapshot block name the same pair.
  - 2026-12-02 — completed delivery pair: Noisemaker
    `fbfd91bafd522b2c0abd9de4baff8b091a97afd7` and Shade MCP
    `5fdbd18368002545dbaea41950f97b1b65e7752c` (release v0.7.1). The four
    identities are unchanged: the configured pin stays `5fdbd18`, and the
    vendor delivery stays release v0.7.2 (tag target `d2108cb`),
    re-verified against the release tarball byte for byte in the four
    copied subdirs. This pass audited the drift since `04ecba0`: six
    commits (`692c376`, `7753e65`, `2c9d7ca`, `5a387be`, `3b4c448`,
    `fbfd91b`) rebuild the deferred renderer's reflection sampling, and
    the commits after `fbfd91b` touch only this ledger. The specular
    environment and reflection-probe sampling replace 24 golden-angle
    disk samples with 128-sample GGX importance sampling over a
    box-filtered mip chain; the renderer keeps a scene-owned filtered
    copy of the environment surface so the author surface's own
    filtering policy is untouched; cube textures accept a `mipmaps`
    allocation for the probe; both backends gain
    `generateSceneSpecularMipmaps()`; the probe sampler becomes
    `mipmap`; probe capture clears to transparent black; and the
    filtered environment is released on edit and recreated after
    disposal. No contract statement changes: the deferred-renderer,
    texture-policy, and frame-lifetime statements remain accurate, and
    the contract describes none of the changed internals. Verified at
    the audited tip: the four contract guard tests (14 pass),
    `test_gbuffer.js`, `test_mip_controls.js` (16 pass), and
    `test_scene_renderer.js`; the published `Shaders` run at `fbfd91b`
    passed with the rebaselined scene pins on both GPU backends; and
    the served `llms-full.txt` blob equaled the pre-candidate tree's.
    The new `test_scene_specular_sampling.mjs` sits in the local render
    aggregate only, and no repository workflow runs that aggregate; this
    pass records that coverage gap rather than a pass. The checkpoint and
    the snapshot block name the same pair.
  - 2026-12-01 — completed delivery pair: Noisemaker
    `04ecba071ede8f9cb8de6b14209ee428fa7cf7db` and Shade MCP
    `5fdbd18368002545dbaea41950f97b1b65e7752c` (release v0.7.1). The four
    identities: the Noisemaker source `04ecba0`; the Shade MCP source
    `5fdbd18`; the configured immutable pin, also `5fdbd18`; and the vendor
    delivery, release v0.7.2 (tag target `d2108cb`). This pass audited the
    checkpoint-to-head drift since `3d79815`. On the Noisemaker side,
    `015fd5e` releases WebGL2 backend program UBOs, replaced and failed
    shaders, the fullscreen triangle VBO, and `defaultTexture`, and holds
    accepted programs across a candidate compile and a refused swap; a
    failed call still restores the programs held before it, so every
    described rebuild and failure behavior is unchanged and no contract
    statement changes. `b138bb9` and `5d848be` touch LEDGER records,
    `84611b5` and `bcbc326` Dependabot configuration, and `68c2d5e` and
    `8ffe421` Sphinx docs. Upstream Shade MCP advanced from `5fdbd18` to
    `d2108cb`: `b53f9a8` preserves `outputTex`, `outputXyz`, `outputVel`,
    and `outputRgba` in the version 2 package reader, `e04ae36` and
    `33ce19f` bump dependencies, `57d0138` and `32b2972` classify
    Dependabot groups, and `d2108cb` releases 0.7.2. That release tagged
    v0.7.2 at `d2108cb`, and the pull automation delivered the dist to
    `vendor/shade-mcp/` in `04ecba0` after its delivery gate passed. The
    pinned v0.7.1 server is unchanged, so the `analyzeEffect` version 2
    field list stays accurate at the pin. Contract corrections in
    `llms-full.txt`: the snapshot block's vendor statement names release
    v0.7.2 and its tag target and describes the delivered delta, and the
    snapshot block's Noisemaker line advances to `04ecba0`. The pending
    items of the 2026-11-29 entry are also verified: exact-source Site,
    JavaScript, and Push runs passed at `69ffccc`, and JavaScript,
    Shaders, Downstream, Docs site, and Release runs passed at `015fd5e`;
    `https://noisemaker.app/llms-full.txt` served SHA-256
    `9d50c0d8eadcaf4e04f36e6603e884d6949219b28c2decd0957c5a5b42fd44b2`,
    the blob the `015fd5e` deployment holds. Verified on this tree: the
    four contract guard tests (14 pass), `test/mcp-config.test.js` (1
    pass), `npm run lint`, and `node scripts/run-js-tests.js
    --skip-parity` (17 files, 0 failures). Verified upstream: shade-mcp
    `ci` and `quality` passed at `d2108cb`. One `npx -y` session at the
    pinned commit initialized shade-mcp 0.7.1 / protocol `2025-06-18`,
    listed 24 tools, and the worked `checkEffectStructure` call on
    `synth/noise` returned `outcome: "ok"` with empty issue arrays. The
    viewer smoke test (`node scripts/browser-smoke.mjs` with `NOISEMAKER`
    set to this checkout) passed all checks, exit code 0, at the pinned
    0.7.1 server and again at the 0.7.2 dist, including the
    genuine-WebGPU render and orientation checks on a software Vulkan
    adapter. The pending checks then passed on the published candidate:
    exact-source Site (run 46733013635) and JavaScript (run 46733013606)
    runs succeeded at `91f6dce`, and the site release deployed that
    commit: `https://noisemaker.app/deployment-meta.json` serves
    `git_hash: 91f6dce0ecc19bec94a51f16d2c08ae97ca7261b`, and a full live
    GET of `https://noisemaker.app/llms-full.txt` returned 267244 bytes
    with SHA-256
    `c9320f631973ec4694d33351ecccebde3c63b6f2f6c3f09e257f68c3a5d519f1`,
    the blob of `91f6dce`.
  - 2026-11-29 — completed delivery pair: Noisemaker
    `3d79815078ffa15d72d775cf403617df68c83cac` and Shade MCP
    `5fdbd18368002545dbaea41950f97b1b65e7752c` (release v0.7.1). The four
    identities: the Noisemaker source `3d79815`; the Shade MCP source
    `5fdbd18`; the configured immutable pin, also `5fdbd18`; and the vendor
    delivery, release v0.7.1 (tag target `5fdbd18`). This pass audited the
    checkpoint-to-head drift since `688794a`: `e9b3713` limits lexer
    keywords to own properties (#444), so prototype-property names
    (`constructor`, `toString`, `__proto__`, and their peers) now lex as
    identifiers; the contract never described the old behavior, so it needs
    no correction. The pass-viewport and pass-clear work
    (`26a4958`, `a3d53a4`, `96f336c`) changed two behaviors the contract did
    describe: authored pass viewports now apply to texture-output passes on
    both backends, and `viewportResolved`/`viewport` outrank the target
    texture's dimensions; `clear: true` now clears the bound colour
    attachments on WebGL2 effect and scene passes, matching the WebGPU
    colour loadOp. Contract corrections in `llms-full.txt`: the PassDefinition
    viewport and clear field comments, the expanded-pass field paragraph,
    and the frame-lifetime clear bullets, plus the snapshot block's
    Noisemaker line, which advances to `3d79815`. `3d79815` pins isometric
    voxel ray arithmetic in `renderLandscape3d` for backend parity and
    touches no contract statement. The landscape test commits and the
    `filter/text` field removal touch no described behavior. Upstream Shade
    MCP advanced one commit past `5fdbd18`: `cc0d96a` changes
    `scripts/seed-smoke.mjs` only, so the runtime source is unchanged and
    the v0.7.1 pin and vendor delivery stay. Verified on this tree: the
    `NM_CHANGED_FILES` selection of `node scripts/run-js-tests.js
    --skip-parity` (the four delivery-pair guard tests), `node --test
    test/mcp-config.test.js`, and `npm run lint` all passed. One session at
    the pinned server: initialized `shade-mcp` 0.7.1 / protocol
    `2025-06-18`, listed 24 tools, and the worked `checkEffectStructure`
    call on `synth/noise` returned `outcome: "ok"` with empty naming,
    collision, parity, and required-uniform issues. At the pinned Shade
    source, `npm run typecheck` and `npm test` passed. The viewer smoke test
    (`node scripts/browser-smoke.mjs` with `NOISEMAKER` set to this
    checkout) passed all checks, exit code 0, including the WebGL2 render
    and DSL calls and the genuine-WebGPU render and orientation checks; the
    WebGPU checks ran on a software Vulkan adapter because no hardware GPU
    was present. Pending: exact-source CI on the published commit and a full
    live readback of `llms-full.txt`.
  - 2026-11-27 — completed delivery pair: Noisemaker
    `688794aca5998d9573afa5601c2b9b023c896007` and Shade MCP
    `5fdbd18368002545dbaea41950f97b1b65e7752c` (release v0.7.1). The four
    identities: the Noisemaker source `688794a`; the Shade MCP source
    `5fdbd18`; the configured immutable pin, also `5fdbd18`; and the vendor
    delivery, release v0.7.1 (tag target `5fdbd18`). Commit `b92364a3` published the pin and the contract
    re-audit recorded in the candidate entry below, rebased onto `f4a1382a`
    with its three files unchanged. That base changes only the `filter/text`
    effect, its attestation and a round-trip test, which no contract
    statement describes. On the rebased tree the four contract guard tests,
    `test/mcp-config.test.js`, the `NM_CHANGED_FILES` selection of
    `node scripts/run-js-tests.js --skip-parity` and `npm run lint` passed.
    Exact-source
    [JavaScript 46046684396](https://github.com/noisefactorllc/noisemaker/actions/runs/46046684396)
    (JS tests, JS lint and every build), Site
    [46046684427](https://github.com/noisefactorllc/noisemaker/actions/runs/46046684427)
    and Downstream
    [46046684446](https://github.com/noisefactorllc/noisemaker/actions/runs/46046684446)
    passed at `b92364a3`, and the site release deployed that commit:
    `https://noisemaker.app/deployment-meta.json` serves
    `git_hash: b92364a36234ca3e74f9c9c23bc1c50becaab8a1`. A full live GET of
    `https://noisemaker.app/llms-full.txt` returned 266379 bytes with
    SHA-256 `06ab5c39fc9f153e0eb344affd205d8ed28be5cfa89893d20a78eb5e1ef89deb`,
    the blob of `b92364a3`. The checkpoint, which `b92364a3` already moved,
    and the snapshot block name the same pair.
  - 2026-11-27 — candidate pair: Noisemaker
    `688794aca5998d9573afa5601c2b9b023c896007` and Shade MCP
    `5fdbd18368002545dbaea41950f97b1b65e7752c` (release v0.7.1), the new
    configured immutable pin, which replaces release v0.5.4 in `.mcp.json`
    and in the contract's snapshot block. The checkpoint's Shade MCP side
    moves to it in the same change: while a pass is pending, the
    delivery-pair guard (`shaders/tests/test_contract_delivery_pair.mjs`)
    requires that side to name the configured pin, and that requirement
    governs it here. The Noisemaker side keeps `688794a`, the Noisemaker SHA
    of the latest completed entry and of the snapshot's line. The four
    identities: Noisemaker source `688794a`, the Shade MCP source and the
    configured pin `5fdbd18`, and the vendor delivery, the v0.7.1 dist (tag
    target `5fdbd18`). Audited the Shade range `1815133b..5fdbd18` for
    contract-described behavior: `src/server.ts` registers the three seed
    verbs, so `tools/list` lists 24; `src/tools/browser/seed.ts` adds
    `getProgramSeed`, `setProgramSeed` and `reseedProgram`;
    `src/tools/browser/dsl.ts` awaits each render call;
    `src/formats/definition-json.ts` adds the version 2 package reader, with
    its types in `src/formats/types.ts`; `src/tools/analysis/structure.ts`
    accepts indexed global names; `src/tools/knowledge/analyze-effect.ts`
    returns every field of the loaded definition; and `package.json` moves
    to 0.7.1 and its `playwright` range to `^1.65.1`, with the lockfile's
    `@modelcontextprotocol/sdk` still 1.32.2. Contract corrections in
    `llms-full.txt`: the snapshot block and the Shade MCP source link under
    the primary source roots; the tool counts and the
    traceability matrix; the release notes for 0.6.0, 0.7.0 and 0.7.1; the
    three seed verb contracts, their Validate rows and their place among
    the verbs whose bounds are enforced, with the statement that this
    repository's renderer has no seed API; the `runDslProgram` render
    await; the `checkEffectStructure` naming rule; the `analyzeEffect`
    result type with its 1.x and version 2 projections; and the
    `searchEffects` skip rule. Verified on this tree: one configured-pin
    session, run with `npx -y` from an empty npm cache, initialized server
    `shade-mcp` 0.7.1 / protocol `2025-06-18` with SDK 1.32.2, listed 24
    tools, and ran the eight worked calls without MCP `isError`. Seven
    responses are byte-identical to the recorded transcript, and the
    benchmark differs only in its times (60.52 FPS against the 30 FPS
    target), which the transcript now holds. Each seed verb returned
    `Configured Noisemaker renderer does not support getSeed/setSeed; use a
    Noisemaker 2 renderer with the seed API`. The worked-example
    `compileGraph()` pass array was reproduced from source. Shade
    `node scripts/browser-smoke.mjs` with `NOISEMAKER` set to this checkout
    reported all checks OK, and `node scripts/seed-smoke.mjs` with
    `NOISEMAKER` set to this checkout and `NOISEMAKER_2X` to a Noisemaker 2
    checkout passed its four checks. The four contract guard tests (14
    tests pass), `test/mcp-config.test.js`, the `NM_CHANGED_FILES` selection
    of `node scripts/run-js-tests.js --skip-parity` (6 modules) and
    `npm run lint` passed. Shade at `5fdbd18`: exact-source
    [quality 46015849272](https://github.com/noisefactorllc/shade-mcp/actions/runs/46015849272)
    and [ci 46015849256](https://github.com/noisefactorllc/shade-mcp/actions/runs/46015849256)
    passed. Pending: exact-source CI on the published commit, and a full
    live GET of `https://noisemaker.app/llms-full.txt` that matches the
    published blob; then a completed entry records the pass.
  - 2026-11-27 — completed delivery pair: Noisemaker
    `688794aca5998d9573afa5601c2b9b023c896007` and Shade MCP at the
    configured immutable pin (release v0.5.4) with vendor release v0.7.1
    (tag target `5fdbd18`). This pass audited the checkpoint-to-head range
    left after the completed pass below: the delivery-pair guard's
    pending-state checks, the GAP-086 validator change (`688794a`), and the
    automated vendor delivery (`c1c136a`). Contract corrections in
    `llms-full.txt`: the `color` and `vec4` rows of the formal value
    contracts table document the accepted vector constructors and their
    diagnostics, the snapshot block's Noisemaker line advances to `688794a`
    to cover the changed validator, and its vendor statement names release
    v0.7.1 with tag target `5fdbd18`. The configured pin stays at v0.5.4
    with its recorded delivery blocker. Audited the queued Shade range
    `bcbe952..5fdbd18`: one commit, `chore: release 0.7.1`, version metadata
    only. The delivered v0.7.1 dist's only behavioral delta against v0.7.0
    is the structure check's indexed-name acceptance. Verified:
    `node shaders/tests/test-unparser.mjs` (41 pass), the four contract
    suites through the changed-path entrypoint selection (0 failures), the
    JavaScript and JS lint checks at `d177efd` and `4e1fca4`, the Shade
    checks ci, quality, and browser at `5fdbd18`, the JavaScript, Shaders,
    and Docs site workflows at `688794a`, the vendor delivery gate
    (`scripts/test-shade-mcp` in the pull workflow) at `c1c136a`, and full
    live GETs of `llms-full.txt` matching both published candidates' blobs.
  - 2026-11-27 — candidate: vendor delivery reconciliation. The v0.7.1 tag
    (target `5fdbd18`) appeared upstream and its release workflow succeeded,
    and the `pull-shade-mcp` automation then delivered that release dist to
    `vendor/shade-mcp/` (`c1c136a`). The delivered delta against v0.7.0 is
    the structure check's global naming check, which now also accepts indexed
    names (`checkIndexedName`), matching the shade-mcp source audited at
    `5fdbd18`. Every other delivered subtree is byte-identical. Corrected the
    snapshot block's vendor statement to release v0.7.1 and its tag target.
    The `checkEffectStructure` result shape, status predicate, and the worked
    `namingIssues: []` response stay accurate at the delivered harness, and
    the configured pin stays at v0.5.4 with its recorded delivery blocker.
    The previous candidate's pending checks passed: the JavaScript and JS
    lint checks succeeded at `d177efd`, and a full live GET of
    `llms-full.txt` matched the `d177efd` blob. Pending for this candidate:
    exact-source CI and the live readback.
  - 2026-11-27 — candidate: contract correction for the GAP-086 validator
    change (`688794a`), which upstream published mid-pass. The shared
    color-parameter constructor branch now accepts `vec3(n,n,n)` and
    `vec4(n,n,n,n)` and keeps the supplied components, independently of the
    parameter's default length. A nonnumeric component becomes `0` with S002.
    A wrong constructor arity or a kwargs form falls through to the color
    branch: S002 with the default. Corrected the `color` and `vec4` rows of
    the formal value contracts table in `llms-full.txt`, and the snapshot
    block's Noisemaker line advances to `688794a` to cover the changed
    validator. The checkpoint keeps the last completed pair (`93fe17aa` /
    configured pin) until exact-source CI and the live `llms-full.txt`
    readback pass. Audited the queued Shade range `bcbe952..5fdbd18`: one
    commit, `chore: release 0.7.1`, which changes only `package.json` and
    `package-lock.json` version metadata. No runtime source changed. No
    v0.7.1 tag or release exists yet, so pull-shade-mcp has nothing to pull,
    and the delivered pair stays at configured pin v0.5.4 plus vendor v0.7.0.
    Verified at `688794a`: `node shaders/tests/test-unparser.mjs` (41 pass,
    including the new constructor and malformed-arity tests). The Shade
    checks ci, quality, and browser all succeeded at `5fdbd18`. The
    JavaScript, JS lint, and Shader checks succeeded at `688794a` (the
    Shaders workflow was still running there). Pending: exact-source CI at
    this candidate and the live readback.
  - 2026-11-27 — completed delivery pair: Noisemaker
    `93fe17aa177e351eae796030ece46d25e4b71af4` and Shade MCP at the
    configured immutable pin (release v0.5.4). This pass audited the
    checkpoint-to-head range left after the completed pass below: commits
    that change only `docs/shaders/effects.rst`, the LEDGER, and
    the delivery-pair guard, whose checks now include the LEDGER checkpoint
    pair against the snapshot block in the completed and pending pass
    states. No engine, effect, viewer, vendor, or MCP configuration file
    changed, so that pass's browser smoke test (15 checks), configured-pin
    session, and worked transcript stay bound to the same delivered
    behavior. Contract correction in `llms-full.txt`: the freshness
    section's description of the delivery-pair guard now names the LEDGER
    checkpoint check, and the snapshot block's Noisemaker line advances to
    `93fe17a` to cover the changed guard. Audited the queued Shade range
    `4ce50fc..bcbe952`: commits after release v0.7.0 extend
    `analyzeEffect` to return every field of the loaded definition and
    accept indexed global names in the structure check, with tests. They
    carry no release yet. The vendor delivery stays at v0.7.0 (tag
    target `4ce50fc`, its four pulled subtrees byte-identical to that
    release tarball per the completed pass below), and no new release is
    required for them. Verified at the published head: the four contract
    guard tests (14 tests pass), the MCP config test, `npm run lint`
    (exit 0), Shade `npm run typecheck` and `npm test` (573 tests pass) at
    `bcbe952`, the exact-source JavaScript, Shaders, Docs site, Release,
    and CodeQL workflows passed at `93fe17a` (the Site workflow triggers
    only on contract-file paths, which the range's commits do not touch),
    and a full GET of `https://noisemaker.app/llms-full.txt` matched the
    `93fe17a` blob with the deployment serving `93fe17a`. Moving the
    `.mcp.json` pin past v0.5.4 stays recorded as the delivery blocker
    below.
  - 2026-11-27 — completed delivery pair: Noisemaker
    `3a432f128d59fbc59fc1f3493ba6b2dec9e04578` and Shade MCP at the
    configured immutable pin (release v0.5.4). This pass audited the
    remaining checkpoint-to-head range. The contract statements for the
    handed-on texture fields, the WebGPU `*-color` blend alias mapping,
    `count: "screen"` vertex counts, and the accepted-but-unconsumed
    `inputOverride` dimension key match current source. The queued Shade
    range's Portable version-2 reader is additive and changes no
    contract-described behavior. The vendor delivery holds release v0.7.0,
    and its four pulled subtrees are byte-identical to that release tarball.
    Verified at the published head: the four contract guard tests (13 tests
    pass), Shade `npm run typecheck` and `npm test` (567 tests pass), Shade's
    browser smoke test with `NOISEMAKER` set (all 15 checks pass, on
    Chromium's SwiftShader Vulkan ICD), and a configured-pin session (server
    0.5.4, protocol 2025-11-25, 21 tools). The worked `synth/testPattern`
    responses reproduced key-for-key, except the capture-varying benchmark
    times and a container GL performance console message. Exact-source Site
    and JavaScript workflows passed at `3a432f1`. At audit time, a full GET
    of `https://noisemaker.app/llms-full.txt` matched the `3a432f1` blob, and
    the deployment then served `3a432f1`. After this publication, the
    deployment serves the published head, and the live file matches its
    `llms-full.txt` blob. Moving the `.mcp.json` pin past v0.5.4
    stays recorded as the delivery blocker below.
  - 2026-11-26 — candidate pair: Noisemaker
    `740601018edb867c564c77aab3d157fa719dea53` (the engine source this
    contract pins is unchanged) and Shade MCP at the configured immutable
    pin (release v0.5.4; the pin's SHA is recorded in the completion
    evidence, not here). Audited the queued Shade range `d3d898e..c856db5`
    against the pin: three commits add `getProgramSeed`, `setProgramSeed`,
    and `reseedProgram`, `runDslProgram` now awaits each render call, so a
    scene program advances its frames instead of failing with
    `Renderer did not advance at frame 1`, and the release commit bumps the
    package version to 0.6.0. shade-mcp published v0.6.0 (tag target
    `94ecd80`). The vendor delivery moved to the v0.6.0 dist (`a0f166f`), and
    its four pulled subtrees are byte-identical to the release tarball.
    shade-mcp then published v0.7.0 (tag target `4ce50fc`, the version-2
    Portable package reader commits plus the version bump). The vendor
    delivery moved again to the v0.7.0 dist (pull-shade-mcp at `c4a57c9`), and
    its four pulled subtrees are byte-identical to the v0.7.0 release
    tarball. The version-2 reader is additive and changes no
    contract-described behavior, so no new release was required for it.
    Contract correction in `llms-full.txt`: the snapshot block's
    vendor-delivery statement named release v0.5.4, which the vendor no
    longer holds; it now names the pin's release and, separately, the
    delivered v0.7.0 vendor dist with its tag target. The delivery-pair
    guard now checks that vendor statement against its own immutable tag
    target instead of asserting that the pin's server version and the vendor
    release are the same version. The configured pin, the negotiated server
    version, the tool inventory, the `runDslProgram` statements, and the
    worked transcript stay at the v0.5.4 pin. Verified: the four contract
    guard tests (13 tests pass) and the MCP config test. Pending: exact-source
    CI and live readback. Recorded blocker: moving the `.mcp.json` pin past
    v0.5.4 is a dependency-pin change, which needs the operator.
    Remote drift integrated: main advanced by three commits (#428) after this
    audit began — `fdcd69b` copies `outputTex`, `outputXyz`, `outputVel`, and
    `outputRgba` from an effect's configuration, `726ee22` validates those
    fields as texture names at registration and in the definition validator,
    and `78aff2a` refuses a blank handed-on name and lists the Portable
    check. Their author corrected the two stale `llms-full.txt` statements
    about the constructor and subclass rule; this audit found no further
    stale statement, and the snapshot block's Noisemaker line advances to
    `78aff2a` to cover the changed engine behavior. Main then advanced by
    five GAP-080 commits (#436) that change only the shader parity
    attestation tooling and its test; nothing they touch is
    contract-described, and a later GAP-083 commit (`29af33f`) also changes
    only that tooling and its test. Two further commits change engine
    behavior: `550eabe` makes triangle passes accept `count: "screen"` in
    both backends (the contract's `count` type already listed it), and
    `82e8061` maps the four WebGPU `*-color` blend aliases (`src-color` to
    `src` and the three siblings) before device validation — the contract's
    blend statement names the alias mapping now, and the snapshot block's
    Noisemaker line advances to `82e8061` to cover the changed engine
    behavior.
  - 2026-11-26 — completed delivery pair: Noisemaker
    `740601018edb867c564c77aab3d157fa719dea53` and Shade MCP
    `1815133b47eaa33aee11d4a677cfea2f3939cf38`. Commit `028585ec` published
    the contract corrections. Exact-source
    [Site 45841867602](https://github.com/noisefactorllc/noisemaker/actions/runs/45841867602)
    and [JavaScript 45841867726](https://github.com/noisefactorllc/noisemaker/actions/runs/45841867726)
    passed at `028585ec`. A full GET of `https://noisemaker.app/llms-full.txt`
    returned HTTP 200 and exactly matched the committed file, and
    `deployment-meta.json` serves
    `git_hash: 028585ec90ac78d717b82e6593c0c92e4eb2655c`: the earlier
    deployment lag recorded below is resolved. The checkpoint names the
    audited Noisemaker source end `740601018e` that this contract snapshot
    pins, and the publication carrying the completed entry published the
    corrections. The pin's scene-DSL defect has a released fix: shade-mcp
    published v0.6.0 (tag target `94ecd80`), which contains the awaited
    render, and automation pulled that dist into `vendor/shade-mcp/harness`.
    Moving the `.mcp.json` pin to v0.6.0 through pull-shade-mcp stays recorded
    as the delivery blocker, with the smoke skip below.
  - 2026-11-26 — candidate pair: Noisemaker (the publication carrying this
    entry, above `740601018edb867c564c77aab3d157fa719dea53`) and Shade MCP
    `1815133b47eaa33aee11d4a677cfea2f3939cf38`. Audited the Noisemaker range
    `405557c..740601018e`: storage-only passes now allocate their undeclared
    storage targets with storage usage, a recompile reuses a texture only when
    its recorded usage covers the spec's usage, and the declared storage
    texture test runs in the GPU CI job. Corrected the stale `llms-full.txt`
    texture-reuse statement to include the usage-coverage rule and moved the
    contract snapshot's Noisemaker source line to `740601018e`. Also audited
    the Shade range `d3d898e..94ecd80` against the pin: three commits add
    getProgramSeed, setProgramSeed and reseedProgram and change compile-error
    reporting, and the release commit bumped the package version to 0.6.0.
    Shade-mcp then published release v0.6.0 (tag target `94ecd80`). The
    configured pin and its recorded audit stay at v0.5.4 (`1815133b`), and
    the vendor delivery moved to the v0.6.0 dist. Verified: the
    storage texture target test on WebGL2 and WebGPU (both exit 0), the four
    contract guard tests (exit 0), Noisemaker `npm run lint` (exit 0), Shade
    `npm run typecheck` (exit 0), and Shade `npm test` (556 tests pass).
    Pending: the site deployment, the pin's scene-DSL defect, and the smoke
    skip stay recorded as delivery blockers below.
  - 2026-11-26 — qualified checks at publication `db697bb`; deployment
    pending: Noisemaker `405557cddfd6292c2f13ed3e55a674556f82ed44` (the
    audited source end this contract snapshot pins) with Shade MCP
    `1815133b47eaa33aee11d4a677cfea2f3939cf38`. Exact-source
    [Site 45817046581](https://github.com/noisefactorllc/noisemaker/actions/runs/45817046581)
    and [JavaScript 45817046635](https://github.com/noisefactorllc/noisemaker/actions/runs/45817046635)
    passed at `db697bb`. A full GET of `https://noisemaker.app/llms-full.txt`
    returned HTTP 200, but the live file matches the `405557c` revision and
    `deployment-meta.json` serves `git_hash: 405557cddfd6292c2f13ed3e55a674556f82ed44`:
    the live contract text is behind the published corrections. The
    checkpoint stays at the last qualified pair until a site deployment
    again serves the published corrections. The two delivery blockers in the
    candidate entry below stay recorded.
  - 2026-11-26 — candidate pair: Noisemaker (the publication carrying this
    entry, above `405557cddfd6292c2f13ed3e55a674556f82ed44`) and Shade MCP
    `1815133b47eaa33aee11d4a677cfea2f3939cf38`. Audited the Noisemaker range
    `24250c8c..405557c`: `405557c` fixes declared storage texture targets —
    `expand()` now maps `storageTextures` bindings into the pass virtual
    namespace the way it maps inputs and outputs, adds `storage` to a bound
    internal texture's usage, drops the empty `outputs` map of a storage-only
    pass, and the WebGL2 backend ignores an empty `outputs` map — and adds a
    storage texture target test on both backends. No shipped effect uses
    `storageTextures`. Corrected the two stale `llms-full.txt` statements: the
    graph's connection surfaces now include `storageTextures`, and a
    storage-target binding adds `storage` usage. Also audited the Shade range
    `1815133b..d3d898e` against the pin: the await fix and the smoke scene
    gate stay unreleased, and the pin and vendor stay at v0.5.4. Verified:
    Shade `npm run typecheck` (exit 0), Shade `npm test` (548 tests pass),
    Shade `npm run build` (exit 0), Shade `node scripts/browser-smoke.mjs`
    with `NOISEMAKER` set (all 15 checks, exit 0, on Chromium's SwiftShader
    Vulkan ICD), Noisemaker `npm run lint` (exit 0),
    `scripts/run-js-tests.js --skip-parity` in four shards (all pass), the
    four contract guard tests, the new storage texture target test on WebGL2
    and WebGPU (both exit 0), and a configured-pin session (server 0.5.4,
    21 tools, worked transcript matches). Pending: the pin's scene-DSL defect
    and the smoke skip stay recorded as delivery blockers needing an
    authorized Shade release and a workflow ref move; exact-source CI and
    live readback. The completed checkpoint stays unchanged until those pass.
  - 2026-11-25 — candidate pair: Noisemaker (the publication carrying this
    entry, above `24250c8c69610017b1413ccb9dc29a627663a790`) and Shade MCP
    `b4883ded01de320563330630ae364079e30fcc54`. Audited the Shade range
    `0d5042b..b4883de`: it fixes the DSL verb's frame-advance check — the verb
    now awaits the `renderer.render()` call before checking `frameCount`, so a
    scene DSL program, whose render is asynchronous, advances its frames
    instead of failing with `Renderer did not advance at frame 1` — and adds a
    scene frame-advance check to the browser smoke. The pin stays at
    `1815133b47eaa33aee11d4a677cfea2f3939cf38`; the pinned verb still fails
    scene programs, and the contract documents that behavior. The publication
    carrying this entry adds the matching statement to `llms-full.txt` and
    ships the previous publication's parity-retry record correction with a
    contract correction, as the assigned exception requires. Verified: Shade
    `npm run typecheck` (exit 0), Shade `npm run build` (exit 0), Shade
    `npm test` (548 tests pass), Shade `node scripts/browser-smoke.mjs` with
    `NOISEMAKER` set (all 15 checks, exit 0, on Chromium's SwiftShader Vulkan
    ICD), the four contract guard tests (13 tests pass), and a scene DSL
    verification session at the fixed source returning `status: ok` with a
    frame-1 capture. Pending: exact-source CI and live readback. The
    completed checkpoint stays unchanged until those pass.
  - 2026-11-25 — completed delivery pair: Noisemaker
    `24250c8c69610017b1413ccb9dc29a627663a790` and Shade MCP
    `1815133b47eaa33aee11d4a677cfea2f3939cf38`. Commit `73234d5` published
    the contract corrections. The candidate entry below records the audit,
    the local checks, and the configured-pin session. Exact-source
    [JavaScript 45674090165](https://github.com/noisefactorllc/noisemaker/actions/runs/45674090165)
    and [Site 45674090164](https://github.com/noisefactorllc/noisemaker/actions/runs/45674090164)
    passed at `73234d5`. A full GET of `https://noisemaker.app/llms-full.txt`
    returned HTTP 200 and exactly matched the committed file, SHA-256
    `4fa77b2c8c35fc3735a195842c7a9c9c787be609c0934e68084f076b7e1c0333`. The
    deployment serves `git_hash: 73234d57d4e808bea62725836aa5b26f803d9b1d`
    per `deployment-meta.json`. The checkpoint and contract snapshot now
    name this qualified pair. Shade's browser smoke test ran on this pair
    against the built Shade `0d5042b` source and passed all 14 checks,
    including a genuine WebGPU render. The parity verb's first attempt
    lost its adapter page (`OperationError`); the retry ran it and matched
    the recorded transcript (`maxDiff` 0). The recorded `renderEffectFrame`
    metrics and the five other transcript matches cover that session.
  - 2026-11-25 — candidate pair: Noisemaker
    `24250c8c69610017b1413ccb9dc29a627663a790` and Shade MCP
    `1815133b47eaa33aee11d4a677cfea2f3939cf38`. Audited the Noisemaker range
    `5d5122e..24250c8`. `9fed01d` diagnoses an argument chain that holds a
    non-effect-call entry with `S001`, and keeps a let-bound colour's r, g and
    b components when later keywords override other parameters. `587a21e` and
    `24250c8` write a `let` binding's expression arguments back as DSL, so a
    saved program with such a binding recompiles to the same plans.
    `de2e08e` makes the first frame's delta zero unless `syncTime()` set a
    reference time, and a loop wrap step `1 - previousTime + time`.
    `8911903` corrects the renderLit3d camera scale in its help text and
    shader comments; it changes no contract statement. Contract corrections
    in `llms-full.txt`: the mixed-arguments statement gains the let-merged
    index binding rule and the stored-colour rule, the read() roles statement
    gains the effect-only chain-argument rule, the parameter `S001` list
    gains the chain-argument use, the lifecycle statement gains the current
    `delta` semantics, a statement covers the let-binding round-trip, and
    the snapshot block names this pair. The Shade range `1815133..0d5042b`
    changes only `package.json` and `package-lock.json`, so the pin and the
    delivery stay. Verified: the `NM_CHANGED_FILES` selection of `node
    scripts/run-js-tests.js --skip-parity` (42 modules, exit 0), `npm run
    lint` (exit 0), `node shaders/tests/test_validator.js` (79 tests pass),
    `node shaders/tests/test-let-roundtrip.mjs` (29 tests pass),
    `node shaders/tests/test_loop_seam_steps.js` (exit 0),
    `node shaders/tests/test_pipeline.js` (exit 0), the four contract guard
    tests (13 tests pass), and the worked-example `compileGraph()` pass
    array reproduced from source. One configured-pin session on this pair
    initialized server `shade-mcp` 0.5.4 / protocol `2025-06-18`, listed
    21 tools, and ran the worked calls. `checkEffectStructure`,
    both `compileEffect` calls, `renderEffectFrame` (identical frame
    metrics), `testUniformResponsiveness` (identical uniform deltas),
    `testNoPassthrough` (`skipped` as recorded), and `benchmarkEffectFPS`
    matched the recorded transcript field for field. `testPixelParity`
    first lost its adapter page (`OperationError`); the retry ran it and
    matched the recorded transcript (`maxDiff` 0). The two `runDslProgram`
    calls returned engine errors; both verified against current source as
    current behavior, not defects. The browser smoke test on the pair is
    also not yet run. Pending: the browser smoke test, exact-source CI, and
    live readback. The completed checkpoint stays unchanged until those
    pass.
  - 2026-11-25 — completed delivery pair: Noisemaker
    `5d5122e5065608942729c3f2c289304111d549d9` and Shade MCP
    `1815133b47eaa33aee11d4a677cfea2f3939cf38`. Commit `6f6153d` published
    the contract corrections. The candidate entry below records the audit,
    the local checks, and the configured-pin session. Exact-source
    [JavaScript 45572221201](https://github.com/noisefactorllc/noisemaker/actions/runs/45572221201)
    and [Site 45572221353](https://github.com/noisefactorllc/noisemaker/actions/runs/45572221353)
    passed at `6f6153d`. A full GET of `https://noisemaker.app/llms-full.txt`
    returned HTTP 200 and exactly matched the committed file, SHA-256
    `928fc43ca83da461e52a94d7fa695eb647da7ba4b003e1da2e36bf4e0aa01ae4`. The
    checkpoint and contract snapshot now name this qualified pair.
  - 2026-11-25 — candidate pair: Noisemaker
    `5d5122e5065608942729c3f2c289304111d549d9` and Shade MCP
    `1815133b47eaa33aee11d4a677cfea2f3939cf38`. Audited the Noisemaker range
    `847698510..5d5122e`. The observed delivered range `2537747..5d5122e`
    holds both of its commits. `2537747` adds the loop-seam measurement tool
    (`scripts/loop-seam.mjs`, `scripts/lib/loop-seam.mjs`, and tests). It is
    additive and invalidates no contract statement. `5d5122e` keeps a chain
    element's `_id:` on 1.x. The parser keeps it on effect calls, inline
    starters, `read`, `read3d`, `write`, and `write3d`. The validator keeps an
    id-form string literal in the step. The unparser writes it back first
    among the keywords. The expander passes no `_id` uniform. Contract
    corrections in `llms-full.txt`: the program grammar gains the optional
    `,_id:` element on `write` and `write3d`, a statement covers the kept id
    form, the id round-trip, and the unchanged compiled graph, and the
    snapshot block names this pair. Shade range `1815133..0d5042b` changes
    only `package.json` and `package-lock.json`, so the pin and the delivery
    stay. Release `v0.5.4` still resolves to the pinned Shade source.
    `.mcp.json` and `vendor/shade-mcp/` remain unchanged over the Noisemaker
    range. Shade's parsers and knowledge carry no effect-call keyword
    statements, so the `_id:` change needs no Shade reconciliation. Verified:
    the `NM_CHANGED_FILES` selection of `node scripts/run-js-tests.js
    --skip-parity` (4 modules, exit 0), `npm run lint` (exit 0),
    `shaders/tests/test_element_ids.mjs` (14 tests, exit 0),
    `shaders/tests/test_loop_seam_steps.js` (exit 0), the worked-example
    `compileGraph()` pass array reproduced from source, Shade `npm run
    typecheck` (exit 0), and Shade `node scripts/browser-smoke.mjs` with
    `NOISEMAKER` set (all 14 checks, exit 0, on Chromium's SwiftShader Vulkan
    ICD). One configured-pin session on this pair initialized server
    `shade-mcp` 0.5.4 / protocol `2025-06-18`, listed 21 tools, and ran the
    eight worked calls without MCP `isError`. Every constant field matched the
    recorded transcript, the passthrough call returned `skipped` as recorded,
    frame metrics and benchmark times held this session's values (53.67 FPS
    against the 30 FPS target), and five responses carried the software-GL
    `console_errors` entries the freshness protocol documents. The passing
    Shade CI runs recorded in the 2026-11-24 completed entry below cover
    Shade's `npm test` at `0d5042b`. Pending: exact-source CI and live
    readback. The completed checkpoint stays unchanged until those pass.
  - 2026-11-24 — completed delivery pair: Noisemaker
    `f635c0808b555aa75c46786c2e4cd5b8620533a4` and Shade MCP
    `1815133b47eaa33aee11d4a677cfea2f3939cf38`. The immutable `.mcp.json`
    pin is that Shade source, delivered release `v0.5.4` resolves to the
    same source, and the vendored subtrees are unchanged. The audited
    Noisemaker range `847698510..f635c08` is the scene-graph campaign
    through the 1.5 release `084176b71`. The candidate entry below records
    the audit, the tests, and the configured-pin session. Independent
    review required that delivery recapture before approval plus one
    contract-statement correction (the volume-atlas declaration names),
    and both landed before approval. Shade range `1815133..0d5042b` is
    dependency-only, so the pin and the delivery stay. Exact-source
    [JavaScript 45318068416](https://github.com/noisefactorllc/noisemaker/actions/runs/45318068416)
    and [Site 45318068417](https://github.com/noisefactorllc/noisemaker/actions/runs/45318068417)
    passed at `f635c08`. Shade
    [CI 45203393772](https://github.com/noisefactorllc/shade-mcp/actions/runs/45203393772),
    [Quality 45203394080](https://github.com/noisefactorllc/shade-mcp/actions/runs/45203394080)
    and [Downstream 45203393939](https://github.com/noisefactorllc/shade-mcp/actions/runs/45203393939)
    passed at `0d5042b`. The live deployment metadata reports `f635c08`,
    and a full GET of `https://noisemaker.app/llms-full.txt` returned HTTP
    200 and exactly matched the committed file, SHA-256
    `3e74415ad2d5e833324c8569850df4ed02055bdb1334613c3aabcca7c22976f0`.
    The checkpoint and contract snapshot now name that qualified pair.
  - 2026-11-24 — candidate pair: Noisemaker
    `af8d54d29d6030a674e1d619313040eed024f6bf` and Shade MCP
    `1815133b47eaa33aee11d4a677cfea2f3939cf38`. Audited the Noisemaker range
    `847698510..af8d54d2` (the delivered trigger end `084176b7`, the 1.5
    release commit, sits inside it; the observed delivered range
    `74be4a66..084176b7` covers the same content, and the three tip commits
    touch only `docs/`, `AGENTS.md`, `test/scene-graph-ci.test.js`, and the
    downstream workflow). The range
    is the scene-graph campaign. Its own commits updated the contract's
    scene, language, and runtime sections in-band; this pass re-audited the
    scene statements against source (`compileScene()`, `SCENE_COLOR_TEXTURE`,
    `graph.sceneIR` with `graph._isScene`, `VOLUME_ATLAS_SIZE` 64 with
    `ERR_VOLUME_ATLAS_SIZE`, the 64x4096 atlas allocation) and re-ran the
    four repository contract tests, which re-check the graph shape, delivery
    pair, parity statement, and frame lifetime against source. Shade range
    `1815133..0d5042b` changes only `package.json` and `package-lock.json`,
    so the pin and the delivery stay: release `v0.5.4` still resolves to the
    pinned Shade source, and `vendor/shade-mcp/` is unchanged over the
    Noisemaker range. Verified: the `NM_CHANGED_FILES` selection of
    `node scripts/run-js-tests.js --skip-parity` (5 modules, exit 0),
    `npm run lint` (exit 0), Shade `npm run typecheck` (exit 0) and
    `npm test` (46 files, 548 tests, exit 0), and Shade
    `node scripts/browser-smoke.mjs` with `NOISEMAKER` set (all 14 checks,
    exit 0, including the genuine WebGPU render on Chromium's SwiftShader
    Vulkan ICD). The snapshot block above names this candidate pair.
    One configured-pin session on this pair initialized server `shade-mcp`
    0.5.4 / protocol `2025-06-18` with SDK 1.32.2, listed 21 tools, and ran
    the eight worked calls without MCP `isError`. All eight responses
    matched the recorded transcript on every constant field. The frame
    metrics and benchmark times hold this session's values (59.47 FPS
    against the 30 FPS target). Five responses carry a `console_errors`
    array that the recorded transcript does not have: the container's
    SwiftShader GL backend made the GL driver log its ReadPixels stall
    warning, and the tool reports page console messages in that array.
    Pending: exact-source CI
    and live readback. The completed checkpoint stays unchanged until those
    pass.
  - 2026-11-22 — completed delivery pair: Noisemaker
    `847698510fabe64b188bc7481f0b5c01a6feafaf` and Shade MCP
    `1815133b47eaa33aee11d4a677cfea2f3939cf38`. The immutable `.mcp.json`
    pin is that Shade source; delivered release `v0.5.4` resolves to the
    same source. Its selected vendor subtrees are byte-identical to the
    existing Noisemaker vendor, as established in the candidate entry below.
    The remaining Noisemaker range `478f94ea..84769851` changes only that
    pin, this ledger and the contract; it adds no runtime drift to the
    completed source audit and configured-pin capture recorded below.
    Independent review accepted the candidate with no findings.
    Exact-source [JavaScript 45100303769](https://github.com/noisefactorllc/noisemaker/actions/runs/45100303769),
    [CodeQL 45100303647](https://github.com/noisefactorllc/noisemaker/actions/runs/45100303647),
    [Site 45100303717](https://github.com/noisefactorllc/noisemaker/actions/runs/45100303717)
    and [Downstream 45100303677](https://github.com/noisefactorllc/noisemaker/actions/runs/45100303677)
    passed. The site release completed for that source; live deployment
    metadata reports it. A full GET of `https://noisemaker.app/llms-full.txt`
    returned HTTP 200 and exactly matched the committed file, SHA-256
    `bbfe34ead38b05ca62e3c6718320692087ca159b846dc32ccc138c59ee6f8628`.
    The checkpoint and contract snapshot now name that qualified candidate.
  - 2026-11-22 — candidate pair: Noisemaker
    `478f94eae7ebe34116dfc661ac52b373b884008b` and Shade MCP
    `1815133b47eaa33aee11d4a677cfea2f3939cf38`. At that candidate the
    configured `.mcp.json` still pinned the previous Shade source
    `63e53ad89dc43526335da6e947ed31667929e43b` (`v0.5.3`); the pin advanced
    to `1815133` in checkpoint commit `847698510`, which published the
    configured pin, this ledger and the contract together. Release
    `v0.5.4` resolves to `1815133`; its downloaded artifact matches SHA-256
    `5e2183af707e7197d5a5ff58e2a9d4482f357c7fb27561d140bb8b1d8c3161b2`
    and passes `scripts/check-dist-selfcontained.mjs`. Noisemaker pull run
    [45099197937](https://github.com/noisefactorllc/noisemaker/actions/runs/45099197937)
    found no vendor change: every delivered subtree equals the release bytes,
    still held by vendor commit `d4613d7dd703694b3b0dccb6cae348f2d0e8bb26`.
    Audited the complete Noisemaker range `e0d5e42a..478f94ea`: agreement and
    timing tests, height-grid and terrain proportions, landscape exposed-face
    selection, parity attestations and documentation corrections. The effect
    definitions, runtime and viewer APIs and worked test-pattern sources are
    unchanged. Independent review identified ambiguous sink-reporter failure
    accounting; the contract now states that a reporter exception adds no
    further failure. Shade range `63e53ad8..1815133` changes dependencies,
    quality/input tests and shader-craft arithmetic, extraction, bundling and
    search. Tool schemas, harness exports and configuration are unchanged.
    The contract now distinguishes emitted private helpers from public result
    IDs, documents canonical-helper validation and retains the existing tool
    result shapes. A configured-pin session on headless Chromium initialized
    `shade-mcp` 0.5.4 / protocol `2025-06-18` with SDK 1.32.2 and captured the
    worked calls, including successful WebGL2/WebGPU compilation and exact
    pixel parity. The package range installed Playwright 1.65.1; its matching
    headless browser was provisioned. No install bin links were created; a
    regular launcher forwarded to the attested installed entrypoint.
    Both-language bundle calls included private helpers and public-only IDs;
    library search excluded private helpers. The recorded responses now match
    that session. Shade's exact-source quality and CI runs
    [44990321492](https://github.com/noisefactorllc/shade-mcp/actions/runs/44990321492)
    and [44990321585](https://github.com/noisefactorllc/shade-mcp/actions/runs/44990321585)
    passed; release run
    [45099041223](https://github.com/noisefactorllc/shade-mcp/actions/runs/45099041223)
    passed. On the candidate, `node scripts/run-js-tests.js --skip-parity`,
    `npm run lint` and Shade's `NOISEMAKER` browser smoke all exited 0.
    Portable's release vendor `60ebc7012877ac6282f44ee0bb5a799a27e140f6`
    matches the full artifact and passed
    [Test 45099218419](https://github.com/noisefactorllc/portable/actions/runs/45099218419).
    The Shade release that pins this contract passed its CI and deployment
    checks, and the live service reports that release.
    Independent review accepted the pin/contract candidate with no findings.
    Exact-source Noisemaker CI and live contract readback remain pending.
    The completed checkpoint above remains unchanged until those pass.
  - 2026-11-18 — audited the Noisemaker range
    `db2173e3..e0d5e42aeaacccb70281467ba8e84e693fd93b93` (trigger range
    `b631fc2c..e0d5e42`, earlier start `8902e695`, already recorded above).
    Substantive runtime change: `b631fc2c` keeps the running
    program when a recompiled shader is rejected — `CanvasRenderer` now builds
    the candidate with `compileGraphFor()`, compiles its shaders with
    `compilePrograms(graph)`, and only then swaps with `swapGraph()`; a failed
    program compile restores the programs the backend held
    (`Pipeline.restorePrograms()`, WebGL2 `releaseProgram()`). The contract's
    runtime overview now states this candidate-before-swap path and the new
    compiler exports; `compile(source)` step 3 was stale (`compileGraph()`
    direct call) and now names `compileGraphFor()`. `e0d5e42` initializes
    the demo's tooltips (no contract surface). The range also holds this
    pass's own publication commits `901c6d2` and `3d4f5d2`, recorded in the
    entry below; the remaining commits are README/docs cleanups and pip
    dependency bumps with no contract surface. Delivery pair: Noisemaker
    `e0d5e42aeaacccb70281467ba8e84e693fd93b93` and Shade MCP
    `63e53ad89dc43526335da6e947ed31667929e43b`, which is also the
    `.mcp.json` pin; release `v0.5.3` still resolves to it, and `d4613d7`
    still delivers it to `vendor/shade-mcp/`. Shade MCP range
    `63e53ad8..d700a94` is dependency-only (`package.json`,
    `package-lock.json`), so the pin stays. Shade MCP range
    `d700a949..70750c45` is CI-only (`.github/workflows/ci.yml`: the unit
    test step gates the build), so the pin and the delivery stay. The pinned
    session captured
    initialization, `tools/list`, the version triple `shade-mcp`
    0.5.3 / protocol `2025-11-25`, and worked `compileEffect` calls for
    `synth/testPattern` returning `status ok` on WebGL2 and WebGPU; the
    browser smoke passed every available check including both WebGPU checks,
    with WebGPU on Chromium's SwiftShader Vulkan ICD because the host has no
    GPU adapter. Verified: `node scripts/run-js-tests.js --skip-parity` (exit
    0), `npm run lint` (exit 0), Shade `npm run typecheck` (exit 0) and
    `npm test` (exit 0). The snapshot block and the
    checkpoint above name this audited pair.
  - 2026-11-13 — completed delivery pair: Noisemaker
    `db2173e34223a663b08815fa32c34608ec5b4b91` and Shade MCP
    `63e53ad89dc43526335da6e947ed31667929e43b`. Audited the Noisemaker range
    `6f98d26a..db2173e3`. Its runtime changes are `cf95f49c`, which gives each
    further instance of a stateful effect in a chain its own private
    `global_` state and sizing parameter (`shaders/src/runtime/expander.js`),
    and `db2173e3`, which makes the pipeline's default `SinkManager` pass an
    isolated sink error to the failing sink's optional `onError(error)`
    (`shaders/src/runtime/pipeline.js`). The vendored `vendor/shade-mcp/`
    tree is unchanged over the range, `.mcp.json` still pins the Shade commit
    above, and release `v0.5.3` still resolves to it. Shade MCP `main` at
    `c7a69c24ad85d1a722d8827c039b87f3aee72331` differs from the pin only in
    dependency bumps to `package.json` and `package-lock.json`, so the pin
    stays. The contract now states per-instance scoping of private `global_`
    state and sizing parameters in the input, output and texture naming
    rules, adds the optional `Sink.onError` method, states the default
    manager's reporter, and names `db2173e3` in its snapshot block. A compile
    of repeated `reactionDiffusion` and `watercolor` instances produced
    `global_rd_state_chain_0`, `global_rd_state_chain_0_node_1`,
    `zoom_chain_0` and `zoom_chain_0_node_1`, and `compileGraph()` reproduced
    the worked example's pass array. A fresh `npx` installation of the
    configured pin loaded SDK `1.32.2` and initialized server `shade-mcp` /
    `0.5.3` / `2025-11-25` with 21 tools. One configured-pin session on an
    Apple silicon macOS host with headless Chromium ran all eight worked
    calls without MCP `isError`. Every response matched the recorded
    transcript except the benchmark timings, which now hold this session's
    values; parity returned `maxDiff=0` with `frames: 8` and
    `stateReset: true`. Noisemaker checks:
    `node scripts/run-js-tests.js --skip-parity` (exit 0), `npm run lint`
    (exit 0), the four `shaders/tests/test_contract_*` tests (exit 0),
    `node shaders/tests/test_stateful_instances.js` (exit 0) and
    `node --test test/mcp-config.test.js` (exit 0). Candidate publication
    `901c6d25cfcc26785366a43826a85473d4717518` passed JavaScript CI
    (`43433811701`), CodeQL (`43433810352`) and site dispatch
    (`43433811698`), and static site release `43433830177` deployed it. The
    complete served `llms-full.txt` matched its published bytes with SHA-256
    `1f3bf844cd9fd906a4a6396ea9a7a9a99631522ba3c3366dcea36f805a40c34f`.
    The checkpoint now matches the audited runtime snapshots above.
  - 2026-11-06 — completed delivery pair: Noisemaker
    `6f98d26ab84f17ba7fb154bb74252d6362736f89` and Shade MCP
    `63e53ad89dc43526335da6e947ed31667929e43b`. Audited the Noisemaker range
    `c0aa621a..6f98d26a` and the Shade MCP range `43d2b942..63e53ad8`. The
    configured immutable MCP pin in `.mcp.json` is that Shade commit. Release
    `v0.5.3` resolves to the same Shade source. Its downloaded
    `shade-mcp-dist.tar.gz` has SHA-256
    `66d61d3e5d4ecf6fb5c9524fb25dc1496dc523c9397d2da60a94d75757dab804`. The
    automatic Noisemaker import at `d4613d7d` matches the extracted release in
    all four vendored directories, and the vendored tree is unchanged through
    `6f98d26a`. A fresh `npx` installation of the configured pin built a
    `dist` byte-identical to the release, loaded SDK `1.32.2` (the lockfile
    also pins `1.32.2`), and initialized server `shade-mcp` / `0.5.3` /
    `2025-11-25` with 21 tools. Separate initializations echoed `2025-11-25`,
    `2025-06-18`, `2025-03-26`, `2024-11-05` and `2024-10-07`, and answered
    `2025-11-25` to an unlisted version. One configured-pin session ran all
    eight worked calls without MCP `isError`, on an Apple silicon macOS host
    with headless Chromium; the WebGPU adapter identity was not captured. Both
    compilers succeeded, the WebGL2 render was nonblank, parity returned
    `maxDiff=0` with `frames: 8` and `stateReset: true`, and the benchmark
    measured 60.48 FPS against a 30 FPS target. In the same session
    `runDslProgram` rendered an asymmetric `uvMap` program on WebGL2 and
    WebGPU; the two contact sheets were byte-identical, with high `uv.y` at
    the top. The Noisemaker range changed the WebGPU canvas upload (a
    caller-passed `context2d`, transparent black for a canvas without a
    context), WebGPU device-loss recovery, demo mesh paths and effect
    shaders. The Shade MCP range added the program rebuild, the fixed-frame
    parity capture with `frames` and `stateReset`, uniform reset mode, the
    `neq` gate start value and the WebGPU `runDslProgram` row flip. The
    contract now states the canvas-upload change and every Shade MCP runtime
    change; the six-frame live warmup and its `30000` ms bound are removed.
    The device-loss, mesh-path and effect-shader changes touch no contract
    statement. Shade checks ran on source exported with
    `git archive 63e53ad`: `npm ci` (exit 0; its `prepare` build passed
    `check:dist` and `check:drop`, and the built `dist` is byte-identical to
    the release), `npm run typecheck` (exit 0), `npm test` (exit 0),
    `NOISEMAKER=<noisemaker checkout> node scripts/browser-smoke.mjs` (exit 0,
    every check passed, including the genuine WebGPU DSL render and the
    WebGPU grid orientation) and
    `NOISEMAKER=<noisemaker checkout> PORTABLE=<portable source> node scripts/authored-dsl-smoke.mjs`
    (exit 0, with Portable `86c638a1`). Noisemaker checks:
    `sh scripts/test-shade-mcp` (exit 0),
    `node shaders/tests/test_contract_delivery_pair.mjs` (exit 0),
    `node --test test/mcp-config.test.js` (exit 0),
    `node scripts/run-js-tests.js --skip-parity` (exit 0), `npm run lint`
    (exit 0) and `node shaders/tests/test_texture_upload_source_context.mjs`
    (exit 0, both backends). Candidate publication
    `8902e6951c1c5915a23aa862900015c54c4d8f2d` passed JavaScript CI
    (`42299528825`), main-push analysis (`42299527879`), site dispatch
    (`42299528785`) and downstream notification (`42299528705`). The live
    deployment reported that candidate SHA, and the complete served
    `llms-full.txt` matched its published bytes with SHA-256
    `231d84165fe944b7b0b6153f68a084f4a74e5f0bad7bae65c6921f04aa733ca3`.
    The checkpoint now matches the audited runtime snapshots above.
  - 2026-11-01 — completed delivery pair: Noisemaker
    `c0aa621a53976729d9d598295701f895a68badb7` and Shade MCP
    `43d2b942cdba795c99e4a7a820570987d0b5437a`. The configured immutable
    MCP pin is that Shade commit. Release `v0.5.2` resolves to the same
    Shade source; the Noisemaker import at `c0aa621a` matches its downloaded
    release in all vendored directories. The configured Git installation
    built and initialized server `0.5.2`, protocol `2025-11-25`, with SDK
    `1.32.2`. The worked requests were recaptured in one session: WebGL2 and
    WebGPU compilation and rendering succeeded, and pixel parity returned
    zero maximum and mean difference. `testNoPassthrough` reported
    `skipped: Not a filter effect` for the generator; this is not a filter
    acceptance result. The immutable-pin and delivery/parity contract tests
    pass. The checkpoint-to-source audit corrected the stale replacement-cloning
    statement and removed an absent configuration-file citation. The prescribed
    `scripts/test-shade-mcp` consumer gate passed with its unchanged Linux
    browser driver; octaveWarp returned exact GLSL/WGSL parity. Shade's
    `browser-smoke.mjs` and `authored-dsl-smoke.mjs` passed against this pair,
    including genuine WebGPU rendering. A separate NVIDIA OpenGL override
    experiment failed octaveWarp parity with maximum difference 233; its
    WebGPU adapter identity was not captured, and this pass makes no claim
    of cross-driver octaveWarp parity. Candidate validation also includes
    `node scripts/run-js-tests.js --skip-parity` and the repository ESLint
    targets; both passed. Candidate publication
    `f9176fa8c309d565bb58d506920ca2b8d8b92cc7` passed JavaScript CI
    (`41274838925`), main-push analysis (`41274838920`), site dispatch
    (`41274838931`) and downstream notification (`41274838945`). The live
    deployment reported that candidate SHA, and the complete served
    `llms-full.txt` matched its published bytes with SHA-256
    `77d1df94a1189aa070e294cc31bbfac21261d69f7807c5a904440df082cf4aec`.
    The checkpoint now matches the audited runtime snapshots above.
  - 2026-10-15 — completed delivery pair. Audited the
    complete Noisemaker range `b319e794..7e6c6130` and Shade MCP range
    `f36a5f62..830603b5`. The source identities are Noisemaker
    `7e6c613079b8074a7f9b0f0f7b3c7d8d87123f17` and Shade MCP
    `830603b5bc112460eb3cf0b22f28e7dd51f84895`. The configured MCP pin
    in `.mcp.json` is `830603b5bc112460eb3cf0b22f28e7dd51f84895`.
    Release `v0.4.13` points to that Shade source. Its downloaded
    `shade-mcp-dist.tar.gz` has SHA-256
    `e4b3069409fd62da96a0ca74f33d0861de4d5e21b424afb9ff120a0c5f067ffe`.
    The automatic Noisemaker import at `05793839` matches the extracted
    release in all four vendored directories. The Noisemaker range retired
    parameter aliases, corrected shader tile behavior, and updated both
    delivery paths. Shade corrected DSL exemplars and enabled WebGPU browser
    capability for `testPixelParity`. The contract now states this parity
    launch behavior and records the current configured-pin worked session.
    Shade build, typecheck, 345 unit tests, standalone-drop check, and real
    Noisemaker viewer smoke passed, including a WebGPU DSL render. Shade
    [quality CI](https://github.com/noisefactorllc/shade-mcp/actions/runs/38804687270),
    [release CI](https://github.com/noisefactorllc/shade-mcp/actions/runs/38805227563),
    and the Noisemaker [vendor import](https://github.com/noisefactorllc/noisemaker/actions/runs/38805451775)
    passed. Noisemaker non-parity JS tests and lint
    passed. The delivered vendor passed the WebGL2 and WebGPU render gates.
    The configured-pin MCP initialization negotiated `shade-mcp` / `0.4.13` /
    `2025-11-25` and listed 18 tools. One configured-pin session ran all eight
    worked calls. Both compilers succeeded. The
    WebGL2 render was nonblank. WebGPU parity returned `maxDiff=0` with two
    non-solid frames. The benchmark measured 60.35 FPS against a 30 FPS
    target. Noisemaker publication commit `13eb5fb6` adds this contract and
    its regression guard to the source pair. Its exact-source
    [JavaScript](https://github.com/noisefactorllc/noisemaker/actions/runs/38807353225),
    [Shaders](https://github.com/noisefactorllc/noisemaker/actions/runs/38807352540),
    [Site](https://github.com/noisefactorllc/noisemaker/actions/runs/38807352625),
    [Docs site](https://github.com/noisefactorllc/noisemaker/actions/runs/38807352608),
    [Downstream](https://github.com/noisefactorllc/noisemaker/actions/runs/38807352648),
    and [code analysis](https://github.com/noisefactorllc/noisemaker/actions/runs/38807351428)
    workflows passed. The
    site,
    docs site,
    and shader library
    release workflows passed for that commit. `noisemaker.app` and
    `docs.noisemaker.app` both serve deployment
    metadata naming `13eb5fb6`. The live `/llms-full.txt` response is HTTP
    200 and byte-identical to the published contract (SHA-256
    `19152bbcf58db3be6a5cbd15267679128d004d656626877ab1919717ba43cd33`).
    Shader library version `1.0.295` serves metadata naming `13eb5fb6`.
    Every one of its 229 manifest files returned HTTP 200 with the listed
    SHA-256 from `/1.0.295/`, `/1.0/`, and `/1/`. The complete pair is now
    delivered. This ledger-only commit advances the checkpoint to the two
    source SHAs in the contract snapshot block.
  - 2026-10-03 — completed compatibility pass: audited
    Noisemaker `5ff0445939d0238c51f0ab93a30baa238a6509ec..bed7da28c32063b5837d4050843fed60847b602a`
    and the trigger range `d143cb51..058d15dc`; Shade MCP remained at
    `8e0c80a436fbe1ead57bdde3ff3b9f605d34f342`. The changed browser
    shader is `filter/octaveWarp`: its GLSL and WGSL coordinate/seed hash
    conversion changed, and its 64x48 parity attestation was added. The
    other watched changes only correct Shade-harness provenance comments
    and regression guards. No DSL, effect definition, viewer, or tool schema
    changed, so the contract's behavior statements, traceability matrix,
    and three open gaps remain valid. The configured immutable MCP pin is
    commit `8e0c80a436fbe1ead57bdde3ff3b9f605d34f342`.
    Shade release `v0.3.1` points to that source and publishes
    `shade-mcp-dist.tar.gz` with SHA-256
    `e6a29674f356350b13c2fc009c02b5fa4e6e53d7b42aa18642028a2386cfbeb7`;
    all 34 vendored files imported at Noisemaker `10386a1e` remain unchanged.
    Noisemaker JS tests and lint passed, as did the 206-effect structure scan.
    The delivered vendor compiled and rendered octaveWarp with confirmed
    effect/backend identity on WebGL2 and WebGPU; its pixel parity had
    `maxDiff=0`. Shade typecheck, 257 tests, build/drop checks, and real viewer
    smoke (including WebGPU DSL) passed. One configured-pin MCP session
    negotiated `shade-mcp` / `0.3.1` / `2025-06-18`, listed 18 tools, and
    repeated the eight worked `synth/testPattern` calls in `llms-full.txt`;
    it also checked octaveWarp structure and compiled/rendered it on both
    backends with nonblank frames. The worked render returned 90x90 and
    warned that the requested 256x256 resolution was not honored. The
    worked benchmark reached 60.76 FPS at the measured 90x90 resolution.
  - 2026-10-03 — completed compatibility pass:
    audited both complete checkpoint ranges and the trigger ranges through
    Noisemaker source `5ff0445939d0238c51f0ab93a30baa238a6509ec` and
    Shade MCP source `8e0c80a436fbe1ead57bdde3ff3b9f605d34f342`.
    Noisemaker's degauss tile-coordinate and WGSL uniform changes are
    compatible with Shade's parser and renderer. Shade now guards in-flight
    index invalidation and confirms effect/backend/graph identity in browser
    tools, reads WebGPU pixels, reports per-uniform measurements, compares
    filter output with its consumed input, and annotates resolution mismatch.
    The immutable configured MCP pin is
    commit `8e0c80a436fbe1ead57bdde3ff3b9f605d34f342`.
    Shade release `v0.3.1` points to that source; its published tarball SHA-256
    is `e6a29674f356350b13c2fc009c02b5fa4e6e53d7b42aa18642028a2386cfbeb7`.
    The automatic Noisemaker import at `10386a1e` is byte-identical to all
    34 relevant files in that tarball; the delivered vendor and configured
    pin therefore match Shade source. Noisemaker updated only the pin,
    affected vendored-source regression guards, and the current contract.
    Local Noisemaker non-parity JS tests, lint, 206-effect structure gate,
    and delivered-vendor degauss compile/render checks on WebGL2 and WebGPU
    passed with page-confirmed effect/backend identity. Degauss parity
    matched at epsilon zero. Shade typecheck, 257 tests, build/drop checks,
    and real viewer smoke (including WebGPU DSL) passed. One configured-pin
    MCP session negotiated `shade-mcp` / `0.3.1` / `2025-06-18`, listed 18
    tools, and ran the eight worked `synth/testPattern` calls recorded in
    `llms-full.txt`: structure, both backend compiles, render, uniform
    responsiveness, expected nonfilter passthrough skip, pixel parity, and
    benchmark. A second session compiled and rendered degauss on WebGPU and
    confirmed its WebGL2 input/output difference. The worked render returned
    90x90 with a warning against the requested 256x256; the contract records
    the measured size. Shade [release CI](https://github.com/noisefactorllc/shade-mcp/actions/runs/37168527697),
    Noisemaker [vendor CI](https://github.com/noisefactorllc/noisemaker/actions/runs/37168601034),
    [Shaders CI](https://github.com/noisefactorllc/noisemaker/actions/runs/37168613116),
    Portable [CI](https://github.com/noisefactorllc/portable/actions/runs/37168610169),
    and the Shade deployment
    passed. The final Noisemaker commit's CI and noisemaker.app delivery are
    checked separately after publication. The contract removes resolved
    GAP-010, GAP-011, GAP-012, GAP-019, GAP-021, GAP-024, and GAP-029;
    GAP-015, GAP-017, and GAP-020 remain open.
  - 2026-10-03 — delivery-blocked compatibility pass:
    audited noisemaker `e9a357401f281405b5bf46e324238a3e160f1cd9..378c8bf80e5f61efeeaa479b0187ef92a242ff03`
    and shade-mcp `6a7e2540b211efd2bd2f5be40aa8c2f1c0b0476d..0d7c071a0cd03adece1e5c3b7e19e15de3db30b8`.
    The Noisemaker changes include own-choice validation, uniform aliases,
    renderer registration, and reseed-only UI metadata; Shade's newer browser
    tools bind requested effect, backend, and resolution to the rendered page
    and repair WebGPU readback. The tested source pair is noisemaker `378c8bf8`
    and shade-mcp `0d7c071`; Shade's lifecycle-test mock isolation was the
    only edit needed in this pass. Noisemaker JS tests (`--skip-parity`), lint,
    and both 206-effect structure gates passed; Shade typecheck, 255 tests,
    build/drop checks, and the real viewer smoke (including WebGPU rendering)
    passed. Shade [CI](https://github.com/noisefactorllc/shade-mcp/actions/runs/37113955254)
    and [browser quality](https://github.com/noisefactorllc/shade-mcp/actions/runs/37113955256)
    passed at `0d7c071`. The configured MCP pin remains
    commit `6a7e2540b211efd2bd2f5be40aa8c2f1c0b0476d`:
    one fresh session negotiated `shade-mcp` / `0.3.0` / `2025-06-18`, listed
    18 tools, and compiled `synth/cell` on WebGL2. The vendored
    `vendor/shade-mcp/` subtrees are byte-identical to the `v0.3.0` release
    asset (tarball SHA-256 `f8c88ab90c297e1422663e527fb7ef9ec4528de2f8285dfcc0e23bafc57b89ea`),
    whose source is `6a7e254`. Shade source `0d7c071` has package version
    `0.3.1` but no `v0.3.1` release; the newer source is therefore absent from
    both configured and vendored delivery. The `llms-full.txt` source snapshots
    and this section's checkpoints remain at the last completed pair pending
    release, vendor refresh, immutable pin update, and delivery qualification.
  - 2026-10-02 — compatibility pass auditing noisemaker
    `e9a357401f281405b5bf46e324238a3e160f1cd9..1fd893483c83f7602416cf8e9c48c9605a8f202c`
    and shade-mcp `6a7e2540b211efd2bd2f5be40aa8c2f1c0b0476d..bdf186638b26fad4811b7d21aec25b3571f15040`
    (both ranges diffed from the local checkouts against this
    checkpoint rather than trusted). The noisemaker range's watched-roots drift
    is empty — its commits are this ledger's and the gap register's own
    documentation (`f8d5940`..`1fd8934`, including the register's rework into
    the "Upstream Shade MCP defects" list mapping the ten former gap ids onto
    shade-mcp issues 27-35). The shade range is five commits: `bc4a7fa`
    (testUniformResponsiveness now reports overall `ok` only when every tested
    uniform affected output, `error`/`skipped` otherwise, with measured
    per-uniform default/test values and luma/max-channel deltas against the
    stated 0.002 threshold — the upstream fix for issues #27, the source of the
    former GAP-010/011), `2d85160` (regression-test isolation only),
    `76d8d79` (version bump 0.3.1), `1aea08a` (renderEffectFrame,
    testUniformResponsiveness and testNoPassthrough read pixels through the
    backend's async `readPixels(textureId)` with Float32 conversion and
    WebGPU row flip when there is no GL context, instead of failing — the
    upstream fix for issue #28, the source of the former GAP-012), and
    `987b14d` (the three verbs drain `queue.onSubmittedWorkDone()` before
    reading the surface and missing-renderer errors now name the pipeline
    backend instead of `unknown`). One further commit, `bdf1866`, is the
    dependabot npm-minor-major dependency bump alone (`package.json` +
    `package-lock.json`, no source change); the battery below was re-run at
    `bdf1866`. None of this is delivered: `git
    ls-remote --tags` shows the newest tag is still `v0.3.0` =
    `6a7e2540b211efd2bd2f5be40aa8c2f1c0b0476d` (no `v0.3.1` tag or release
    exists — corroborated by an independent unauthenticated GitHub API lookup:
    `refs/tags/v0.3.1` returns 404, the releases list ends at `v0.3.0`, and
    `releases/latest` reports `tag_name v0.3.0`; receipt
    `shade-tags-public-api.txt`), the `.mcp.json` pin is unchanged,
    and the vendored `vendor/shade-mcp/` bundle therefore still matches the
    `v0.3.0` release — so no vendored module, tool schema, or public result
    shape changed for the delivered pair, and `llms-full.txt` stays accurate
    for it. Four identities of this pass: noisemaker source `1fd8934`, shade
    source `bdf1866`, MCP pin `6a7e2540b211efd2bd2f5be40aa8c2f1c0b0476d`
    (= release `v0.3.0`), vendor delivery `v0.3.0` (unchanged). No integration
    code change was required on either side: noisemaker's harness mirrors and
    wrappers (`uniform-status.js` aggregate over the unchanged
    `tested_uniforms` strings, `frame-readback.js` wrapper path, and the
    additive `backend` field on error results) remain valid at the delivered
    pin. The audited shade refactor is reconciled in this repository's own
    test guard: `shaders/tests/test_passthrough_input.js` pinned the vendored
    `testNoPassthrough`'s literal `renderer.render(0)`/`renderer.render(1)`
    calls, and `987b14d`'s verb renders inside a `readFrame(t)` helper; the
    guard now accepts both eras while still requiring two distinct compared
    render times, so the vendor refresh that delivers the issue-#28 fix does
    not turn the suite red. Both checkpoints and
    the contract snapshot block remain unchanged at noisemaker `e9a3574` /
    shade-mcp `6a7e254`: the `v0.3.1` release (tag push), the `pull-shade-mcp`
    vendor refresh, and the `.mcp.json` pin bump are operator-authorized
    publication actions and stay recorded as the pending blocker. Validation
    battery on the exact pair: noisemaker non-parity JS tests
    (`node scripts/run-js-tests.js --skip-parity`, 9 suites, 213 tests, 0
    failures) and lint (exit 0); Shade typecheck (0 errors), unit tests
    (28 files / 187 tests pass) and build (`npm run build`, self-contained
    dist advertising 0.3.1) at `bdf1866`; structure check via the vendored
    harness (`npm run test:shaders:structure`, 1258 documented parameters
    across 200 effects); WebGL2 render check
    (`npm run test:shaders:render:webgl2`, exit 0, 1/1,
    `temporal_diff=0.216246`, mesh/GLSL-orientation/overlay sub-tests;
    the external-texture test's WebGPU leg skipped after backend fallback —
    not GPU qualification); WebGPU render check
    (`node shaders/tests/test-harness.js --effects synth/noise --backend
    webgpu --verbose`, 1/1 pass, `temporal_diff=0.216246`, page-confirmed
    `identity_check` `match`, backend observed `webgpu`, generation 2→4,
    `backend_switch` `match`; SwiftShader selected with `SHADE_SWIFTSHADER=1`
    and `VK_ICD_FILENAMES`/`VK_DRIVER_FILES` at the Playwright
    `chromium_headless_shell-1243` bundle's `vk_swiftshader_icd.json`); and
    Shade's real viewer smoke test (`NOISEMAKER=<this checkout> node
    scripts/browser-smoke.mjs` from the shade-mcp checkout at `bdf1866`,
    all available checks OK including the genuine WebGPU DSL render — source-
    stamped re-run against the exact candidates (noisemaker `41d1ead`, 0 dirty
    files; shade-mcp `bdf1866`, 0 dirty files; dist advertising 0.3.1 built at
    shade HEAD) with `SHADE_SWIFTSHADER=1` and `VK_ICD_FILENAMES`/
    `VK_DRIVER_FILES` at the `chromium_headless_shell-1243` bundle's
    `vk_swiftshader_icd.json`; this is software-WebGPU (SwiftShader) evidence,
    not physical-GPU qualification; the smoke run receipt). MCP
    session re-captured from one stdio session at the tested immutable pin
    `6a7e2540b211efd2bd2f5be40aa8c2f1c0b0476d`:
    server `shade-mcp` version `0.3.0`, protocol `2025-06-18` when requested,
    the 18-tool `tools/list`, and a worked timed `renderEffectFrame`
    `{effect_id: "synth/noise", time: 0.5, warmup_frames: 3}` returning
    `status ok`, WebGL2, 1024x1024, `mean_rgb`
    0.457433/0.443662/0.445664 with 1001 unique sampled colors — the same
    values as the 2026-10-01 pin capture, so the pinned verb is deterministic
    across sessions. The same session's WebGPU captures at that pin
    (`mcp-recapture-v030-webgpu.json`, driver `mcp-recapture-webgpu.mjs`,
    SwiftShader env): `runDslProgram`
    `{backend: "webgpu", dsl: "search synth\nnoise(10).write(o0)"}` returns
    `status ok`, backend observed `WebGPU`, 960x540, frame 1 `mean_rgb`
    0.416145/0.437018/0.469605 with 1000 unique sampled colors — WebGPU
    rendering works through the configured pin's batch verb; but the pinned
    `renderEffectFrame` with `backend: "webgpu"` still returns
    `{"status": "error", "backend": "unknown", "error": "Failed to read
    pixels"}` — the delivered pin's GAP-012 defect (issue #28) reproduced
    live, exactly as `llms-full.txt` states for the delivered pair. That
    failed configured-pin check is an outstanding blocker recorded here: the
    item stays pending on it until the delivered pin's `renderEffectFrame`
    passes a WebGPU render (which the unreleased `987b14d` fix provides once
    released, vendored and pinned); `shaders/tests/test_frame_readback.js` now
    source-guards the vendored verb's GL-only failure path, so the suite turns
    red exactly when a vendor refresh delivers the upstream fix and the
    wrapper's WebGPU path must be re-derived. Receipts retained in operational
    evidence: the MCP re-capture outputs for the delivered v0.3.0 pin and its
    WebGPU leg,
    `mcp-recapture.mjs`, `mcp-recapture-webgpu.mjs`, test and smoke logs).
  - 2026-10-01 — delivery reconciliation: Shade MCP `v0.3.0` =
    `6a7e2540b211efd2bd2f5be40aa8c2f1c0b0476d` was released upstream
    (`6a7e254`, one commit over the audited `687dbbd`: the version bump), the
    `.mcp.json` pin was bumped to it (`df62a43`), and the existing vendor
    workflow delivered the release bundle in Noisemaker `deb4b41` (recorded by
    the operator in `f76c372`). This pass re-verified the delivery itself:
    the freshly downloaded `v0.3.0` tarball `shade-mcp-dist.tar.gz` has sha256
    `f8c88ab90c297e1422663e527fb7ef9ec4528de2f8285dfcc0e23bafc57b89ea` and the
    vendored `vendor/shade-mcp/` trees (`harness`/`ai`/`formats`/`analysis`)
    are byte-identical to it;
    the immutable pin in `.mcp.json` selects exactly the released source
    commit. Both checkpoints and the contract snapshot block now advance
    together to noisemaker `e9a3574` / shade-mcp `6a7e254`: GAP-014's row is
    deleted with every reference (the timed-capture hang and the pinned
    time-0 redraw are fixed in the delivered verb — verified live at the pin:
    `renderEffectFrame {time: 0.5, warmup_frames: 3}` returns `status ok`,
    WebGL2, `mean_rgb` 0.457433/0.443662/0.445664 with 1001 unique sampled
    colors, byte-identical to this viewer's deterministic per-time frame
    recorded in the 2026-09-29 entry, so the redraw honors the requested
    time); the `runDslProgram` section now documents the delivered batch verb
    (fresh blank page, `SHADE_DSL_RENDERER_MODULE`/`SHADE_DSL_ASSETS_BASE`/
    `SHADE_DSL_USE_BUNDLES`, `effects` Portable package selection, per-capture
    full `ImageMetrics`, PNG contact sheet as MCP `image` content, live
    re-capture `status ok` on WebGL2 with `surfaces ["o7"]`, frames
    `[1,120,600]`, grid 1014x212, `content` types `["text","image"]`, and
    `frame.image_uri` always null); the timed/untimed `renderEffectFrame`
    capture semantics and the MCP image transport (`toolResult()` appends
    `image` blocks after the JSON text block; the `isError` rule unchanged
    from `98253a8c`) are documented; GAP-020/021/024/029 rows were
    re-verified against the delivered release (`src/tools/tool-result.ts`
    unchanged since `98253a8c`; `src/knowledge/shared-instances.ts` unchanged
    since `d6b8ab0`; the GL-only readback and the unconfirmed
    viewport-vs-canvas dimension handling unchanged in the released
    `render.ts`); the open-gap count is corrected to 10; the matrix cell and
    worked-instance audit were extended; and the register count sentence,
    snapshot block, and this checkpoint were advanced together. The released
    delta over the previously audited shade-mcp `687dbbd` is only the version
    bump (`git diff 687dbbd..6a7e254`: package.json/package-lock.json), and
    Noisemaker's watched-roots drift since `cb22a05` is only the inert
    favicon-link commit `e9a3574` (demo/shaders/index.html + index.html icon
    link, plus the vendor/pin/docs delivery commits). Validation battery on
    the exact delivered pair: noisemaker non-parity JS tests
    (`node scripts/run-js-tests.js --skip-parity`, 9 suites, 213 tests, 0
    failures) and lint (exit 0); Shade typecheck (0 errors), unit tests (26
    files / 175 tests pass), and build (`npm run build`, self-contained dist
    advertising 0.3.0) at `6a7e254`; structure check via the delivered vendored
    harness (`npm run test:shaders:structure`, 1258 documented parameters
    across 200 effects); WebGL2 render check
    (`npm run test:shaders:render:webgl2`, exit 0, 1/1 plus the
    mesh/GLSL-orientation/overlay/external-texture sub-tests); WebGPU render
    check (`node shaders/tests/test-harness.js --effects synth/noise --backend
    webgpu --verbose`, 1/1 pass, `temporal_diff=0.216246`, page-confirmed
    `identity_check` `match`, backend observed `webgpu`, generation 2→4,
    `backend_switch` `match`; SwiftShader selected with `SHADE_SWIFTSHADER=1`
    and `VK_DRIVER_FILES` at the Playwright `chromium_headless_shell-1243`
    bundle's `vk_swiftshader_icd.json`); and Shade's real viewer smoke test
    (`NOISEMAKER=<this checkout> node scripts/browser-smoke.mjs` from the
    shade-mcp checkout at `6a7e254`, all available checks OK through the
    genuine WebGPU DSL render and the virtual-route cleanup). Re-captured MCP
    initialization (server `shade-mcp` version `0.3.0`, protocol `2025-06-18`
    when requested, `2024-11-05` for the legacy client used in the session
    captures), the 18-tool `tools/list`, `listEffects` (210 effects), worked
    `analyzeEffect`/`checkEffectStructure` (`synth/noise`: lossy projection;
    `status ok`, passCount 1), the delivered `runDslProgram` batch call, and
    the timed `renderEffectFrame` call from stdio sessions at the tested
    immutable pin `6a7e2540b211efd2bd2f5be40aa8c2f1c0b0476d`; the receipts
    are retained in operational evidence (the per-run logs, capture outputs,
    and the vendor check).
  - 2026-10-01 — Noise Factor AI delivery: Shade MCP `v0.3.0` is released
    from `6a7e2540b211efd2bd2f5be40aa8c2f1c0b0476d`; exact-source
    [quality CI](https://github.com/noisefactorllc/shade-mcp/actions/runs/36887002676)
    and [release](https://github.com/noisefactorllc/shade-mcp/actions/runs/36887422465)
    passed. The immutable `.mcp.json` pin now selects that source. The existing
    vendor workflow delivered it in Noisemaker `deb4b413823d1ba79332337b29d53574f1b62e18`;
    its [shader/GPU CI](https://github.com/noisefactorllc/noisemaker/actions/runs/36887657630)
    passed. All 34 vendored files match the release asset (SHA-256
    `f8c88ab90c297e1422663e527fb7ef9ec4528de2f8285dfcc0e23bafc57b89ea`).
    Noisemaker source at `df62a434` passed non-parity JS, lint, structure,
    WebGL2 rendering and page-confirmed WebGPU noise rendering. The separate
    external-texture test skipped its WebGPU leg after fallback; it is not GPU
    qualification. The configured Git pin negotiated `shade-mcp` / `0.3.0` /
    `2025-06-18`, listed 18 tools, and completed timed captures with distinct
    time-0/time-0.5/live images plus WebGL2/WebGPU DSL grids. The downloaded
    release also passed built-in and two-effect authored browser smokes on both
    hardware backends. Delivery is established; the shared checkpoint remains
    `73c15be` / `00340b1` pending reconciliation of the contract's batch schemas,
    MCP image transport, timed-render guidance, matrix and GAP-014/020/024/029.
    GAP-012's direct effect-render WebGPU readback and the other browser verbs'
    identity limitations remain open. This delivery does not advance the
    `llms-full.txt` snapshots or certify those remaining paths.
  - 2026-10-01 — compatibility pass auditing noisemaker
    `e24c844f8dada85551ab084f41db8944fbc176c8..cb22a05eff9afed99fcf22a482b944c26f43e814`
    and shade-mcp `79c2e011a2a8088bf88462aae93ea7e2e135de10..687dbbd7d37a1220067ef08dacc350abfe62ebd5`
    (both trigger ranges were diffed from the
    local checkouts against this checkpoint rather than trusted. Noisemaker's forced start
    `e24c844` is a linear ancestor: its watched-root commits `dd4606e`/`a0e9bbf`/`e24c844`
    (GAP-007) and `ed47815` (GAP-010), the ledger's own documentation commits through
    `f5ca07c`, and the Portable-registration source step `cb22a05` are already audited in the
    entries above; since `cb22a05` the watched-roots drift is empty — only the dependabot
    brace-expansion bump `1b088ad`, outside the watched roots. shade-mcp's range extends the
    already-audited paired candidate `c641503` by one commit, `687dbbd`, which touches only
    `scripts/authored-dsl-smoke.mjs` — not a vendored module, tool schema, result shape,
    exported harness surface, or release artifact — so no integration-code change or new
    regression was required on either side; no public tool schema or result shape changed.
    `llms-full.txt`'s `runDslProgram` pending-delivery note was refreshed to the extended
    unreleased range and now records `c641503`'s optional `effects` input (Portable package
    selection, at most 16, registered live through `registerPortableEffect`, matching the
    `cb22a05` renderer registration audited above). Delivery remains the blocker exactly as
    recorded for the prior entries: the newest Shade release is still `v0.2.3` =
    `cbcab33363851016f65391fbb9ef71d66729c07f` (`git ls-remote --tags`, receipt
    the tag receipt), the `.mcp.json` pin is unchanged, and the vendored
    `vendor/shade-mcp/` bundle was re-verified byte-identical to the freshly downloaded
    `v0.2.3` tarball `shade-mcp-dist.tar.gz` (sha256
    `4256ea5c695f15b3eec292f599a1ae1aada03a2628e33db8b3c9864a6b11f93f`; all four module
    trees identical, recorded per-tree). The batch verb, `c641503`'s
    Portable effects input, and `687dbbd`'s smoke-script hardening all wait on an
    operator-authorized Shade release, the existing `pull-shade-mcp` vendor refresh, and the
    `.mcp.json` pin bump. Both checkpoints and the contract snapshot block remain unchanged
    at noisemaker `73c15be` / shade-mcp `00340b1`. Validation battery on the exact pair:
    noisemaker non-parity JS tests (`node scripts/run-js-tests.js --skip-parity`, 9 suites,
    213 tests, 0 failures, including the `cb22a05` portable-registration suite) and lint
    (exit 0); Shade typecheck (0 errors), unit tests (26 files / 175 tests pass), and build
    (`npm run build`, self-contained dist advertising 0.2.3); structure check via the
    vendored harness (`npm run test:shaders:structure`, 1258 documented parameters across
    200 effects); WebGL2 render check (`npm run test:shaders:render:webgl2`, exit 0, 1/1,
    `temporal_diff=0.216246`, mesh/GLSL-orientation/overlay/external-texture sub-tests
    pass); WebGPU render check (`node shaders/tests/test-harness.js --effects synth/noise
    --backend webgpu --verbose`, 1/1 pass, `temporal_diff=0.216246`, page-confirmed
    `identity_check` `match`, backend observed `webgpu`, generation 2→4, `backend_switch`
    `match`; SwiftShader selected via `SHADE_SWIFTSHADER=1` and `VK_DRIVER_FILES` at the
    Playwright `chromium_headless_shell-1243` bundle's `vk_swiftshader_icd.json` — this
    container's Vulkan loader 1.4.360 ignores the legacy `VK_ICD_FILENAMES` variable, and
    without `VK_DRIVER_FILES` the SwANGLE init fails with `VK_KHR_surface` unsupported);
    and Shade's real viewer smoke test (`NOISEMAKER=<this checkout> node
    scripts/browser-smoke.mjs` from the shade-mcp checkout at `687dbbd`, all 14 checks OK:
    `compileEffect`, `renderEffectFrame`, the DSL grid, invalid-DSL cleanup,
    defaults-after-failure, concurrency isolation, `setContent` module import, contact-sheet
    pixels, swallowed-renderer-error and backend-fallback detection, isolated secure
    loopback DSL page, a genuine WebGPU DSL render, and the virtual-route cleanup).
    Re-captured MCP initialization (server `shade-mcp` version `0.2.3`, protocol
    `2024-11-05`), the 18-tool `tools/list`, and the worked untimed `runDslProgram`
    (`search synth`/`read(o0).write(o7)`/`render(o7)`) from one stdio session at the
    immutable pin `cbcab33363851016f65391fbb9ef71d66729c07f`: `status ok`, the pin's old
    one-frame shape with `frame.image_uri: null`, keys `backend`/`console_errors`/`frame`/
    `metrics`/`status`, WebGL2, `mean_rgb` 0.232998/0.407600/0.448649, 929 unique sampled
    colors — the pin's documented live-frame read, nondeterministic with the capture moment.
    Run evidence is retained in operational evidence (the test, lint, typecheck,
    shade test and build, structure, WebGL2 and WebGPU render, and browser
    smoke logs, the pin capture outputs and scripts, and the vendor check).
  - 2026-10-01 — Noise Factor AI authored-effect source step, above Noisemaker
    `b30d506f` and Shade MCP `79c2e01`. The publication carrying this entry adds
    `CanvasRenderer.registerPortableEffect` for initial registration of loaded
    Portable definitions in a fresh JavaScript realm. It retains `Effect`
    lifecycle identity, render metadata, aliases and enum behavior; protects
    bare built-in names; rejects duplicate names, malformed registration inputs,
    and prototype-control keys. Shade's paired candidate adds explicit package
    selection to its fresh DSL batch renderer. Local registration regressions,
    prescribed non-parity JS, shader language/runtime, lint, Shade typecheck,
    175 unit tests and build passed. Real MCP browser checks covered two authored
    effects on WebGL2 and genuine WebGPU, filter contribution, repeatable frames,
    flat effect layout, isolated calls and malformed/missing shader failures;
    the existing built-in browser smoke also passed. These are source checks,
    not delivery qualification. Exact published-source CI, the released renderer,
    a Shade release, immutable MCP pin and vendored harness reconciliation remain
    pending. The last completed checkpoint and contract snapshot stay unchanged.
  - 2026-10-01 — compatibility pass auditing noisemaker
    `4f5e0d28bdc155700393c314e9a5aafcc4da91fd..ed478159e5a31870c318be05ff755e533c754126`
    and shade-mcp `153eebd3b08c849a3fbf20d43527ae48a9dff746..79c2e011a2a8088bf88462aae93ea7e2e135de10`
    (both trigger ranges were
    diffed from the local checkouts against this checkpoint rather than trusted —
    noisemaker's force-flagged deliveries resolve to the linear watched-root
    drift `c2a19c7`→`dd4606e`→`a0e9bbf`→`e24c844` (GAP-007) and
    `e105344`→`16c1997`→`ed47815` (GAP-010), plus this ledger/contract's own
    documentation commits through `89523ee`; shade-mcp's range is the two
    commits `7b7f6cb`, `79c2e01`, linear). Noisemaker→Shade: the GAP-007 and
    GAP-010 statements that those commits added to `llms-full.txt` (the
    `DiagnosticCollector` codes and their queryable `backend.diagnostics` /
    `pipeline.diagnostics` records, the `'input'`/`'resolution'`
    recognized-dimension exception whose absence had made `dd4606e`'s fallback
    diagnostic flag `filter/grade`'s legitimate `'input'` keyword and fail the
    CI GPU parity battery, and the mirrored `resolveUniformGateStatus()`
    harness gate) were re-verified statement-by-statement against the live
    source (`shaders/src/runtime/backends/diagnostics.js`, `webgl2.js`,
    `webgpu.js`, `pipeline.js`, `shaders/tests/uniform-status.js`,
    `test-harness.js`). Shade's parsers, analysis, knowledge, and browser
    tools reference none of the new surfaces (grep of Shade `src/` and
    `scripts/` for `backend.diagnostics`/`DiagnosticCollector`/
    `resolveDimension`/`uniform-status`: zero relevant hits — Shade's browser
    wrappers keep consuming the unchanged thrown legacy `ShaderDiagnostic`
    surface, whose `code`/`detail` fields dd4606e preserved), so no
    integration-code change or new Shade regression was required and no
    delivered tool schema or result shape changed. Shade→Noisemaker: upstream
    `7b7f6cb`/`79c2e01` reshape `runDslProgram` into a fresh-blank-page
    per-surface batch grid verb with three new `SHADE_DSL_*` config keys whose
    defaults resolve under `SHADE_VIEWER_ROOT` (verified compatible with this
    checkout's repository root and `.mcp.json`, which sets none of them), and
    widen `tool-result.ts` with optional MCP `image` content while the
    `isError`-marking rule is unchanged. Recorded in `llms-full.txt`: the
    `runDslProgram` section gained a pending-delivery note (the delivered pin's
    old one-frame shape re-verified live; the batch shape is unreleased), the
    GAP-020 row's upstream evidence was refreshed (file last logic change still
    `98253a8c`, 2026-08-10), and the register-count sentence was corrected from
    10 to the true 11 narrowed/blocked rows — the count went stale when the
    2026-09-29 pass narrowed GAP-029's row without bumping it, and closing
    GAP-007 preserved the off-by-one; this
    ledger's scope sentence now matches the register. Delivery remains the
    blocker exactly as recorded for the prior pass: the newest Shade release is
    still `v0.2.3` = `cbcab33363851016f65391fbb9ef71d66729c07f` (`git
    ls-remote --tags`; the annotated tag `a1faf90d` peels to that commit), the `.mcp.json` pin is unchanged, and
    the vendored
    `vendor/shade-mcp/` bundle was re-verified byte-identical to the freshly
    downloaded `v0.2.3` tarball `shade-mcp-dist.tar.gz` (sha256
    `4256ea5c695f15b3eec292f599a1ae1aada03a2628e33db8b3c9864a6b11f93f`; all
    four module trees identical, recorded per-tree in the same receipt) — the
    batch verb, GAP-014's upstream
    timed-render fixes, and the upstream GAP-012 leg all wait on an
    operator-authorized Shade release, the existing `pull-shade-mcp` vendor
    refresh, and the `.mcp.json` pin bump. Both checkpoints and the snapshot
    block are deliberately unchanged at noisemaker `73c15be` / shade-mcp
    `00340b1`. Validation battery on the exact pair: noisemaker non-parity JS
    tests (`node scripts/run-js-tests.js --skip-parity`, 8 suites, 206 tests,
    0 failures) and lint (exit 0, re-run at this candidate commit, recording the command, exit code, and
    candidate SHA); Shade MCP typecheck (0 errors) and unit
    tests (26 files / 174 tests pass, including the new config, dsl-batch, and
    tool-result regressions); structure check via the vendored harness (`npm
    run test:shaders:structure`, 1258 documented parameters across 200
    effects); WebGL2 render check (`npm run test:shaders:render:webgl2`,
    exit 0, all PASS including the external-texture WebGL2 leg); WebGPU render
    check (`node shaders/tests/test-harness.js --effects synth/noise --backend
    webgpu --verbose`, 1/1 pass, `temporal_diff=0.216246`, page-confirmed
    `identity_check` `match`, backend observed `webgpu`, generation 2→4,
    `backend_switch` `match`; `SHADE_SWIFTSHADER=1` with
    `VK_ICD_FILENAMES`/`VK_DRIVER_FILES` at the Playwright
    `chromium_headless_shell-1243` bundle's `vk_swiftshader_icd.json`,
    `PLAYWRIGHT_BROWSERS_PATH=<browser cache>` holding both pinned
    builds — chromium-1243 for noisemaker, chromium-1234 for shade-mcp); and
    Shade's real viewer smoke test (`NOISEMAKER=<this checkout> node
    scripts/browser-smoke.mjs` from the shade-mcp checkout at `79c2e01`, all
    14 checks OK: `compileEffect`, `renderEffectFrame`, the DSL grid with
    per-surface metrics and a verified PNG, invalid-DSL cleanup,
    defaults-after-failure, concurrency isolation, `setContent` module import,
    contact-sheet pixel content, swallowed-renderer-error and backend-fallback
    failure detection, isolated secure loopback DSL page, a genuine WebGPU DSL
    render, and the virtual-route cleanup). Re-captured MCP initialization
    (server `shade-mcp` version `0.2.3`, protocol `2024-11-05`), the 18-tool
    `tools/list`, and the worked calls from one stdio session at the immutable
    pin `cbcab33363851016f65391fbb9ef71d66729c07f`: untimed `renderEffectFrame`
    (`status ok`, WebGL2, `mean_rgb` 0.456897/0.443613/0.445983, 1013 unique
    sampled colors — the pin's documented live-frame read) and the pin's
    `runDslProgram` (`status ok`, old one-frame shape, `frame.image_uri: null`,
    keys `backend`/`console_errors`/`frame`/`metrics`/`status`). Final-acceptance
    evidence additions: exact-source CI at
    the audited noisemaker source tip `ed47815` observed via the public
    check-runs API — 16 check runs, all
    `completed` with conclusion `success` or `skipped`, including shaders.yml's
    `Shader tests` and `GPU tests` at that SHA, release.yml's `Publish release`
    and bundle/standalone builds, docs-site.yml's `Verify docs asset paths`,
    and downstream.yml's `notify` (site.yml's own check at that SHA is the
    `Dispatch static-site-release` dispatch; the `js.yml` workflow does
    not run there by design — its path filter excludes commits touching only
    `shaders/**` and `llms-full.txt`); source-SHA mapping for the local logs —
    noisemaker's `shaders/`/`js/`/`scripts/`/`test/`/
    `demo/` trees at capture time are byte-identical to `ed47815`
    (`git diff --stat ed478159..58953caa -- shaders/ js/ scripts/ test/ demo/`
    is empty; the intervening commits touch only documentation, ledgers, and
    dependency bumps) and the shade-mcp logs ran at the checkout tip
    `79c2e01` exactly; exact-commit CI at this documentation commit
    `58953caa0abb2071f0493d0021bfe2c6b5e029ac` — `Dispatch static-site-release`
    success, correctly the only check (a docs-only commit runs only the Site
    workflow, with the source CI carried at `ed47815` above); and deployment
    — `https://noisemaker.app/deployment-meta.json` serves
    `git_hash: 58953caa0abb2071f0493d0021bfe2c6b5e029ac` and the deployed
    `https://noisemaker.app/llms-full.txt` is byte-identical to this commit's
    `llms-full.txt` (sha256 `90c5883dfddb3a51…` on both), containing both of
    this pass's edits. Candidate-boundary clarifications from final acceptance:
    this job's shade-mcp candidate is unchanged published source (`79c2e01`
    entered this item as an already-published audited input, and no shade-mcp
    commit belongs to this candidate) — the delivered pin keeps the old
    one-frame `runDslProgram` semantics and the upstream batch reshape is
    recorded above as pending delivery, so no shipped behavior changed through
    this job; reversing the already-published upstream commits is outside this
    pass, and their compatibility resolution is exactly the pending-delivery
    record. Likewise the Portable CDN/viewer qualification that ships inside
    upstream `79c2e01` (`scripts/portable-browser-smoke.mjs` and the README's
    Portable configuration) is a Portable-product concern delivered in
    upstream Shade before this item; this pass validated only the local
    Noisemaker-runtime DSL path against this checkout (verified defaults, no
    `SHADE_DSL_*` overrides) and makes no Portable claim. Archived run
    evidence (the battery and pin-capture logs, the vendor check, the check-runs
    API responses, the source-SHA mapping, the deployment readbacks, the
    deployed llms-full.txt, and the tag receipt).
  - 2026-09-29 — compatibility pass auditing noisemaker
    `73c15be00d6888f4b5d2835d8e242ee9e840df45..682739066d3b74962febbdcdae85b5aa4d2e19f3`
    and shade-mcp `00340b148e109464b1a87d89ff29fc7622d384c9..07af4ffa392197748216f3a0beaebee365d44292`
    (both triggers were
    force-pushed/non-contiguous, so both ranges were diffed from the local
    checkouts against this checkpoint rather than trusting the queue ranges —
    noisemaker's observed deliveries `3e21906..a505910`, `a505910..6827390` plus
    this ledger's own `bff453e`/`8fec3d0`/`4284359` documentation commits are
    linear inside the checkpoint-to-HEAD audit; shade-mcp's
    `00340b1..ed73367..ca94cfa..07af4ffa` is linear). Noisemaker→Shade: the
    watched-roots diff is exactly `shaders/src/runtime/external-input.js` and
    `shaders/tests/test_external_input.js` — the GAP-032 fix commits
    `a505910`/`6827390` (whose own `llms-full.txt` prose updates were re-verified
    statement-by-statement against the source: registration of the
    browser-selected device and default channels, per-requirement
    `enumerateDevices()` resolution with exact-id authority and unique-name
    matching re-checked at enable and every 60 ticks, per-channel splitter
    analysis, aggregate and per-channel `rawReady` from the bipolar time-domain
    mean, uncapturable-binding warning with `min` fallback, and the register
    shrinking to 11 open gaps; that re-verification itself then surfaced one
    gap in the shipped warning claim — an already-captured device lacking the
    requested channel (or a capture freshly opened by the sync whose track
    delivered fewer channels than the graph selects) returned null from the
    channel lookup and silently evaluated to `min` with no diagnostic. Fixed
    in this pass's follow-up commit: `_syncCaptures()` now runs a post-open
    validation pass (`AudioInputManager._channelShortfall()`) that warns for
    every selected requirement — default-device, id-selected, and
    name-selected alike — whose captured device does not expose the requested
    channel, while requirements with no capture at all keep their existing
    specific warnings. Final acceptance surfaced one more hole in that pass:
    the browser-selected capture is stored under the `null` key when the
    track reports no deviceId, and the default-device branch's
    `this._deviceId` guard skipped exactly that capture — fixed by dropping
    the guard (`Map.get(null)` resolves the deviceless capture), with a
    deviceless-fixture regression (default channel 2 against a 1-channel
    deviceless capture warns, in-range channel 1 stays silent and resolves);
    red-before holds (the unpatched source fails 65/1, the patched source
    passes 66/0). Focused regression in
    `shaders/tests/test_external_input.js` (default/id/name channel-3
    requirements against 2-channel fixture captures warn, in-range channel-2
    requirements do not, the in-range channel resolves and the beyond-range
    channel does not); red-before holds (the suite fails 64/1 against the
    unpatched source, 65/0 after) — see the retained red and green run records. The affected `llms-full.txt` prose now
    includes the channel shortfall in the uncapturable-binding enumeration in
    both the parameters/globals surface and the Diagnose section. Shade's parsers, analysis, knowledge, and
    browser tools reference none of the new surfaces (grep of Shade `src/`,
    `scripts/`, and the vendored `vendor/shade-mcp/` for
    `AudioInputManager`/`getAudioInputRequirements`/`registerDefaultChannels`/
    `rawReady`/`enumerateDevices`: zero hits outside the noisemaker demo page
    itself), so no integration-code change or new Shade regression was required
    and no tool schema or result shape changed. Shade→Noisemaker: upstream
    `ed73367`/`ca94cfa` fix the GAP-014 hang class in the upstream verb itself
    (warmup while the loop is live, warmup waits bounded at `session.timeoutMs`
    with a diagnostic, unpause in a `finally`) and `07af4ff` adds a pre-readback
    redraw — the audit found that redraw issued unconditionally and as a
    hardcoded `renderer.render(0)`, while noisemaker's viewer draws at the
    `render()` argument (`CanvasRenderer.render(normalizedTime)` →
    `Pipeline.render(time)` → `updateGlobalUniforms(time, …)`), so every timed
    capture drew the time-0 frame instead of the requested paused time and every
    untimed capture (historically a live-frame readback) was pinned to time 0 as
    well; corrected in the owning Shade checkout to a timed-only redraw at the
    requested time, with the regression extended to pin the redraw's time
    argument and the untimed no-redraw. Validation battery on the pair:
    Noisemaker non-parity JS tests (`node scripts/run-js-tests.js --skip-parity`,
    8 suites, 200 tests, 0 failures) and lint (exit 0), Shade MCP typecheck
    (0 errors) and unit tests (25 files / 161 tests pass, including the extended
    timed-render regression), structure check via the vendored harness
    (`npm run test:shaders:structure`, 1258 documented parameters across 200
    effects), WebGL2 render check (`npm run test:shaders:render:webgl2`, all
    pass), WebGPU render check (`node shaders/tests/test-harness.js --effects
    synth/noise --backend webgpu --verbose`, 1/1 pass, `temporal_diff=0.216246`,
    identity `match`, generation 2→4, `backend_switch` `match`; run with
    `SHADE_SWIFTSHADER=1` and `VK_ICD_FILENAMES`/`VK_DRIVER_FILES` at
    `<browser cache>/chromium_headless_shell-1243/chrome-headless-shell-linux64/vk_swiftshader_icd.json`
    — Playwright browsers reinstalled to `PLAYWRIGHT_BROWSERS_PATH=<browser cache>`
    (chromium-1243 for noisemaker, chromium-1234 for shade-mcp) and npm cache at
    `<npm cache>`), and the live browser smoke test against the corrected
    Shade build (`NOISEMAKER=<noisemaker checkout> node
    scripts/browser-smoke.mjs` from the Shade checkout, all 3 checks OK).
    Re-captured MCP initialization (server `shade-mcp` version `0.2.3`, protocol
    `2024-11-05`), 18 tools via `tools/list`, and the worked timed
    `renderEffectFrame` call from one stdio session at the immutable pin
    `cbcab33363851016f65391fbb9ef71d66729c07f` (`time: 0, warmup_frames: 0` →
    `status ok`, WebGL2, 1024×1024; the pinned verb performs no pre-readback
    redraw, so this reads the loop's last live frame and is nondeterministic
    with the capture moment — two archived runs of the identical request
    returned `mean_rgb` 0.237010/0.408313/0.446757 with 917 sampled colors
    and 0.245578/0.416137/0.453570 with 931; an earlier run returned
    0.241492/0.412125/0.449711 with 928, and one of the discarded
    pre-review captures returned values byte-identical to the corrected
    build's controlled time-0 redraw frame — an uncontrolled live-frame read
    can coincide with a time-0 render when the pause lands right after the
    pipeline restart, which is exactly why pixel values alone cannot
    attribute provenance and the archived per-session logs and drivers are
    the provenance record). The timed
    request `time: 0.5, warmup_frames: 3` at that pin produced no response
    within 240000 ms (`Error: NO RESPONSE within 240000 ms waiting for
    tools/call`) — the GAP-014 hang is live at the pin. Through the
    corrected Shade build the same request completes, and a three-way probe
    returned three distinct frames: time 0 `mean_rgb`
    0.445390/0.433124/0.469914 and time 0.5
    0.457433/0.443662/0.445664 (both reproduce byte-identically across
    runs, deterministic per requested time), and untimed
    0.446032/0.432419/0.475967 (the live loop frame; nondeterministic with
    the capture moment — an earlier probe run observed
    0.286384/0.461296/0.503775), confirming the redraw honors the requested
    time. The pre-review capture log superseded here was discarded: leaked
    environment made it run the corrected build at time 0.5, so its values
    were mislabeled as a pin capture; every capture in this entry was re-run
    with the explicit-provenance drivers archived beside the logs. Run
    evidence is retained in operational evidence:
    the pin-hang and corrected-build-probe captures, the red and green audio
    runs, the battery logs, the vendor diff, and the pin-capture scripts and
    drivers. Publication and delivery-state record: the Shade redraw
    correction is shade-mcp
    `153eebd3b08c849a3fbf20d43527ae48a9dff746`, published to main together
    with noisemaker `c4606d1194c5fb0c6a3b27bdd542d54780da3919`; exact-commit
    CI at those SHAs all succeeded (shade-mcp `quality.yml` run 36538519097,
    `downstream.yml` run 36538519252, `ci.yml` run 36538519002; noisemaker
    `site.yml` run 36538515092). Required CI at this publication's own commit
    (`4d47b3fd826288077a58a95da3597dba59007fd9`) likewise all succeeded —
    js.yml (JS tests, JS lint), shaders.yml (Shader tests, GPU tests, Bundle
    shaders, release dispatches), site.yml (Verify docs asset paths, notify,
    Dispatch static-site-release), docs-site.yml, downstream.yml, and
    release.yml (Publish release at tag `v1.0.203`, all bundle/standalone
    builds) — and the deployed artifact readback shows
    `https://noisemaker.app/deployment-meta.json` serving
    `git_hash: 4d47b3fd826288077a58a95da3597dba59007fd9` (`date` 1790672256).
    Earlier readbacks in this entry's history: the deployment served
    `git_hash: c4606d1194c5fb0c6a3b27bdd542d54780da3919` between that
    commit's publication and this one. Required CI at the
    noisemaker implementation commit `682739066d3b74962febbdcdae85b5aa4d2e19f3`
    (observed via the public check-runs API in this follow-up): 16 check runs,
    all success — Shaders (Shader tests, GPU tests, Bundle shaders, Dispatch
    static-site-release ×3, Dispatch library-release),
    Release (Publish release, Build JS bundles, Build shader bundle, Build
    standalone Linux/Windows/macOS), Site (Verify docs asset paths, notify),
    plus the `auto-merge` skip; the `js.yml` workflow did not run there by
    design, its path filter (js/**, scripts/**, package files) excludes a
    commit touching only `shaders/**` and `llms-full.txt`. Delivery is the
    open blocker: the newest
    Shade release remains `v0.2.3` = `cbcab33363851016f65391fbb9ef71d66729c07f`
    (`git ls-remote --tags`), so the `.mcp.json` pin, the vendored
    `vendor/shade-mcp/` bundle (re-verified this pass against the freshly
    downloaded `v0.2.3` tarball `shade-mcp-dist.tar.gz`, sha256
    `4256ea5c695f15b3eec292f599a1ae1aada03a2628e33db8b3c9864a6b11f93f`: the four
    vendored module trees `ai`/`analysis`/`formats`/`harness` are byte-identical;
    last vendor change `fa83eea`, 2026-09-25), and GAP-014's upstream-fixed
    status all wait on an operator-authorized
    Shade release carrying `ed73367`/`ca94cfa`/`07af4ffa` plus the redraw
    correction, followed by the existing `pull-shade-mcp` vendor refresh and pin
    bump. `llms-full.txt` GAP-014 row and its Act prose were updated to this
    verified source state with the pending delivery stated; both checkpoints are
    deliberately unchanged (delivery pending), so the snapshot block still pins
    noisemaker `73c15be` / shade-mcp `00340b1`. Recorded observation left for the
    gap owners, not changed here: the repository harness wrapper's own timed
    capture (GAP-014's path, pre-existing) redraws `renderer.render(0)` twice
    before readback after `setPausedTime(time)`, so a nonzero requested time
    draws the time-0 frame there too; no caller currently requests a nonzero
    time through it.
    Pass completion follow-up: the entry's described ranges
    were re-diffed locally and extend exactly through noisemaker
    `4f5e0d28bdc155700393c314e9a5aafcc4da91fd` (`c4606d1`→`4d47b3f`→`4f5e0d2`,
    linear) and shade-mcp `153eebd3b08c849a3fbf20d43527ae48a9dff746`; both
    checkouts are in sync with their published mains. The validation battery
    was completed on the exact pair on a real-GPU macOS host: the full
    WebGL2 render chain exits 0 (synth/noise 1/1 with page-confirmed identity,
    `temporal_diff=0.216193`, plus the mesh first-frame, GLSL y-orientation
    `directMean=0.000`/`yFlipRatio=1.000`, overlay-recompile, and
    external-texture-upload sub-tests), the WebGPU chain exits 0 (synth/noise
    `backend=webgpu` 1/1, same `temporal_diff=0.216193`; the chain's
    external-texture sub-test self-reports its pre-existing "SKIP WebGPU:
    backend resolved to WebGL2"), and Shade's real viewer smoke test passes
    all 3 checks (`compileEffect`, `renderEffectFrame`, module import from a
    `setContent` page) against the corrected `153eebd` build with
    `NOISEMAKER` at the noisemaker checkout. Re-captured MCP initialization
    (server `shade-mcp` version `0.2.3`, protocol `2024-11-05`), the 18-tool
    `tools/list`, and the worked UNTIMED `renderEffectFrame` call from one
    stdio session at the immutable pin `cbcab33363851016f65391fbb9ef71d66729c07f`
    (`status ok`, WebGL2, 1024×1024, `mean_rgb`
    0.450318/0.438138/0.453507, 1001 unique sampled colors — the pin's
    documented live-frame read, nondeterministic with the capture moment; the
    pin's timed-path GAP-014 hang stands as recorded above and was not re-run).
    The affected TIMED path was then re-captured from two further one-session
    stdio captures on the same GPU host: through the corrected
    `153eebd` build the timed request `renderEffectFrame {time: 0.5,
    warmup_frames: 3}` completes — `status ok`, WebGL2, 1024×1024, `mean_rgb`
    0.457276/0.443470/0.445504, 1001 unique sampled colors (deterministic per
    requested time, matching the redraw-honors-requested-time behavior
    recorded above) — while the identical timed request at the immutable pin
    `cbcab33363851016f65391fbb9ef71d66729c07f` again produced no response
    within 240000 ms (`tools/call NO RESPONSE within 240000 ms`), re-running
    the recorded GAP-014 hang live at the pin this pass.
    Environment adaptations used on the run host (all temporary run
    scaffolding, uncommitted and reverted): the run sandbox allowed only a
    fixed loopback port range, so `SHADE_VIEWER_PORT` was pinned
    and four scripts' hardcoded `acquireServer(0/undefined, …)` calls were
    port-pinned for the run; sibling checkouts are isolated per run, so
    the smoke used a `git archive` copy of noisemaker `4f5e0d2`; and the run
    environment blocks the demo's CDN host, so that copy's demo page imported
    a locally vendored byte-copy of the CDN bundle (sha256
    `003a8ab98a2367b852bce423a1edc4e93829676a87b47b3f1c4a268dbe717fea`) — no
    repository file was changed for any of this. Exact-commit CI observed via
    the public check-runs API, with the full API responses retained for
    independent re-verification: at head
    `4f5e0d28bdc155700393c314e9a5aafcc4da91fd` — 22 check runs at head_sha
    `4f5e0d28bdc155700393c314e9a5aafcc4da91fd`, every one `completed` with
    conclusion `success` or `skipped` (Shaders, JS tests/lint, Release
    builds, Site, notify); at
    `153eebd3b08c849a3fbf20d43527ae48a9dff746` — 6 check runs (
    `quality`/`ci`/`browser`/
    `notify` success, two `auto-merge` skips). The re-diffed source ranges
    and their exact commit lists are retained with the audit (the
    noisemaker watched-roots drift is exactly the GAP-032 commits
    `a505910`/`6827390`/`4d47b3f`/`4f5e0d2` and their `external-input.js` +
    `test_external_input.js` files; shade-mcp `00340b1..153eebd` is the four
    warmup/redraw commits). The live deployment readback is retained:
    `https://noisemaker.app/deployment-meta.json` serving
    `git_hash: 4f5e0d28bdc155700393c314e9a5aafcc4da91fd` (date 1790673091).
    Final-record verification at this documentation commit itself: the
    Noisemaker battery was re-run green at `72b07e3` (8 suites / 200 tests /
    0 failures, lint exit 0, 1258 parameters across
    200 effects); `72b07e3` is a LEDGER.md-only commit and correctly has zero
    check runs — no workflow's path filter watches `LEDGER.md` (the same
    path-filtered behavior recorded for prior documentation-only commits,
    which ran only the Site workflow because they touched `llms-full.txt`),
    and the published source commits it documents carry the CI evidence
    above. Deployment remains at the last source commit,
    `git_hash: 4f5e0d28bdc155700393c314e9a5aafcc4da91fd` (a records-only
    commit ships no site artifact; the deployment readback for the published
    source commit stands as recorded).
    Deployment: `https://noisemaker.app/deployment-meta.json` serves
    `git_hash: 4f5e0d28bdc155700393c314e9a5aafcc4da91fd`. Delivery re-check:
    the newest Shade release is still `v0.2.3` =
    `cbcab33363851016f65391fbb9ef71d66729c07f`, so the `.mcp.json` pin, the
    vendored bundle, and GAP-014's delivered state all remain on the
    operator-authorized-release blocker recorded above; both checkpoints stay
    deliberately unchanged at noisemaker `73c15be` / shade-mcp `00340b1`
    (delivery pending), and the snapshot block is unchanged with them. The
    receipts for every battery leg are retained in operational evidence (the
    battery re-run green at this documentation commit: 8 suites / 200 tests /
    0 failures; lint exit 0; structure 1258 parameters across 200 effects;
    shade typecheck and tests: 25 files / 161 tests; the host run outputs and
    the probe receipts for the adaptations). An earlier partial test capture
    taken before that container's `npm ci` finished is superseded by
    the green rerun and kept only as the record of the failed attempt.
    `73c15be00d6888f4b5d2835d8e242ee9e840df45` / shade-mcp
    `00340b148e109464b1a87d89ff29fc7622d384c9` (selected existing GAP-029):
    the watched-root drift range `73c15be..HEAD`
    is empty (the range contains only this contract's own documentation
    advances and eslint/ruff dependency bumps outside the watched roots), so
    no behavior statement, typed grammar, validator message, catalog
    reference, viewer bridge, harness API, or delivery path changed. The pass
    narrowed the GAP-029 register row in `llms-full.txt`: the defect and its
    fix live in the Shade repository's `src/knowledge/shared-instances.ts`
    (`invalidateSharedEffectIndex()` leaves `building` intact and an in-flight
    pre-change build repopulates the cache after invalidation, so a
    list/search immediately after a library change or `generateManifest` can
    retain a pre-change index for the next five-second TTL), which noisemaker
    cannot write; nothing of the knowledge module is vendored here
    (`vendor/shade-mcp/` ships only `ai`/`analysis`/`formats`/`harness`, and
    `invalidateSharedEffectIndex` appears nowhere in `js/`, `scripts/`,
    `shaders/`, `test/`, `demo/`), so there is no repository-side surface and
    the row stays open, narrowed/blocked, with the existing retry-after-TTL
    workaround. Shade-side audit by unauthenticated remote fetch:
    `git ls-remote` puts `noisefactorllc/shade-mcp` and its
    private counterpart at `00340b1`; the content hash of
    `src/knowledge/shared-instances.ts` — git blob
    `c3081989adfbf4e568e31043c248d35d0ab74fbe`, unchanged since
    `d6b8ab017bbf682055a1872e3fd86c273c28d5fc` (2026-08-12) — is byte-identical
    at that tip, at the `.mcp.json` pin `cbcab33`, and at the newest release
    tag `v0.2.3` (which points at that pin). Recorded limitation: no
    Shade-side execution of the race itself was run in this pass — fixing it
    is a Shade-repository commit, and Shade's own 157 passing unit tests do
    not cover invalidation during an in-flight build — so the upstream
    persistence claim rests on the content-addressed blob identity above,
    re-derivable from any unauthenticated clone. Verified four identities:
    Noisemaker source `73c15be00d6888f4b5d2835d8e242ee9e840df45`, Shade MCP
    source `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/`
    unchanged in this pass's range (last vendor change `63349a7`, 2026-09-25;
    release `v0.2.3` byte-verified against the `shade-mcp-dist.tar.gz` in the
    2026-09-28 pass). Validation battery on the exact pair: noisemaker
    non-parity JS tests (`node scripts/run-js-tests.js --skip-parity`,
    0 failures) and lint (exit 0), Shade MCP typecheck (0 errors) and unit
    tests (24 files / 157 tests pass on the `00340b1` checkout), structure
    check via the vendored harness (`npm run test:shaders:structure`, 1258
    documented parameters across 200 effects), WebGL2 render check
    (`npm run test:shaders:render:webgl2`, all pass) and WebGPU render check
    (`node shaders/tests/test-harness.js --effects synth/noise --backend
    webgpu --verbose`, 1/1 pass, `temporal_diff=0.216246`, page-confirmed
    `identity_check` `match`: backend observed `webgpu`, generation 2→4,
    `backend_switch` `match`; `SHADE_SWIFTSHADER=1` with
    `VK_ICD_FILENAMES`/`VK_DRIVER_FILES` at the Playwright
    `chromium_headless_shell-1243` bundle's `vk_swiftshader_icd.json` and
    `PLAYWRIGHT_BROWSERS_PATH=<browser cache>` holding both pinned
    Playwright browser builds — chromium-1243 for noisemaker, chromium-1234
    for shade-mcp), and the live browser smoke test (`NOISEMAKER=<noisemaker
    checkout> node scripts/browser-smoke.mjs` from the Shade checkout, all 3
    checks OK: `compileEffect`, `renderEffectFrame`, module import from a
    `setContent` page). Re-captured MCP initialization (server `shade-mcp`
    version `0.2.3`, protocol `2024-11-05`), 18 tools via `tools/list`, and
    the GAP-029 verbs' worked calls from one stdio session at the tested
    immutable pin `cbcab33363851016f65391fbb9ef71d66729c07f`: `listEffects`
    returns 210 effects and `searchEffects` `query:"noise"`, `limit:3` returns
    scored hits (`classicNoisedeck/cellNoise` 96, `classicNoisedeck/noise` 96,
    `classicNoisedeck/noise3d` 96). Gap count stands at 12 (GAP-029 narrowed/
    blocked — a Shade-repository item; no newer Shade release exists). Updated
    `llms-full.txt` (GAP-029 row narrowed with the upstream evidence and the
    recorded limitation) and advanced this checkpoint together.
  - 2026-09-28 — caught up through noisemaker `73c15be00d6888f4b5d2835d8e242ee9e840df45`
    / shade-mcp `00340b148e109464b1a87d89ff29fc7622d384c9`: audited watched source
    roots across noisemaker range
    `296e0138c4744ed485b2e95de3eeb466c17629ee..73c15be00d6888f4b5d2835d8e242ee9e840df45`.
    The trigger's forced start `a912749` is the prior entry's audited range start
    (its delivery ranges `04e8582..c28e8fd`, `c28e8fdb..7aff843`, `7aff843..73c15be`
    are linear inside this checkpoint-to-HEAD audit, which also contains the prior
    entry's own checkpoint-advance commit `04e8582`), so every delivered commit is
    covered with no gap. The range is four commits: `04e8582` (the prior entry's
    documentation-only checkpoint advance), `c28e8fd` (engine fix — webgl2
    `ensureDepthBuffer()` leaves the FBO unbound after initial depth allocation;
    the mesh render path now re-binds `gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)`,
    with a focused mesh first-frame regression in
    `shaders/tests/test_mesh_first_frame.mjs`), `7aff843` (GAP-024 — every browser
    result the repository harness produces carries the additive `identity_check`
    record built by `shaders/tests/session-identity.js`, the wrapper's readiness
    poll is identity-bound, backend switches are confirmed against the page, and
    `demo/shaders/index.html` publishes `__noisemakerPipelineGeneration`;
    mismatches gate only behind `--strict-identity`), and `73c15be` (GAP-026 —
    the production pipeline invokes `onInit`/`onUpdate`/`onDestroy` via
    `Pipeline.initLifecycleEffects()`/`_invokeUpdateHooks()`/
    `_withRuntimeUniforms()` with fallback uniform semantics, regressions in
    `shaders/tests/test_lifecycle_hooks.js`; no effects, catalog, `.mcp.json`, or
    vendor changes). Shade-side audit: upstream `noisefactorllc/shade-mcp` and the
    local checkout are unchanged at `00340b1` (`git ls-remote origin main` ==
    `00340b1`; newest release still `v0.2.3` / `cbcab33363851016f65391fbb9ef71d66729c07f`).
    Shade's parsers, analysis, knowledge, and browser tools reference none of the
    new surfaces — grep of Shade `src/`/`scripts/` and the vendored
    `vendor/shade-mcp/` tree for `onInit`/`onUpdate`/`onDestroy`/`ensureDepthBuffer`/
    `initLifecycleEffects`/`session-identity`/`identity_check`/
    `__noisemakerPipelineGeneration` finds zero vendor hits (Shade's own
    `src/__tests__/session-lifecycle.test.ts` is its browser-session lifecycle,
    unrelated) — so no integration-code change or new Shade regression was
    required, and the public tool result shapes are unchanged. Contract
    re-audit found and fixed three stale statements the range's own GAP-026 row
    update left behind (llms-full.txt lines 722/826-828 still claimed no
    production caller exists, and this section's own Scope register still
    listed GAP-026 among 13 open gaps): all now describe the verified state,
    and the worked-instance audit was extended across
    `296e013..73c15be` (the range does touch engine runtime, but
    `synth/testPattern` is hook-less and byte-unchanged, and the webgl2 depth fix
    only affects mesh/depth paths it never enters). Verified four identities:
    Noisemaker source `73c15be00d6888f4b5d2835d8e242ee9e840df45`, Shade MCP source
    `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/`
    byte-identical to the release `v0.2.3` tarball (`shade-mcp-dist.tar.gz`,
    re-downloaded in this pass, sha256
    `4256ea5c695f15b3eec292f599a1ae1aada03a2628e33db8b3c9864a6b11f93f`, diffed for
    `harness/`, `ai/`, `formats/`, `analysis/`; the vendor tree last changed at
    `13a8a04`, an ancestor of this checkpoint). Validation battery on the exact
    pair: Noisemaker non-parity JS tests (`node scripts/run-js-tests.js
    --skip-parity`, 8 suites, 200 tests, 0 failures, including the GAP-024
    `test_session_identity.js` and GAP-026 `test_lifecycle_hooks.js` suites) and
    lint (`npm run lint`, exit 0), Shade MCP typecheck (`npm run typecheck`,
    0 errors) and unit tests (`npm test`, 24 files / 157 tests pass), structure
    check via the vendored harness (`npm run test:shaders:structure`, exit 0,
    1258 documented parameters across 200 effects), WebGL2 render check
    (`npm run test:shaders:render:webgl2`, 1/1 pass, `temporal_diff=0.216246`,
    `is_no_animation=false`, `is_low_variety=false`), WebGPU render check
    (`node shaders/tests/test-harness.js --effects synth/noise --backend webgpu
    --verbose`, 1/1 pass, `temporal_diff=0.216246`, page-confirmed
    `identity_check` `match`: backend observed `webgpu`, generation 2→4,
    `backend_switch` `match` — run with `SHADE_SWIFTSHADER=1` and
    `VK_ICD_FILENAMES`/`VK_DRIVER_FILES` at the Playwright Chromium bundle's
    `vk_swiftshader_icd.json`; Playwright browsers reinstalled to
    `PLAYWRIGHT_BROWSERS_PATH=<browser cache>` — chromium-1243 for
    noisemaker, chromium-1234 for shade-mcp — and npm used
    `npm_config_cache=<npm cache>`), and the live browser smoke test
    (`NOISEMAKER=<noisemaker checkout> node scripts/browser-smoke.mjs` from
    the Shade checkout, all 3 checks OK: `compileEffect`, `renderEffectFrame`,
    module import from a `setContent` page). Re-captured MCP initialization
    (server `shade-mcp` version `0.2.3`, protocol `2024-11-05`), 18 tools via
    `tools/list`, and the worked `analyzeEffect` and `checkEffectStructure` calls
    with `effect_id: "synth/noise"` from one stdio session at the tested immutable
    pin `cbcab33363851016f65391fbb9ef71d66729c07f` (`analyzeEffect` returns the
    lossy regex projection without error; `checkEffectStructure` returns
    `status: "ok"`, passCount 1, no issues). CI evidence for the published source
    commits (observed via the public GitHub check-runs API in this pass): each of
    `c28e8fd`, `7aff843`, and `73c15be` ran Shaders (Shader tests, GPU tests,
    Bundle shaders, Dispatch static-site-release and library-release),
    JS tests (JS tests, JS lint), Verify docs asset paths, notify, and Release
    (Publish release, Build JS bundles, Build shader bundle, Build standalone
    Linux/Windows/macOS) — all success; the documentation-only `04e8582` correctly
    ran only the path-filtered Site workflow (Dispatch
    static-site-release, success). Deployment:
    https://noisemaker.app/deployment-meta.json serves
    `git_hash: 73c15be00d6888f4b5d2835d8e242ee9e840df45`; the published contract
    at that deployment still pins `296e0138` in its snapshot block because this
    checkpoint-advance commit is documentation-only and not yet published. Open
    gap count stands at 12 (GAP-026 closed at `73c15be`; GAP-024 narrowed
    repository-side, the upstream Shade verbs remain Shade-repository items;
    GAP-013 stays closed on immutable pinning — no newer Shade release exists).
    Updated `llms-full.txt` (snapshot block advanced to Noisemaker
    `73c15be00d6888f4b5d2835d8e242ee9e840df45`, the stale GAP-026 narrative
    statements corrected against verified source, the worked-instance audit
    extended across `296e013..73c15be`, and the 2026-09-28 re-capture evidence)
    and advanced this checkpoint together.
  - 2026-09-27 — caught up through noisemaker `296e0138c4744ed485b2e95de3eeb466c17629ee`
    / shade-mcp `00340b1`: audited
    watched source roots across noisemaker range
    `93229933b102ba82e713402be19db57207698850..296e0138c4744ed485b2e95de3eeb466c17629ee`.
    The trigger's forced start `12b4d74` is the prior entry's audited range start
    and both observed delivery ranges (`7c5f176..a912749`, `11d7c69..296e013`) are
    linear inside this checkpoint-to-HEAD audit, so every delivered commit is
    covered with no gap. The range is four commits, all test-harness or
    documentation layer — no engine, effects, viewer, catalog, `.mcp.json`, or
    vendor changes: `7c5f176` (the prior entry's own checkpoint-advance
    documentation commit), `a912749` (GAP-019 — `shaders/tests/passthrough-input.js`
    probes TRUE input passthrough in-browser with a live write-blit positive
    control, consumed by `shaders/tests/test-harness.js` only behind the explicit
    `--passthrough-input` opt-in; regressions in `shaders/tests/test_passthrough_input.js`),
    `11d7c69` (GAP-020 — one llms-full.txt line narrowing the row to the
    Shade-repository error envelope; nothing of the tool-result wrapper is vendored
    and no noisemaker module consumes the MCP envelope), and `296e013` (GAP-021 —
    the harness `renderEffectFrame` wrapper annotates every resolution-bearing
    result with additive `requested_resolution`/`resolution_check` fields, pinned
    by `shaders/tests/frame-resolution.js` with regressions in
    `shaders/tests/test_frame_resolution.js`; mismatch gates only behind the
    explicit `--strict-resolution` opt-in; no status, frame, or metric field
    changes). Shade-side audit: upstream `noisefactorllc/shade-mcp` and the local
    checkout are unchanged at `00340b1` (`git ls-remote origin main` == `00340b1`;
    newest release still `v0.2.3` / `cbcab33363851016f65391fbb9ef71d66729c07f`).
    Shade's parsers, analysis, knowledge, and browser tools reference none of the
    new modules — grep of Shade `src/`/`scripts/` and the vendored
    `vendor/shade-mcp/` tree for `passthrough-input`/`frame-resolution` finds zero
    hits; the new surfaces are repository-internal test/harness code, and the
    GAP-019/021 upstream verbs are explicitly left as Shade-repository items per
    the rows — so no integration-code change or new Shade regression was required,
    and the public tool result shapes are unchanged (verified live: `analyzeEffect`
    still returns the lossy regex projection, `checkEffectStructure` still
    `status: "ok"`). Verified four identities: Noisemaker source
    `296e0138c4744ed485b2e95de3eeb466c17629ee`, Shade MCP source
    `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/`
    byte-identical to the release `v0.2.3` tarball (`shade-mcp-dist.tar.gz`,
    re-downloaded in this pass, sha256
    `4256ea5c695f15b3eec292f599a1ae1aada03a2628e33db8b3c9864a6b11f93f`, diffed for
    `harness/`, `ai/`, `formats/`, `analysis/`; the vendor tree last changed at
    `9d3474d`, an ancestor of this checkpoint). Validation battery on the exact
    pair: Noisemaker non-parity JS tests (`node scripts/run-js-tests.js
    --skip-parity`, 8 suites, 200 tests, 0 failures, including the GAP-019
    `test_passthrough_input.js` and GAP-021 `test_frame_resolution.js` suites) and
    lint (`npm run lint`, exit 0), Shade MCP typecheck (`npm run typecheck`,
    0 errors) and unit tests (`npm test`, 24 files / 157 tests pass), structure
    check via the vendored harness (`npm run test:shaders:structure`, exit 0,
    1258 documented parameters across 200 effects), WebGL2 render check
    (`npm run test:shaders:render:webgl2`, exit 0, `temporal_diff=0.216246`,
    `is_no_animation=false`, `is_low_variety=false`), WebGPU render check
    (`npm run test:shaders:render:webgpu`, 1/1 pass, `temporal_diff=0.216246`,
    `is_no_animation=false`, `is_low_variety=false` — run with `SHADE_SWIFTSHADER=1`
    and `VK_ICD_FILENAMES`/`VK_DRIVER_FILES` at the Playwright Chromium bundle's
    `vk_swiftshader_icd.json`; the browser cache had been pruned, so
    Playwright browsers were reinstalled to
    `PLAYWRIGHT_BROWSERS_PATH=<browser cache>` — chromium-1243 for
    noisemaker, chromium-1234 for shade-mcp), and the live browser smoke test
    (`NOISEMAKER=<noisemaker checkout> node scripts/browser-smoke.mjs` from
    the Shade checkout, all 3 checks OK: `compileEffect`, `renderEffectFrame`,
    module import from a `setContent` page). Re-captured MCP initialization (server
    `shade-mcp` version `0.2.3`, protocol `2024-11-05`), 18 tools via `tools/list`,
    and the worked `analyzeEffect` and `checkEffectStructure` calls with
    `effect_id: "synth/noise"` from one stdio session at the tested immutable pin
    `cbcab33363851016f65391fbb9ef71d66729c07f` (`analyzeEffect` returns the lossy
    regex projection without error; `checkEffectStructure` returns `status: "ok"`,
    passCount 1, no issues). CI evidence for the published commits (observed via
    the public GitHub check-runs API in this pass): each of `a912749` and `296e013`
    ran Shaders (Shader tests, GPU tests, Bundle shaders, Dispatch
    static-site-release and library-release), JS tests (JS tests, JS lint), Verify
    docs asset paths, notify, and Release (Publish release, Build JS bundles, Build
    shader bundle, Build standalone Linux/Windows/macOS) — all success; the
    documentation-only `7c5f176` and `11d7c69` correctly ran only the path-filtered
    Site workflow (Dispatch static-site-release, success). Updated
    `llms-full.txt` (snapshot block advanced to Noisemaker
    `296e0138c4744ed485b2e95de3eeb466c17629ee`, worked-instance audit extended
    across `9322993..296e013`, and the GAP-019/GAP-021 re-capture evidence) and
    advanced this checkpoint together. Open gap count stands at 13 (GAP-019 and
    GAP-021 narrowed repository-side; the upstream Shade verbs remain
    Shade-repository items, and GAP-013 stays closed on immutable pinning — no
    newer Shade release exists).
  - 2026-09-27 — caught up through noisemaker `93229933b102ba82e713402be19db57207698850`
    / shade-mcp `00340b148e109464b1a87d89ff29fc7622d384c9`: audited watched source
    roots across noisemaker range
    `12b4d74fb4f28d5f00bb1dde107fa8673814d8b9..93229933b102ba82e713402be19db57207698850`
    — linear, two commits: `8fe3cca` (documentation-only: post-publication
    deployed-contract evidence and the open-gap enumeration corrected to 13) and
    `9322993` (GAP-017 — `shaders/tests/definition-schema.js` imports each effect's
    definition live and pins with `auditSchemaLoss()`/`auditDefinitionLoss()` what
    the real vendored regex parser drops; the harness gains the informational,
    no-browser `--describe <patterns>` mode in `shaders/tests/test-harness.js`
    printing each matched effect's complete schema, the upstream projection, and
    the loss audit; regressions in `shaders/tests/test_definition_schema.js`
    registered in `scripts/run-js-tests.js`; no engine, effects, viewer, catalog,
    `.mcp.json`, or vendor changes). Shade-side audit: upstream
    `noisefactorllc/shade-mcp` and the local checkout are unchanged at `00340b1`
    (`git ls-remote origin main` == `00340b1`; newest release still `v0.2.3` /
    `cbcab33363851016f65391fbb9ef71d66729c07f`). Shade's parsers, analysis,
    knowledge, and browser tools reference none of the new modules — grep of Shade
    `src/` and the vendored `vendor/shade-mcp/` tree for
    `definition-schema`/`runDescribeMode`/`auditSchemaLoss` finds zero hits; the
    new surfaces are repository-internal test/harness code — so no
    integration-code change or new Shade regression was required, and the public
    tool result shapes are unchanged (verified live: `analyzeEffect` still returns
    the lossy regex projection, `checkEffectStructure` still `status: "ok"`).
    Verified four identities: Noisemaker source
    `93229933b102ba82e713402be19db57207698850`, Shade MCP source
    `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/`
    byte-identical to the release `v0.2.3` tarball (`shade-mcp-dist.tar.gz`,
    re-downloaded in this pass, sha256
    `4256ea5c695f15b3eec292f599a1ae1aada03a2628e33db8b3c9864a6b11f93f`, diffed for
    `harness/`, `ai/`, `formats/`, `analysis/`; the vendor tree last changed at
    `286ccf6`, an ancestor of the prior checkpoint). Validation battery on the
    exact pair: Noisemaker non-parity JS tests (`node scripts/run-js-tests.js
    --skip-parity`, 200 tests, 0 failures, including the GAP-017
    `test_definition_schema.js` suite) and lint (`npm run lint`, exit 0), Shade
    MCP typecheck (`npm run typecheck`, 0 errors) and unit tests (`npm test`,
    24 files / 157 tests pass), structure check via the vendored harness
    (`npm run test:shaders:structure`, exit 0, 1258 documented parameters across
    200 effects), WebGL2 render check (`npm run test:shaders:render:webgl2`,
    exit 0), WebGPU render check (`npm run test:shaders:render:webgpu`, 1/1 pass,
    `temporal_diff=0.216246`, `is_no_animation=false`, `is_low_variety=false` —
    run with `SHADE_SWIFTSHADER=1` and `VK_ICD_FILENAMES`/`VK_DRIVER_FILES` at the
    Playwright Chromium bundle's `vk_swiftshader_icd.json`; the
    browser cache had been pruned, so Playwright browsers were
    reinstalled to `PLAYWRIGHT_BROWSERS_PATH=<browser cache>` —
    chromium-1243 for noisemaker, chromium-1234 for shade-mcp — and the MCP
    re-capture used `npm_config_cache=<npm cache>`), and the live browser
    smoke test (`NOISEMAKER=<noisemaker checkout> node
    scripts/browser-smoke.mjs` from the Shade checkout, all 3 checks OK:
    `compileEffect`, `renderEffectFrame`, module import from a `setContent` page).
    Re-captured MCP initialization (server `shade-mcp` version `0.2.3`, protocol
    `2024-11-05`) and 18 tools via `tools/list` in one stdio session, and the
    worked `analyzeEffect` and `checkEffectStructure` calls with
    `effect_id: "synth/noise"` in a second stdio session, both at the tested
    immutable pin
    `cbcab33363851016f65391fbb9ef71d66729c07f` (`analyzeEffect` returns the lossy
    regex projection without error; `checkEffectStructure` returns `status: "ok"`,
    passCount 1, no issues). CI evidence for the published source commit
    `9322993` (observed via the GitHub check-runs API in this pass): Shaders
    (Shader tests, GPU tests, Bundle shaders, Dispatch
    static-site-release and library-release), JS tests (JS tests, JS lint),
    Verify docs asset paths, notify, and Release (Publish release, Build JS
    bundles, Build shader bundle, Build standalone Linux/Windows/macOS) — all
    success; the documentation-only commit `8fe3cca` correctly triggered only the
    Site workflow (push, success) per the repository's path-filtered workflow
    triggers. Updated `llms-full.txt` (snapshot block advanced to Noisemaker
    `93229933b102ba82e713402be19db57207698850`, worked-instance audit extended
    across `12b4d74..9322993`, and the GAP-017 re-capture evidence recording the
    `analyzeEffect` and `checkEffectStructure` worked calls) and advanced this
    checkpoint together. Open gap count stands at 13 (GAP-017 narrowed
    repository-side at `9322993`; the upstream Shade definition parser remains a
    Shade-repository item).
  - 2026-09-27 — caught up through noisemaker `12b4d74fb4f28d5f00bb1dde107fa8673814d8b9`
    / shade-mcp `00340b1`: audited
    watched source roots across noisemaker range
    `7443f6e6180300a45c5b97608459e5094504659d..12b4d74fb4f28d5f00bb1dde107fa8673814d8b9`.
    The trigger's three observed delivery ranges (`132d1bf..c2252f0`,
    `c2252f0..e73a44a`, `e73a44a..12b4d74`) are linear; `132d1bf` is the prior
    entry's documentation-only checkpoint advance, so the checkpoint-to-HEAD
    audit plus the prior entry cover every delivered commit with no gap. The
    range is three commits: `c2252f0` (GAP-015 — `shaders/tests/image-metrics.js`
    mirrors the vendored metric implementations and adds
    `auditMetricImplementationEquivalence()`, with regressions in
    `shaders/tests/test_image_metrics.js`), `e73a44a` (GAP-014 — the harness
    `renderEffectFrame` wrapper (`shaders/tests/test-harness.js`) warms up its
    frames before pausing on explicit-time requests, pinned by the mirror
    `shaders/tests/frame-warmup.js` with regressions in
    `shaders/tests/test_frame_warmup.js`), and `12b4d74` (GAP-016 engine change —
    `preflightEffect(definition, capabilities, shaders)` in
    `shaders/src/runtime/preflight.js` reports per-backend authorability,
    predicted MRT format demotions, and predicted `maxTextureSize` clamps before
    compilation; `Pipeline.preflight(capabilities?)` exposes it over the
    pipeline's own graph and `Pipeline.mrtFormatBytes()` now delegates to the
    shared `mrtFormatBytes()` so prediction and runtime stay in lockstep;
    regressions in `shaders/tests/test_preflight.js` registered in
    `npm run test:shaders:lang`). Shade-side audit: upstream
    `noisefactorllc/shade-mcp` and the local checkout are unchanged at `00340b1`
    (`git ls-remote origin main` == `00340b1`; no release newer than `v0.2.3` /
    `cbcab33363851016f65391fbb9ef71d66729c07f`). Shade's parsers, analysis,
    knowledge, and browser tools consume none of the new surfaces — grep of
    Shade `src/` and the vendored `vendor/shade-mcp/` tree finds no reference to
    `preflightEffect`, `mrtFormatBytes`, or the new test modules; the browser
    tools compute their own metrics from viewer canvas globals and never import
    the repository's harness wrappers — so no integration-code change or new
    Shade regression was required, and the public tool result shapes are
    unchanged. The `mrtFormatBytes()` delegation is behavior-preserving (the
    shared implementation is byte-for-byte the former switch). Verified four
    identities: Noisemaker source
    `12b4d74fb4f28d5f00bb1dde107fa8673814d8b9`, Shade MCP source
    `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/`
    byte-identical to the release `v0.2.3` tarball (`shade-mcp-dist.tar.gz`,
    re-downloaded in this pass, sha256 `4256ea5c695f15b3eec292f599a1ae1aada03a2628e33db8b3c9864a6b11f93f`,
    diffed for `harness/`, `ai/`, `formats/`, `analysis/`; the vendor tree is
    unchanged across the audited range). Validation battery on the exact pair:
    Noisemaker non-parity JS tests (`node scripts/run-js-tests.js --skip-parity`,
    8 suites, 200 tests, 0 failures, including the GAP-014 `test_frame_warmup.js`,
    GAP-015 `test_image_metrics.js`, and GAP-016 `test_preflight.js` suites) and
    lint (`npm run lint`, exit 0), Shade MCP typecheck (`npm run typecheck`,
    0 errors) and unit tests (`npm test`, 24 files / 157 tests pass), structure
    check via the vendored harness (`npm run test:shaders:structure`, exit 0,
    1258 documented parameters across 200 effects), WebGL2 render check
    (`npm run test:shaders:render:webgl2`, exit 0), WebGPU render check
    (`npm run test:shaders:render:webgpu`, 1/1 pass, `temporal_diff=0.216246`,
    `is_no_animation=false`, `is_low_variety=false` — run with `SHADE_SWIFTSHADER=1`
    and `VK_ICD_FILENAMES`/`VK_DRIVER_FILES` at the Playwright Chromium bundle's
    `vk_swiftshader_icd.json`), and the live browser smoke test
    (`NOISEMAKER=<noisemaker checkout> node scripts/browser-smoke.mjs` from
    the Shade checkout, all 3 checks OK: `compileEffect`, `renderEffectFrame`,
    module import from a `setContent` page). Playwright browsers were installed
    to `PLAYWRIGHT_BROWSERS_PATH=<browser cache>` (noexec `$HOME` tmpfs;
    chromium-1243 for noisemaker, chromium-1234 for shade-mcp) and the MCP
    re-capture used `npm_config_cache=<npm cache>`. Re-captured MCP
    initialization (server `shade-mcp` version `0.2.3`, protocol `2024-11-05`),
    18 tools via `tools/list`, and a worked `checkEffectStructure` call with
    `effect_id: "synth/noise"` (status `ok`, passCount 1, no issues) from one
    stdio session at the tested immutable pin
    `cbcab33363851016f65391fbb9ef71d66729c07f`. CI evidence for the published
    source commits (observed via the GitHub check-runs API in this pass): each of
    `c2252f0`, `e73a44a`, and `12b4d74` ran Shaders (Shader tests, GPU tests,
    Bundle shaders, Dispatch static-site-release and library-release),
    JS tests (JS tests, JS lint), Verify docs asset paths, notify, and Release
    (Publish release, Build JS bundles, Build shader bundle, Build standalone
    Linux/Windows/macOS) — all success. Deployment:
    https://noisemaker.app/deployment-meta.json serves
    `git_hash: 12b4d74fb4f28d5f00bb1dde107fa8673814d8b9` at the time of the audit
    (the deployment then still served this checkpoint-advance commit's
    documentation predecessor, since the checkpoint commit itself was not yet
    published). Post-publication delivery state, verified after the
    checkpoint-advance commit was pushed: https://noisemaker.app/deployment-meta.json
    serves `git_hash: ec457c2eec695427fdbf026bd5ce5db04456a151` and
    https://noisemaker.app/llms-full.txt serves the advanced contract whose
    snapshot block pins Noisemaker `12b4d74fb4f28d5f00bb1dde107fa8673814d8b9`.
    Open gap count stands at 13 (GAP-009 closed at `b35361e` and GAP-016 closed
    repository-side; GAP-014 and GAP-015 narrowed repository-side, the
    upstream Shade verbs remain Shade-repository items). Updated `llms-full.txt`
    (snapshot block, worked-instance note extended across `7443f6e..12b4d74`,
    re-capture date, open-gap enumeration corrected to the 13 register rows
    still open — GAP-009's closed row was wrongly still enumerated — and the
    post-publication deployed-contract evidence) and advanced this checkpoint together.
  - 2026-09-27 — caught up through noisemaker `7443f6e6` / shade-mcp `00340b1`:
    audited watched source roots
    across noisemaker range
    `9f85687d1bafc445dcd38e28cf5f0c6dfba562f8..7443f6e6180300a45c5b97608459e5094504659d`.
    The trigger's forced start `403c2a4` is the prior entry's source tip and
    `407eb7a` is its documentation-only checkpoint advance, so the checkpoint-to-HEAD
    audit plus the prior entry cover every delivered commit with no gap. The range
    is two commits, both confined to the repository's test-harness layer:
    `7dc0f56` (GAP-011 — `shaders/tests/uniform-deltas.js` exports
    `UNIFORM_RESPONSE_THRESHOLD` (0.002) and re-measures every testable uniform in
    the live pipeline with per-uniform `{name, default_value, test_value,
    luma_diff, max_channel_diff, responds}` deltas; the harness `--uniforms` run
    reports them and cross-checks the upstream verdicts via
    `auditUniformResponsiveness()`, informationally only, keeping the upstream
    outer-status semantics and the GAP-010 aggregate; regressions in
    `shaders/tests/test_uniform_deltas.js` registered in
    `scripts/run-js-tests.js`) and `7443f6e` (GAP-012 — the harness
    `renderEffectFrame` WebGPU path reads the render surface through the backend's
    async `readPixels(textureId)`, returning the full ImageMetrics shape plus the
    GAP-009 additive metrics, pinned by the auditable mirror
    `shaders/tests/frame-readback.js`
    (`renderSurfaceCandidateIds()`/`isValidPixelRead()`/`readRenderSurfacePixels()`)
    with regressions in `shaders/tests/test_frame_readback.js`). No engine,
    effects, viewer, catalog, `.mcp.json`, or vendor changes: `git log` over the
    watched roots shows exactly these two commits. Shade-side audit: upstream
    `noisefactorllc/shade-mcp` and the local checkout are unchanged at `00340b1`
    (`git ls-remote origin main` == `00340b1`; no release newer than `v0.2.3` /
    `cbcab33363851016f65391fbb9ef71d66729c07f`). Shade's parsers, analysis,
    knowledge, and browser tools consume none of the new modules — they are
    repository-internal (`shaders/tests/`), referenced only by
    `shaders/tests/test-harness.js` and `scripts/run-js-tests.js`, and neither the
    vendored bundle nor the Shade `src/` tree references them — so no
    integration-code change or new Shade regression was required, and the public
    tool result shapes are unchanged. Verified four identities: Noisemaker source
    `7443f6e6180300a45c5b97608459e5094504659d`, Shade MCP source
    `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/`
    byte-identical to the release `v0.2.3` tarball (`shade-mcp-dist.tar.gz`,
    re-downloaded in this pass and diffed for `harness/`, `ai/`, `formats/`,
    `analysis/`; the vendor tree is unchanged across the audited range).
    Validation battery on the exact pair: Noisemaker non-parity JS tests
    (`node scripts/run-js-tests.js --skip-parity`, 200 tests, 0 failures, including
    the GAP-011 `test_uniform_deltas.js` and GAP-012 `test_frame_readback.js`
    suites) and lint (`npm run lint`, exit 0), Shade MCP typecheck (`npm run
    typecheck`, 0 errors) and unit tests (`npm test`, 24 files / 157 tests pass),
    structure check via the vendored harness (`npm run test:shaders:structure`,
    exit 0, 1258 documented parameters across 200 effects), WebGL2 render check
    (`npm run test:shaders:render:webgl2`, 1/1 pass, `temporal_diff=0.216246`),
    WebGPU render check (`npm run test:shaders:render:webgpu`, 1/1 pass,
    `temporal_diff=0.216246` — run with `SHADE_SWIFTSHADER=1` and
    `VK_ICD_FILENAMES`/`VK_DRIVER_FILES` at the Playwright Chromium bundle's
    `vk_swiftshader_icd.json`), and the live browser smoke test
    (`NOISEMAKER=<noisemaker checkout> node scripts/browser-smoke.mjs` from
    the Shade checkout, all 3 checks OK: `compileEffect`, `renderEffectFrame`,
    module import from a `setContent` page). Playwright browsers were installed to
    `PLAYWRIGHT_BROWSERS_PATH=<browser cache>` (noexec `$HOME` tmpfs;
    chromium-1243 for noisemaker, chromium-1234 for shade-mcp) and the MCP
    re-capture used `npm_config_cache=<npm cache>`. Re-captured MCP
    initialization (server `shade-mcp` version `0.2.3`, protocol `2024-11-05`),
    18 tools via `tools/list`, and a worked `checkEffectStructure` call with
    `effect_id: "synth/noise"` (status `ok`, passCount 1, no issues) from one
    stdio session at the tested immutable pin
    `cbcab33363851016f65391fbb9ef71d66729c07f`. CI evidence for the published
    source commits: `7dc0f56` ran Shaders (36281900855: Shader tests, GPU tests,
    Bundle shaders, Dispatch static-site-release and library-release), JS
    tests (36281900856: JS tests, JS lint), Verify docs asset paths (36281900804),
    notify (36281900825), and Release (36282108985: Publish release, Build JS
    bundles, Build shader bundle, Build standalone Linux/Windows/macOS) — all
    success; `7443f6e` ran Shaders (36286368540: Shader tests, GPU tests, Bundle
    shaders, Dispatch static-site-release and library-release), JS tests
    (36286368505: JS tests, JS lint), Verify docs asset paths (36286368503),
    notify (36286368515), and Release (36286557153: Publish release, Build JS
    bundles, Build shader bundle, Build standalone Linux/Windows/macOS) — all
    success. Deployment: https://noisemaker.app/deployment-meta.json serves
    `git_hash: 7443f6e6180300a45c5b97608459e5094504659d`; the published contract
    at that deployment still pins `9f85687d` in its snapshot block because this
    checkpoint-advance commit is documentation-only and not yet published. Open
    gap count stands at 15 (GAP-011 and GAP-012 narrowed repository-side; the
    upstream Shade tools' returned objects remain Shade-repository items). Updated
    `llms-full.txt` (snapshot block, worked-instance note extended across
    `9f85687d..7443f6e`) and advanced this checkpoint together.
  - 2026-09-26 — caught up through noisemaker `9f85687d` / shade-mcp `00340b1`:
    audited watched source roots
    across noisemaker range `0ac5250052e2b2e683f086959451c3bad8369a68..9f85687d1bafc445dcd38e28cf5f0c6dfba562f8`,
    which covers the trigger's forced start `403c2a4bf2cb56307448ea2fc1d6fa3cd74b7d6e`
    — `403c2a4` is the prior entry's source tip and `0ac5250` is the
    documentation-only checkpoint-advance commit above it, so the checkpoint-to-HEAD
    audit plus the prior entry cover every delivered commit with no gap. The range is
    two commits: `9f85687` (GAP-010 `aggregateUniformResponsiveness()` in
    `shaders/tests/uniform-status.js`, the `--strict-uniforms` opt-in gate in
    `shaders/tests/test-harness.js`, and regressions in
    `shaders/tests/test_uniform_status.js` registered in
    `scripts/run-js-tests.js`) and `7730ea4` (docs-only llms-full.txt prose).
    Shade-side audit: upstream `noisefactorllc/shade-mcp` and the local checkout
    are unchanged at `00340b1` (upstream `main` == `00340b1`; no release newer
    than `v0.2.3` / `cbcab33363851016f65391fbb9ef71d66729c07f`). The new noisemaker
    module consumes none of Shade's surfaces — it reclassifies the vendored
    `testUniformResponsiveness()` result shape (`{status, tested_uniforms,
    details}` with `name:pass`/`:fail`/`:error` entries), verified against
    `vendor/shade-mcp/harness/index.js`, and Shade's parsers, analysis, knowledge,
    and browser tools consume none of the new module — so no integration-code
    change or new Shade regression was required, and the public tool result shapes
    are unchanged. Verified four identities: Noisemaker source
    `9f85687d1bafc445dcd38e28cf5f0c6dfba562f8`, Shade MCP source
    `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/`
    byte-identical to the release `v0.2.3` tarball (`shade-mcp-dist.tar.gz`,
    re-extracted in this pass and diffed for `harness/`, `ai/`, `formats/`,
    `analysis/`; the vendor tree is unchanged across the audited range).
    Validation battery on the exact pair: Noisemaker non-parity JS tests
    (`node scripts/run-js-tests.js --skip-parity`, exit 0, zero failures, including
    the GAP-010 `test_uniform_status.js` suite) and lint (`npm run lint`), Shade
    MCP typecheck (`npm run typecheck`, 0 errors) and unit tests (`npm test`,
    24 files / 157 tests pass), structure check via the vendored harness
    (`npm run test:shaders:structure`, all checks pass, 1258 documented parameters
    across 200 effects), WebGL2 render check (`npm run test:shaders:render:webgl2`,
    exit 0), WebGPU render check (`npm run test:shaders:render:webgpu`, 1/1 pass —
    run with `SHADE_SWIFTSHADER=1` and `VK_ICD_FILENAMES`/`VK_DRIVER_FILES` at the
    Playwright Chromium bundle's `vk_swiftshader_icd.json`; `synth/noise` →
    `temporal_diff=0.216246`, `is_no_animation=false`, `is_low_variety=false`), and
    the live browser smoke test (`NOISEMAKER=<noisemaker checkout> node
    scripts/browser-smoke.mjs` from the Shade checkout, all 3 checks OK:
    `compileEffect`, `renderEffectFrame`, module import from a `setContent` page).
    Playwright browsers were installed to `PLAYWRIGHT_BROWSERS_PATH=<browser cache>`
    (noexec `$HOME` tmpfs; chromium-1243 for noisemaker, chromium-1234 for
    shade-mcp) and the MCP re-capture used `npm_config_cache=<npm cache>`.
    Re-captured MCP initialization (server `shade-mcp` version `0.2.3`, protocol
    `2024-11-05`), 18 tools via `tools/list`, and a worked `checkEffectStructure`
    call with `effect_id: "synth/noise"` (status `ok`, passCount 1, no issues) from
    one stdio session at the tested immutable pin
    `cbcab33363851016f65391fbb9ef71d66729c07f`. CI evidence for the published
    source commits: `9f85687` ran Release (36275489676), Shaders (36275251110),
    JavaScript (36275251057), Site (36275251035), Downstream (36275251021), and
    Docs site (36275251053) — all success; `7730ea4` ran Site (36276274476,
    success) and is docs-only. Deployment: https://noisemaker.app/deployment-meta.json
    serves `git_hash: 7730ea4aba56ab3101b8eac125a21361c2ff0ce8`; the published
    contract at that deployment still pins `403c2a4` in its snapshot block because
    this checkpoint-advance commit is documentation-only and not yet published.
    Open gap count stands at 15 (GAP-010 narrowed repository-side; the upstream
    Shade tool's outer status remains a Shade-repository item). Updated
    `llms-full.txt` (snapshot block, worked-instance note extended across
    `403c2a4..9f85687`) and advanced this checkpoint together.
  - 2026-09-26 — caught up through noisemaker `403c2a4` / shade-mcp `00340b1`:
    audited watched source roots
    across noisemaker range `a651c075..403c2a4` (covering the trigger's
    `8eeb7b5a..403c2a4` delivery; `8eeb7b5` is a linear ancestor of the prior
    checkpoint `a651c075`, verified with `git merge-base --is-ancestor`, so the
    checkpoint-to-HEAD audit plus the prior entry covers every delivered commit
    with no gap). The range is four commits: `66b8ce7` (prior checkpoint
    advance), `b35361e` (GAP-009 engine change — additive `temporal_diff`,
    `is_no_animation`, `is_low_variety` metrics in the repository's test-harness
    `renderEffectFrame` wrapper plus the `--low-variety` opt-in gate), `19fdcb5`
    (GAP-009 closure docs), and `403c2a4` (GAP-008 engine change —
    `predictReplacement()`/`preflight` in `shaders/src/lang/transform.js` with
    the read-only `getParamAliases()` in `shaders/src/lang/paramAliases.js`).
    Shade-side audit: upstream `noisefactorllc/shade-mcp` and the local checkout
    are unchanged at `00340b1` (upstream `main` == `00340b1`; no release newer
    than `v0.2.3` / `cbcab33363851016f65391fbb9ef71d66729c07f`); Shade's
    parsers, analysis, knowledge, and browser tools consume none of the new
    surfaces — `src/tools/browser/render.ts` computes its own metrics from
    viewer canvas globals and never imports the repository's harness wrapper,
    and no Shade tool calls `getCompatibleReplacements()`/`replaceEffect()` —
    so no integration-code change or new Shade regression was required, and the
    public tool result shapes are unchanged. Contract re-audit: updated the
    Compatibility-and-mutation section's typed grammar for the additive
    `predictions`/`blocked` fields and `preflight`/`manifest` options, the
    enumerated rejection strings (`Replacement preflight failed: ...`), the two
    stale GAP-008 references in the Diagnose/Validate narrative, the
    Compatibility-and-mutation matrix cell (now cites GAP-024 only), the
    GAP-008 register row (now cites the machine verification at `403c2a4`),
    and the worked-instance note (extended to `a651c075..403c2a4` with
    GAP-008/009 added to its range-change list); the GAP-009 register row and
    Rendered-output matrix cell were closed in-band by `19fdcb5` and verified
    against source. Verified four identities: Noisemaker source
    `403c2a4bf2cb56307448ea2fc1d6fa3cd74b7d6e`, Shade MCP source
    `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/`
    byte-identical to the release `v0.2.3` tarball
    (`shade-mcp-dist.tar.gz`, re-extracted and diffed for `harness/`, `ai/`,
    `formats/`, `analysis/` in this pass; the vendor tree is unchanged across
    the audited range). Validation battery on the exact pair, with the
    environment gaps closed as recorded: Noisemaker non-parity JS tests
    (`node scripts/run-js-tests.js --skip-parity`, 8 suites, 200 tests, 0
    failures, including the GAP-008 preflight and GAP-009 frame-metrics
    regressions) and lint (`npm run lint`), Shade MCP typecheck (`npm run
    typecheck`, 0 errors) and unit tests (`npm test`, 24 files / 157 tests
    pass), structure check via the vendored harness (`npm run
    test:shaders:structure`, all checks pass, 1258 documented parameters across
    200 effects), WebGL2 render check (`npm run test:shaders:render:webgl2`,
    pass, including the known WebGPU-skip in `test_external_texture_upload`),
    WebGPU render check (`npm run test:shaders:render:webgpu`, 1/1 pass — run
    with `SHADE_SWIFTSHADER=1` and `VK_ICD_FILENAMES`/`VK_DRIVER_FILES` at the
    Playwright Chromium bundle's `vk_swiftshader_icd.json`; `synth/noise` →
    `temporal_diff=0.216246`, `is_no_animation=false`, `is_low_variety=false`,
    matching the GAP-009 row's in-browser observation), and the live browser
    smoke test (`NOISEMAKER=<noisemaker checkout> node
    scripts/browser-smoke.mjs`, all 3 checks OK: `compileEffect`,
    `renderEffectFrame`, module import from a `setContent` page). Both
    repositories' Playwright browsers were installed to
    `PLAYWRIGHT_BROWSERS_PATH=<browser cache>` (noexec `$HOME` tmpfs;
    chromium-1243 for noisemaker, chromium-1234 for shade-mcp) and the MCP
    re-capture used `npm_config_cache=<npm cache>`. Re-captured MCP
    initialization (server `shade-mcp` version `0.2.3`, protocol `2024-11-05`),
    18 tools via `tools/list`, and a worked `checkEffectStructure` call with
    `effect_id: "synth/noise"` (status `ok`, passCount 1, no issues) from one
    stdio session at the tested immutable pin
    `cbcab33363851016f65391fbb9ef71d66729c07f`. CI evidence for the published
    source commits: the range tip `403c2a4` ran Release (36263379194),
    Shaders (36263149990: Shader tests, GPU tests, Bundle shaders, Dispatch
    static-site-release and library-release), Downstream
    (36263149985), Site (36263150004), and Docs site (36263149987) — all
    success; `b35361e` has no exact-commit runs (pushed inside the burst whose
    tip `19fdcb5` ran Release 36261105261, Downstream 36260869750, Docs site
    36260869768, Site 36260869766, JavaScript 36260869765, and Shaders
    36260869790 — all success), and `19fdcb5` is that tip. Deployment:
    https://noisemaker.app/deployment-meta.json serves
    `git_hash: 403c2a4bf2cb56307448ea2fc1d6fa3cd74b7d6e`; the published
    contract at that deployment still pins `a651c075` in its snapshot block
    because this checkpoint-advance commit is documentation-only and not yet
    published. Open gap count stands at 15 (GAP-008 resolved; a Shade MCP
    preflight verb remains a Shade-repository item, not a register entry).
    Updated `llms-full.txt` (snapshot block, Compatibility-and-mutation
    section, Diagnose rejection strings, matrix cell, GAP-008 row,
    worked-instance note) and advanced this checkpoint together.
  - 2026-09-26 — caught up through noisemaker `a651c075` / shade-mcp `00340b1`:
    audited watched source roots across noisemaker range `5e52a2a2..a651c075`, which closes the
    three observed delivery ranges (`27590caa..8eeb7b5a`, `428ea29b..9574362`,
    `9574362..6a0af04`) — the trigger's forced start `4891b995` is a linear
    ancestor of `27590caa`, so trigger range `4891b995..8eeb7b5a` and this
    checkpoint-to-HEAD audit together cover every delivered commit with no
    gap. Engine drift in the range: `fa83eeab` (GAP-005 expanded pass-field
    propagation and `Pipeline.resolvePassViewport()`), `6113da00` (GAP-006
    `texturePooling` opt-in plus queryable `Pipeline.getResourcePlan()`),
    `95743621` (viewport-write pooling guard), and `f83a427e` (GAP-007
    structured `ShaderDiagnostic` union); the remaining commits are
    documentation, ledger, and record updates only. Shade-side audit: upstream
    `noisefactorllc/shade-mcp` and the local checkout are unchanged at
    `00340b1` (upstream `main` == `00340b1`; no release newer than `v0.2.3` /
    `cbcab33363851016f65391fbb9ef71d66729c07f`), Shade's parsers, analysis,
    knowledge, and browser tools consume none of the new Noisemaker surfaces,
    and `ShaderDiagnostic` passes the legacy raw detail string to
    `super(detail)` so `err.message` and the `err.detail || err.message`
    fallbacks reach the Shade browser tool wrappers byte-identical — no
    integration-code change or new Shade regression was required, and the
    public tool result shapes are unchanged. Verified four identities:
    Noisemaker source `a651c075bb2848b584b2bf2484f5f8a0db754b0c`, Shade MCP
    source `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/` delivered
    from release `v0.2.3` (`cbcab33363851016f65391fbb9ef71d66729c07f`). Validation
    battery on the exact pair: Noisemaker non-parity JS tests
    (`node scripts/run-js-tests.js --skip-parity`, all suites pass) and lint
    (`npm run lint`), Shade MCP typecheck (`npm run typecheck`, 0 errors) and
    unit tests (`npm test`, 24 files / 157 tests pass), structure check via the
    vendored harness (`npm run test:shaders:structure`, all checks pass, 1258
    documented parameters across 200 effects), WebGL2 render check
    (`npm run test:shaders:render:webgl2`, pass) and WebGPU render check
    (`npm run test:shaders:render:webgpu`, 1/1 pass — run with Chromium's
    bundled SwiftShader Vulkan ICD selected via `SHADE_SWIFTSHADER=1` and
    `VK_ICD_FILENAMES`/`VK_DRIVER_FILES` pointing at the Playwright Chromium
    bundle's `vk_swiftshader_icd.json`; `test_external_texture_upload` still
    skips its WebGPU assertion in headless), and the live browser smoke test
    (`NOISEMAKER=... node scripts/browser-smoke.mjs`, all 3 checks OK:
    `compileEffect`, `renderEffectFrame`, module import from a `setContent`
    page). Re-captured MCP initialization, server info (`shade-mcp 0.2.3`),
    protocol (`2024-11-05`), 18 tools via `tools/list`, and a worked
    `checkEffectStructure` call with `effect_id: "synth/noise"` (status `ok`,
    passCount 1, no issues) from one session at the tested immutable pin
    `cbcab33363851016f65391fbb9ef71d66729c07f`. CI evidence: exact-commit
    check runs do not exist for `fa83eeab`, `6113da00`, or `f83a427e` (they
    were pushed in one burst and CI ran at the tip); the published range tip
    `6a0af04d3c4f345ffab5e9f8e54e532216b4cdaa` ran the full battery — Publish
    release, Build JS bundles, Build shader bundle, Bundle shaders, Build
    standalone (Linux/Windows/macOS), GPU tests, Shader tests, JS tests, JS
    lint, Dispatch static-site-release, Verify docs asset paths,
    notify — all success; the docs pass `01e9d620` passed Dispatch
    static-site-release, Verify docs asset paths, and notify; `a651c075` is a
    LEDGER-only commit (auto-merge only, outside the site workflow's push
    paths). Deployment: https://noisemaker.app/llms-full.txt serves the
    contract including the GAP-005/006/007 closures. Updated `llms-full.txt`:
    snapshot block advanced to `a651c075`/`00340b1`, the GAP-006 and GAP-007
    "pending publication" wording replaced with the `6a0af04d` CI evidence,
    the worked-instance note replaced with the live pin re-capture, and the
    open-gap count corrected to 16; advanced this checkpoint together.
  - 2026-09-25 — caught up through noisemaker `5e52a2a2` / shade-mcp `00340b1`:
    audited watched source roots across noisemaker range `69d83b80..5e52a2a2`
    (covering trigger `4891b995..2f47612c` through HEAD).
    Commits `a021a283`, `62eb56fa`, and `2f47612c` implemented GAP-004 authorable
    mipmaps/persistent/3D filter texture policies across WebGL2 and WebGPU
    backends, compiler, and pipeline. Commit `85ded3a6` closed GAP-004 with
    verified publication evidence for `2f47612c` (review 55cfba6d-bd00-477d-9ee1-f19ddf6fade9;
    Release v1.0.182 run 36173647198, Shaders 36172741063, Site 36172741094, Downstream
    36172741064, Docs site 36172741147, JavaScript 36172741121). Commit `63349a7d`
    retired per-push snapshot releases. Commits `c6bc8e17` and `5e52a2a2` advanced
    Documentation checkpoints and recorded docs deployment. Shade MCP source
    unchanged at `00340b1`. Verified four identities: Noisemaker source
    `5e52a2a2fcaeb3cd540e7bdc0328a2a009116ff5`, Shade MCP source
    `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/` delivered
    from release `v0.2.3` (`cbcab33363851016f65391fbb9ef71d66729c07f`). Open gap
    count stands at 19 entries (GAP-004 closed). Verified Noisemaker non-parity JS
    tests (`node scripts/run-js-tests.js --skip-parity`, all suites pass) and lint
    (`npm run lint`), Shade MCP typecheck (`npm run typecheck`, 0 errors) and unit
    tests (`npm test`, 24 files / 157 tests pass), structure check via vendored
    harness (`npm run test:shaders:structure`, 206/206 pass, 1258 parameters), WebGL2
    and WebGPU render checks (`npm run test:shaders:render:webgl2` and
    `npm run test:shaders:render:webgpu`), and live browser smoke test against
    Noisemaker viewer (`NOISEMAKER=... node scripts/browser-smoke.mjs`, all 3 checks OK:
    `compileEffect`, `renderEffectFrame`, module import from `setContent` page).
    Re-captured MCP initialization, server info (`shade-mcp 0.2.3`), protocol
    (`2024-11-05`), 18 tools via `tools/list`, and worked tool call `checkEffectStructure`
    with `effect_id: "synth/noise"`. Updated `llms-full.txt` snapshot block and
    advanced `LEDGER.md` checkpoint together.
  - 2026-09-25 — caught up through noisemaker `69d83b80` / shade-mcp `00340b1`:
    audited watched source roots across noisemaker range `5f4b7c43..69d83b80`
    (covering trigger `4891b995..9d3474df` through HEAD).
    Commits `ba87ffae` and `9d3474df` implemented GAP-003 runtime effect definition
    validation contract (`validateEffectDefinition` in `shaders/src/runtime/effect-validator.js`)
    with an explicit-denominator 210/210 corpus gate wired into test suites.
    Commit `0bd09d00` recorded GAP-027 verified publication closure evidence.
    Commits `7a643033` and `fa4b2f02` closed GAP-003 with verified publication evidence
    and aligned `llms-full.txt` validator cross-references. Commits `286ccf68` and `69d83b80`
    advanced Documentation checkpoints through `fa4b2f02`.
    Shade MCP source unchanged at `00340b1`. Verified four identities: Noisemaker source
    `69d83b80e09227195fa9810e37b96dd594713ac3`, Shade MCP source
    `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/` delivered
    from release `v0.2.3` (`cbcab33363851016f65391fbb9ef71d66729c07f`). Open gap
    count stands at 20 entries (GAP-003 and GAP-027 closed). Verified Noisemaker
    non-parity JS tests (`node scripts/run-js-tests.js --skip-parity`, all suites pass)
    and lint (`npm run lint`), Shade MCP typecheck (`npm run typecheck`, 0 errors)
    and unit tests (`npm test`, 24 files / 157 tests pass), structure check via
    vendored harness (`npm run test:shaders:structure`, 206/206 pass, 1258 parameters),
    WebGL2 and WebGPU render checks (`npm run test:shaders:render:webgl2` and
    `npm run test:shaders:render:webgpu`), and live browser smoke test against Noisemaker
    viewer (`NOISEMAKER=... node scripts/browser-smoke.mjs`, all 3 checks OK: `compileEffect`,
    `renderEffectFrame`, module import from `setContent` page). Re-captured MCP
    initialization, server info (`shade-mcp 0.2.3`), protocol (`2024-11-05`),
    18 tools via `tools/list`, and worked tool call `checkEffectStructure` with `effect_id: "synth/noise"`.
    Updated `llms-full.txt` snapshot block and advanced `LEDGER.md` checkpoint together.
  - 2026-09-25 — caught up through noisemaker `5f4b7c43` / shade-mcp `00340b1`:
    audited watched source roots across noisemaker range `60b90af3..5f4b7c43`
    (covering trigger `4891b995..240740dd` through HEAD).
    Commit `66b2c721` implemented GAP-027 subchain-argument validation contract
    (P008 unknown/discarded key, P009 duplicate key, P010 missing comma separator,
    and `subchainArguments: 'strict'` opt-in rejection). Commit `240740dd`
    (v1.0.180) registered differential gate baseline against `3886ecfa` (0 regressions).
    Commits `5a58a325` and `c85db3f0` recorded published contract and gap status.
    Commit `5f4b7c43` advanced the Documentation checkpoint through `240740dd`.
    Shade MCP source unchanged at `00340b1`. Verified four identities: Noisemaker source
    `5f4b7c43a0201ab197cd1b27a66e6217b776bf57`, Shade MCP source
    `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/` delivered
    from release `v0.2.3` (`cbcab33363851016f65391fbb9ef71d66729c07f`). Open gap
    count stands at 22 entries (GAP-027 documented and active). Verified Noisemaker
    non-parity JS tests (`node scripts/run-js-tests.js --skip-parity`, all suites pass)
    and lint (`npm run lint`), Shade MCP typecheck (`npm run typecheck`, 0 errors)
    and unit tests (`npm test`, 24 files / 157 tests pass), structure check via
    vendored harness (`npm run test:shaders:structure`, 206/206 pass, 1258 parameters),
    and live browser smoke test against Noisemaker viewer
    (`NOISEMAKER=... node scripts/browser-smoke.mjs`, all 3 checks OK: `compileEffect`,
    `renderEffectFrame`, module import from `setContent` page). Re-captured MCP
    initialization, server info (`shade-mcp 0.2.3`), protocol (`2024-11-05`),
    18 tools via `tools/list`, and worked tool call `checkEffectStructure` with `effect_id: "synth/noise"`.
    Updated `llms-full.txt` snapshot block and advanced `LEDGER.md` checkpoint together.
  - 2026-09-24 — caught up through noisemaker `60b90af3` / shade-mcp `00340b1`:
    audited watched source roots across noisemaker range `13853dff..60b90af3`
    (covering triggers `5b81e04f..4891b995` through HEAD).
    Commit `4891b995` exposed structured call-form and expectation diagnostics
    (P007/P001), closing GAP-002 parser throw sites. Commit `9fa1a221` derived
    parser diagnostic coordinates from source positions. Commit `fca611fd`
    derived numeric-coercion coordinates from array positions. Commits `8a21c9ca`
    and `bbdeb56c` documented verified GAP-002 closure provenance and publication
    evidence in `docs/plans/active-framework-gap.md` and `llms-full.txt`. Commit
    `60b90af3` advanced the Documentation checkpoint through `bbdeb56c`.
    Shade MCP source unchanged at `00340b1`. Verified four identities: Noisemaker source
    `60b90af373bceaf62060346d873d4f66232c7173`, Shade MCP source
    `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/` delivered
    from release `v0.2.3` (`cbcab33363851016f65391fbb9ef71d66729c07f`). Open gap
    count stands at 22 entries (GAP-002 closed, GAP-027 active). Verified Noisemaker
    non-parity JS tests (`node scripts/run-js-tests.js --skip-parity`, 122/122 pass)
    and lint (`npm run lint`), Shade MCP typecheck (`npm run typecheck`, 0 errors)
    and unit tests (`npm test`, 24 files / 157 tests pass), structure check via
    vendored harness (`npm run test:shaders:structure`, 206/206 pass, 1258 parameters),
    WebGL2/WebGPU render checks (`npm run test:shaders:render:webgl2` and `npm run test:shaders:render:webgpu`),
    and live browser smoke test against Noisemaker viewer
    (`NOISEMAKER=... node scripts/browser-smoke.mjs`, all 3 checks OK: `compileEffect`,
    `renderEffectFrame`, module import from `setContent` page). Re-captured MCP
    initialization, server info (`shade-mcp 0.2.3`), protocol (`2025-11-25`),
    18 tools via `tools/list`, and worked tool call `checkEffectStructure` with `effect_id: "synth/noise"`.
    Updated `llms-full.txt` snapshot block and advanced `LEDGER.md` checkpoint together.
  - 2026-09-24 — caught up through noisemaker `13853dff` / shade-mcp `00340b1`:
    audited watched source roots across noisemaker range `823bbff1..13853dff`
    (covering triggers `5b81e04f..13fa8b54` through HEAD).
    Commit `13fa8b54` narrowed GAP-002 by exposing structured parser diagnostics (P006)
    for explicit subchain validation sites (non-string arguments, missing body dot,
    empty body), preserving permissive argument keys/separators/duplicates and shared-expectation
    precedence. Commits `c7e9e09d` (AI development contract checkpoint advance),
    `9928905a` (Documentation checkpoint advance), `741333cb` (GAP-002 subchain validation evidence docs),
    `30c47030` (site: white ink on magenta surfaces), and `13853dff` (Documentation checkpoint advance)
    contained site script, documentation, and contract checkpoint updates with zero engine drift.
    Shade MCP source unchanged at `00340b1`. Verified four identities: Noisemaker source
    `13853dff08f583c14edd3536774b19e41eda8364`, Shade MCP source
    `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/` delivered
    from release `v0.2.3` (`cbcab33363851016f65391fbb9ef71d66729c07f`). Open gap
    count stands at 23 entries (GAP-002 narrowed). Verified Noisemaker non-parity JS tests
    (`node scripts/run-js-tests.js --skip-parity`, 79 parser tests + 91 diagnostic location tests + all integration tests pass)
    and lint (`npm run lint`), Shade MCP typecheck (`npm run typecheck`, 0 errors)
    and unit tests (`npm test`, 24 files / 157 tests pass), structure check via
    vendored harness (`npm run test:shaders:structure`, 206/206 pass, 1258 parameters),
    WebGL2/WebGPU render checks (`npm run test:shaders:render:webgl2` and `npm run test:shaders:render:webgpu`),
    and live browser smoke test against Noisemaker viewer
    (`NOISEMAKER=... node scripts/browser-smoke.mjs`, all 3 checks OK: `compileEffect`,
    `renderEffectFrame`, module import from `setContent` page). Re-captured MCP
    initialization, server info (`shade-mcp 0.2.3`), protocol (`2025-11-25`),
    18 tools via `tools/list`, and worked tool call `checkEffectStructure` with `effect_id: "synth/noise"`.
    Updated `llms-full.txt` snapshot block, DSL diagnostic description, and diagnostic code table,
    and advanced `LEDGER.md` checkpoint together.
  - 2026-09-24 — caught up through noisemaker `823bbff1` / shade-mcp `00340b1`:
    audited watched source roots across noisemaker range `7a54ab38..823bbff1`
    (covering triggers `5b81e04f..c9ee8a04` through HEAD).
    Commit `c9ee8a04` advanced AI development contract checkpoint for GAP-002 (P005).
    Commits `285e50f5` (site header strip program pixel density/AA ink), `65ff358f`
    (active-framework-gap docs reconciliation for GAP-002), and `823bbff1`
    (Documentation checkpoint advance) contained site script and documentation
    updates with zero engine drift across watched source roots (`shaders/`,
    `demo/shaders/`, `.mcp.json`, `vendor/shade-mcp/`). Shade MCP source unchanged at
    `00340b1`. Verified four identities: Noisemaker source `823bbff1d17061d231cb0c7f5bf4527b3344abab`,
    Shade MCP source `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/` delivered
    from release `v0.2.3` (`cbcab33363851016f65391fbb9ef71d66729c07f`). Open gap
    count stands at 23 entries. Verified Noisemaker non-parity JS tests
    (`node scripts/run-js-tests.js --skip-parity`, 79 parser tests + all integration tests pass)
    and lint (`npm run lint`), Shade MCP typecheck (`npm run typecheck`, 0 errors)
    and unit tests (`npm test`, 24 files / 157 tests pass), structure check via
    vendored harness (`npm run test:shaders:structure`, 206/206 pass, 1258 parameters),
    WebGL2/WebGPU render checks (`npm run test:shaders:render:webgl2` and `npm run test:shaders:render:webgpu`),
    and live browser smoke test against Noisemaker viewer
    (`NOISEMAKER=... node scripts/browser-smoke.mjs`, all 3 checks OK: `compileEffect`,
    `renderEffectFrame`, module import from `setContent` page). Re-captured MCP
    initialization, server info (`shade-mcp 0.2.3`), protocol (`2025-11-25`), and
    18 tools via `tools/list`. Updated `llms-full.txt` snapshot block and advanced `LEDGER.md`
    checkpoint together.
  - 2026-09-23 — caught up through noisemaker `7a54ab38` / shade-mcp `00340b1`:
    audited watched source roots across noisemaker range `e11f0767..7a54ab38`
    (covering triggers `e32a5a4a..5b81e04f` through HEAD).
    Commit `9b88e567` optimized `classicNoisedeck/glitch` by guarding glitch, scanline,
    and snow work when amounts are zero and attested WebGL2/WebGPU pixel parity.
    Commit `5b81e04f` implemented output sink deferral via optional `deferRender()`
    method on sinks, tracked in `renderer.deferredFrameCount`, with error isolation
    incrementing `stats.failed`. Commits `7d0be45c` and `cc1ba268` advanced documentation
    and ledger checkpoints. Commit `7a54ab38` narrowed GAP-002 by exposing structured
    parser diagnostics (P005) for reachable output validation sites (invalid render
    targets, expression-context writes, invalid write surfaces, invalid write3d
    texture/geo arguments). Shade MCP source unchanged at `00340b1`. Verified four
    identities: Noisemaker source `7a54ab3856d71ce037f11215572e8137ad4f53c0`, Shade MCP
    source `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/` delivered
    from release `v0.2.3` (`cbcab33363851016f65391fbb9ef71d66729c07f`). Open gap
    count stands at 23 entries (GAP-002 narrowed). Verified Noisemaker non-parity JS tests
    (`node scripts/run-js-tests.js --skip-parity`, 79 parser tests + all integration tests pass)
    and lint (`npm run lint`), Shade MCP typecheck (`npm run typecheck`, 0 errors)
    and unit tests (`npm test`, 24 files / 157 tests pass), structure check via
    vendored harness (`npm run test:shaders:structure`, 206/206 pass), WebGL2/WebGPU
    render checks (`npm run test:shaders:render:webgl2` and `npm run test:shaders:render:webgpu`),
    and live browser smoke test against Noisemaker viewer
    (`NOISEMAKER=... node scripts/browser-smoke.mjs`, all 3 checks OK: `compileEffect`,
    `renderEffectFrame`, module import from `setContent` page). Re-captured MCP
    initialization, server info (`shade-mcp 0.2.3`), protocol (`2024-11-05`), and
    18 tools via `tools/list`. Updated `llms-full.txt` snapshot block, `Sink` interface,
    and Act/Validate subsections for sink deferral, and advanced `LEDGER.md`
    checkpoint together.
  - 2026-09-23 — caught up through noisemaker `e11f0767` / shade-mcp `00340b1`:
    audited watched source roots across noisemaker range `9e188535..e11f0767`
    (covering trigger `44bc4ed4..e11f0767`).
    Commits `e32a5a4a`, `731b76e4`, `0766743e`, and `32f818e7` narrowed GAP-002 by
    exposing structured parser diagnostics for automation arguments (P003) and
    search directives (P004) with token coordinates and null spans while retaining
    legacy errors, updating `llms-full.txt` and `docs/plans/active-framework-gap.md`.
    Commits `e2874c85` and `3a32b198` preserved chain- and node-scoped texture sizes
    and pass-level precedence during `pipeline.setUniform()`.
    Commits `fde2ea40` and `e11f0767` optimized `classicNoisedeck/noise` to skip
    refraction when zero and attested GLSL/WGSL pixel parity with refraction active.
    Shade MCP source unchanged at `00340b1`. Verified four identities: Noisemaker
    source `e11f0767993ae77eab6f3e353c942cf721aa9c90`, Shade MCP source
    `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/` delivered
    from release `v0.2.3` (`cbcab33363851016f65391fbb9ef71d66729c07f`). Open gap
    count stands at 23 entries. Verified Noisemaker non-parity JS tests
    (`node scripts/run-js-tests.js --skip-parity`, 63 tests pass) and lint (`npm run lint`),
    Shade MCP typecheck (`npm run typecheck`, 0 errors) and unit tests
    (`npm test`, 24 files / 157 tests pass), structure check via vendored harness
    (206/206 pass), and live browser smoke test against Noisemaker viewer
    (`NOISEMAKER=... node scripts/browser-smoke.mjs`, all 3 checks OK). Advanced
    `llms-full.txt` snapshot block and `LEDGER.md` checkpoint together.
  - 2026-09-22 — caught up through noisemaker `9e188535` / shade-mcp `00340b1`:
    audited watched source roots across noisemaker range `ad60cc9b..9e188535`
    (covering trigger `e5bd2013..44bc4ed4` through HEAD).
    Commits `36a519a2`, `31ab014f`, and `ae4e3302` added pruned isosurface mode
    to `renderLandscape3d` with coordinate fixes. Commits `44bc4ed4` and `dd38fdd2`
    narrowed GAP-002 by exposing structured parser expectation diagnostics
    (P001/P002 in parser `expect()`) with token coordinates and null spans while
    retaining legacy errors, updating `llms-full.txt` and `docs/plans/active-framework-gap.md`.
    Commits `1d581ffa`, `eb46047b`, and `9e188535` advanced ledger and docs
    checkpoints. Shade MCP source unchanged at `00340b1`. Verified four
    identities: Noisemaker source `9e188535a1736780f5318d5412f0154f4209e8b1`,
    Shade MCP source `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned
    to `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/`
    delivered from release `v0.2.3` (`cbcab33363851016f65391fbb9ef71d66729c07f`).
    Open gap count stands at 23 entries. Verified Noisemaker non-parity JS tests
    (`node scripts/run-js-tests.js --skip-parity`, 65 tests pass) and lint, Shade MCP
    typecheck (`npm run typecheck`, 0 errors) and unit tests (`npm test`, 24 files /
    157 tests pass), structure check via vendored harness (206/206 pass), and
    live browser smoke test against Noisemaker viewer (`NOISEMAKER=... node scripts/browser-smoke.mjs`,
    all 3 checks OK). Advanced `llms-full.txt` snapshot block and `LEDGER.md`
    checkpoint together.
  - 2026-09-22 — caught up through noisemaker `ad60cc9b` / shade-mcp `00340b1`:
    audited watched source roots across noisemaker range `e5bd2013..ad60cc9b`
    (covering trigger `e5bd2013..643b2be1` through HEAD).
    Commit `643b2be1` narrowed GAP-002 by attaching structured JSON-safe
    `error.diagnostic` (L001-L004) to thrown `SyntaxError` on DSL lexer failures
    in `shaders/src/lang/lexer.js` and `diagnostics.js`, preserving legacy error
    messages, types, and successful token output. Commits `52ac841b`, `b0364da0`,
    `a0ff705a`, `2779b409`, and `ad60cc9b` recorded gap verifications, docs
    and contract ledger advances. Shade MCP source unchanged at `00340b1`.
    Verified four identities: Noisemaker source `ad60cc9b62aa3b5f0674c590880898694ede5ddf`
    (source through `2779b409fc4cfcb923cfc67c771d80ad398cd2a3`), Shade MCP source
    `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/` delivered
    from release `v0.2.3` (`cbcab33363851016f65391fbb9ef71d66729c07f`). Open gap
    count stands at 23 entries. Verified Noisemaker non-parity JS tests
    (`node scripts/run-js-tests.js --skip-parity`, 64 tests pass) and lint, Shade MCP
    typecheck (`npm run typecheck`, 0 errors) and unit tests (`npm test`, 24 files /
    157 tests pass), structure-only check via vendored harness (206/206 pass), and
    live browser smoke test against Noisemaker viewer (`NOISEMAKER=... node scripts/browser-smoke.mjs`,
    all 3 checks OK). Advanced `llms-full.txt` snapshot block and `LEDGER.md`
    checkpoint together.
  - 2026-09-22 — caught up through noisemaker `e5bd2013` / shade-mcp `00340b1`:
    audited watched source roots across noisemaker range `50b8f909..e5bd2013`.
    Commit `68d37721` closed GAP-022 by excluding compiled nodes marked `builtin: true`
    from mutation introspection (`listSteps`, `replaceEffect`, `getCompatibleReplacements`)
    in `shaders/src/lang/transform.js`. Commit `e5bd2013` narrowed GAP-002 by preserving
    source columns from parser `loc.col` into `location.column` in `shaders/src/lang/validator.js`.
    In shade-mcp across range `cbcab33..00340b1`, commit `00340b1` documented paired
    Noisemaker compatibility and delivery checks in `CLAUDE.md`, with zero runtime,
    tool, or schema changes. Verified four identities: Noisemaker source `e5bd2013087e54d53841db8c45a54f973aaa5174`,
    Shade MCP source `00340b148e109464b1a87d89ff29fc7622d384c9`, `.mcp.json` pinned to
    `cbcab33363851016f65391fbb9ef71d66729c07f`, and `vendor/shade-mcp/` delivered from
    release `v0.2.3` (`cbcab33363851016f65391fbb9ef71d66729c07f`). Open gap count stands
    at 23 entries. Verified Noisemaker non-parity JS tests (`node scripts/run-js-tests.js --skip-parity`,
    64 tests pass) and lint, Shade MCP typecheck (`npm run typecheck`, 0 errors) and unit tests
    (`npm test`, 24 files / 157 tests pass), Shade MCP build and drop check, structure-only check
    via vendored harness, and live browser smoke test against Noisemaker viewer
    (`NOISEMAKER=... node scripts/browser-smoke.mjs`, all 3 checks OK). Advanced `llms-full.txt`
    snapshot block and `LEDGER.md` checkpoint together.
  - 2026-09-21 — caught up through noisemaker `50b8f909` / shade-mcp `cbcab33`:
    audited watched source roots across noisemaker range `ea113f97..50b8f909`.
    Commit `50b8f909` closed GAP-001 by enforcing DSL output surface range
    `o0..o7` in `shaders/src/lang/lexer.js`, throwing located `SyntaxError`
    before parsing, while preserving member segment access and other reference
    families. Added 6 unit tests in `shaders/tests/test_output_surface_range.js`.
    Open gap count stands at 24 entries. Shade MCP unchanged at `cbcab33` (18
    tools, v0.2.3, protocol 2025-11-25). Verified non-parity JS test suite
    (`node scripts/run-js-tests.js --skip-parity`, 64 tests pass). Advanced
    `llms-full.txt` snapshot block and `LEDGER.md` checkpoint together.
  - 2026-09-21 — caught up through noisemaker `ea113f97` / shade-mcp `cbcab33`:
    audited watched source roots across noisemaker range `beabda38..ea113f97`.
    Commit `0139e958` closed GAP-028 by accounting canceled pending frame-export
    queue frames as `dropped`. Commit `7706a715` / `782f0726` closed GAP-013 by
    pinning the Shade MCP package reference in `.mcp.json` to immutable commit
    `cbcab33363851016f65391fbb9ef71d66729c07f`. Commit `2f855c9c` removed expired
    effects `bc`, `colorspace`, and `hs`. Shade MCP `cbcab33` bumped version to
    0.2.3 and migrated exemplar/catalog references to `adjust` (18 tools, v0.2.3,
    protocol 2025-11-25). Open gap count stands at 25 entries. Verified
    non-parity JS tests pass cleanly (57 tests, 15 nested automation tests, 4
    docs tests, 1 mcp config test). Advanced `llms-full.txt` snapshot block and
    `LEDGER.md` checkpoint together.
  - 2026-09-20 — caught up through noisemaker `beabda38` / shade-mcp `088e1ef`:
    audited watched source roots across noisemaker range `2df19feb..beabda38`.
    Commit `6e0166ce` closed GAP-030 by enforcing backend format parity when
    reusing textures in `pipeline.js`. Commit `beabda38` closed GAP-031 by
    requiring static integers 1..16 for legacy MIDI note mode channels in
    `validator.js`. Updated traceability matrix in `llms-full.txt` to remove
    references to closed gaps (GAP-018, GAP-023, GAP-030, GAP-031). Shade MCP
    unchanged at `088e1ef` (18 tools, v0.2.2, protocol 2025-11-25). Verified
    non-parity JS tests pass cleanly (57 MIDI/audio parser tests, 15 nested
    automation tests, 4 docs tests). Advanced `llms-full.txt` snapshot block and
    `LEDGER.md` checkpoint together.
  - 2026-09-19 — caught up through noisemaker `2df19feb` (shade-mcp unchanged
    at `088e1ef`): audited watched source roots across noisemaker range
    `0209609e..2df19feb`. Commit `2df19feb` added borrowed `VideoFrame` support
    in `updateTextureFromSource` on both WebGL2 and WebGPU backends (synchronous
    display dimension extraction, immediate queue submission without ImageBitmap
    conversion, synchronous caller release, and anamorphic scaling rejection on
    WebGL2). Updated texture surface contract in `llms-full.txt`. Shade MCP
    unchanged at `088e1ef` (18 tools, v0.2.2, protocol 2025-11-25). Verified
    Playwright VideoFrame upload tests (2/2 pass) and non-parity JS test suite
    pass cleanly. Advanced llms-full.txt snapshot block and LEDGER.md checkpoint
    together.
  - 2026-09-19 — caught up through noisemaker `0209609e` / shade-mcp `088e1ef`:
    audited watched source roots across noisemaker range `ead42a5d..0209609e`
    (zero commits touched watched source roots; GAP-023 already documented as
    closed at `f1d2b46a`). In shade-mcp across range `0a92bd83..088e1ef`, single
    commit `088e1ef` modified CI workflow files only (`.github/workflows/`),
    with zero changes to runtime tools, schemas, dependencies, or server version
    (18 tools, v0.2.2, protocol 2025-11-25 unchanged). Re-audited worked effect
    transcript note. Verified non-parity JS tests pass cleanly. Advanced
    llms-full.txt snapshot block and LEDGER.md checkpoint together.
  - 2026-09-18 — caught up through noisemaker `ead42a5d` (shade-mcp
    unchanged): audited watched source roots across range `688c5146..ead42a5d`.
    Single code commit `f2506d21` modified `shaders/src/lang/transform.js`,
    expanding starter-position detection in `replaceEffect()`, `listSteps()`,
    and `getCompatibleReplacements()` to recognize inline surface producers
    (registered starter effects with no pipeline predecessor flattened as a
    dependency of a surface parameter like `heightTex: noise()`). Updated
    compatibility definitions and narrowed GAP-008 in the contract. Shade MCP
    remains at `0a92bd83`. Verified non-parity JS tests pass cleanly. Updated
    contract snapshot block and LEDGER.md checkpoint together.
  - 2026-09-17 — caught up through noisemaker `688c5146` (shade-mcp
    unchanged): audited WebGPU frame export row-orientation fix (`5ceb97ba`
    and `688c5146`). Documented that WebGPU frame export resolve inverts vertical
    orientation in the resolve shader (`textureDimensions(sourceTexture).y - 1 - i32(position.y)`)
    to match canvas presentation and WebGL2 parity. Verified non-parity JS
    tests and WebGPU frame export unit tests all pass cleanly.
  - 2026-09-15 — caught up through noisemaker `9a31314c` (shade-mcp
    unchanged): re-audited the perspective/depth-sort/defocus/3D-landscape
    round's 7 commits touching the watched source roots. Narrowed GAP-005 —
    `conditions` used to be on its uncopied-pass-field list; `expander.js`
    now copies it and `Pipeline.shouldSkipPass()` consumes it at execution
    time, the mechanism this round's per-`viewMode`/`blendMode` pass-cloning
    pattern relies on to select which cloned pass variant runs (`name`,
    `viewport`, `clear`, `samplerTypes`, `type` remain uncopied). Added
    `PassSpec.defines` to the typed grammar (undocumented before this pass):
    it does not land on the expanded pass object directly, but derives a
    `__KEY_value`-suffixed compiled-program variant merging effect- and
    pass-level compile-time defines. Documented that a numeric `PassSpec.
    uniforms` value bypasses global lookup as a literal compile-time
    constant, that `evaluateAutomation()` now rounds `int`-typed globals'
    resolved automation value, that `expander.js` follows volume/geometry
    surface dimensions through `write3d()`/`read3d()` handoffs (exports,
    forward reads, repeated same-surface filters) instead of resetting to
    the 64 default, and that a custom vertex shader now receives the same
    `#define` injection as the fragment stage. Re-resolved the unpinned
    Shade MCP package to its current commit: still `0a92bd83`, no drift, so
    the MCP-side sections and worked-example transcript needed no
    re-capture — confirmed by source inspection that the worked
    `synth/testPattern` effect's own files are unchanged in this range and
    none of the round's expander/pipeline changes are reachable by an
    effect using none of those mechanisms. The full non-parity JS test
    suite passed.
  - 2026-09-07 — caught up through noisemaker `246ff57f` / shade-mcp
    `0a92bd83`: documented lossless vec4 formatting, CC/CC14, NRPN, pressure,
    bend, MPE selection, port inventories/lifecycle, default audio channels,
    and aggregate/raw cleanup. Narrowed GAP-031 to legacy note modes, extended
    GAP-032 to default channels, and closed GAP-018 after the tool descriptions
    stopped promising glob support. Rechecked changed-source engine and MCP
    gaps. Resolved the runtime mirror to the pinned Shade commit, built its
    locked dependencies, and captured the 0.2.2/2025-11-25 handshake, all 18
    schemas, and eight worked calls in one session. Tool descriptions and error
    strings changed; argument types/defaults did not. The exact two-pass source
    graph reproduced, while the compile reports still demonstrate GAP-024.
    Noisemaker language/runtime and focused MIDI suites passed; Shade's 157
    tests, typecheck, build, and standalone-drop checks passed.
  - 2026-09-04 — caught up through noisemaker `691eea16` / shade-mcp
    `23258ca3`: re-audited selected MIDI ports, selected audio device/channels,
    bipolar raw audio, recursive capture requirements, and eight-level nested
    automation across the changed parser, validator, unparser, external-input,
    and pipeline sources. Added the exact mixed-argument exception, selector
    validation/round-trip contract, runtime state resolution, nested-field
    ranges and deterministic phase integration, and host capture requirements.
    Opened GAP-031 for the unenforced MIDI channel range and GAP-032 because the
    built-in audio manager cannot populate selected-device or raw-ready state;
    rechecked the other changed-source gaps without closing them. Re-resolved
    the configured GitHub runtime to `23258ca3`, whose drift is README-only,
    and recaptured the `shade-mcp`/`0.2.2`/`2025-11-25` handshake and all 18
    unchanged tool schemas in one fresh session. Recaptured all eight worked
    calls and reproduced the exact two-pass source graph. The returned
    responsiveness fields do not belong to `synth/testPattern`, strengthening
    GAP-024's stale-graph finding rather than validating that response.
  - 2026-08-31 — caught up through noisemaker `a4701daf` / shade-mcp
    `ba407982`: verified that Noisemaker's watched source roots are unchanged
    from the prior checkpoint, re-resolved the unpinned GitHub package to the
    exact Shade MCP commit, and recaptured the
    `shade-mcp`/`0.2.2`/`2025-06-18` handshake and all 18 tool signatures from
    the configured runtime. The tool names, input schemas, absent output
    schemas, and forbidden task support are unchanged. Audited the Shade MCP
    dependency/release changes and documented its build-time version injection
    plus standalone-drop handshake gate; its tests, typecheck, build, external
    dependency gate, and bare-drop check all passed. Rechecked every MCP-side
    gap; none closed. Recaptured the full eight-call worked transcript in the
    same `0.2.2` session; the seven deterministic responses were byte-for-byte
    unchanged, the FPS sample still passed its threshold, and the results
    continue to expose GAP-024 rather than proving end-to-end backend identity.
    The source-level worked program also reproduced its exact two-pass graph.
  - 2026-08-29 — caught up through noisemaker `c767e481` / shade-mcp
    `ac4c6ba1`: re-audited the two watched device-limit commits and documented
    the expanded capability object, numeric volume-atlas clamping across graph,
    host, and UI paths, WebGL MRT budget probing/error cleanup, and ordered
    full-to-half-float MRT adaptation across WebGL2/WebGPU. Rechecked the
    changed-source evidence for GAP-001/004/005/006/007/016/026; none closed.
    Opened GAP-030 because MRT adaptation mutates graph formats without
    invalidating same-size reused backend textures. Reproduced the worked source
    graph and device-limit regression gates. Shade MCP did not move in this
    source range, so its handshake, 18 tool schemas, historical browser
    transcript, and MCP-side gaps remain pinned unchanged.
  - 2026-08-14 — caught up through noisemaker `f6b22ab3` / shade-mcp
    `ac4c6ba1`: verified that no Noisemaker watched source root changed,
    re-resolved the unpinned MCP package, and recaptured the
    `shade-mcp`/`0.2.1`/`2025-06-18` handshake, all 18 tool schemas, the exact
    two-pass source graph, and the eight-call worked transcript. Re-audited
    the affected MCP contract sources and every MCP-side gap; documented the
    configurable browser/AI timeouts, headless/session lifecycle, restricted
    loopback/opaque-origin CORS, opt-in description image, refreshable effect
    index, and manifest invalidation, narrowed GAP-020 now that pixel parity
    also uses the shared `isError` wrapper, and opened GAP-029 for invalidation
    racing an already in-flight index rebuild.
  - 2026-08-11 — caught up through noisemaker `e1feefa0` / shade-mcp
    `346ee022`: documented the renderer sink and bounded asynchronous frame
    export contracts across WebGL2/WebGPU, rechecked every changed-source gap,
    and opened GAP-028 for pending accepted frames canceled without a terminal
    queue result. Re-resolved the unpinned MCP package; recaptured the
    `shade-mcp`/`0.1.4`/`2025-06-18` handshake, all 18 tool schemas, and the
    eight-call worked transcript after the Node 22/SDK/Zod upgrades.
  - 2026-08-10 — caught up through noisemaker `7cc4894b` / shade-mcp
    `3e531fc6`: re-audited Noisemaker runtime drift; re-resolved the unpinned
    MCP package; recaptured the `shade-mcp`/`0.1.4`/`2025-06-18` handshake,
    all 18 tool signatures, and the worked transcript; narrowed GAP-020 for
    the new whole-call `isError` marker; closed GAP-025.
  - 2026-07-14 — contract instrumented (`dc67827b`) at snapshot noisemaker
    `75507112` / shade-mcp `7fd0d975`: nine surface sections, worked validated
    effect, 9×4 traceability matrix, 26-gap register. Audited clean through
    `478989b6`; checkpoint established at the contract's own snapshot.

<!-- ai-contract-checkpoint:start -->
## AI contract checkpoint

Last good source revision: `61e80cc4cc4fc40fa6c6396bd2f2da2e2ed0dc32`.

The tracked AI contracts were independently audited against that source revision.

- `llms-full.txt`: `ec20487bac1532dda4b017328df86f2380fc43b0`
- `llms.txt`: `4571eb66007cf606c868b79e6d7103b3b39388f7`

```json
{
  "version": 1,
  "repository": "noisefactorllc/noisemaker",
  "branch": "main",
  "last_good": {
    "revision": "61e80cc4cc4fc40fa6c6396bd2f2da2e2ed0dc32",
    "contracts": [
      {
        "path": "llms-full.txt",
        "sha": "ec20487bac1532dda4b017328df86f2380fc43b0"
      },
      {
        "path": "llms.txt",
        "sha": "4571eb66007cf606c868b79e6d7103b3b39388f7"
      }
    ],
    "references": [
      {
        "repository": "noisefactorllc/shade-mcp",
        "branch": "main",
        "revision": "e67a3b474a750c1f187c9b60d9da7a8964f060f9"
      }
    ],
    "verified_at": "2026-10-25T21:02:48.946Z"
  }
}
```
<!-- ai-contract-checkpoint:end -->
