.. _shader-migration:

Migrating Programs and Effects to 2.x
=====================================

In 2.x the scene, the landscape renderer (``render/renderLandscape3d``), the
particle renderers (``render/pointsRender`` and
``render/pointsBillboardRender``), the mesh renderer (``render/meshRender``),
and the lit volume renderer (``render/renderLit3d``) share one program camera
(:ref:`shader-camera`). Along with the unified camera, 2.x introduces core
effect ID moves, canonical input-texture parameter names and unset contracts,
explicit dropdown display ordering, exact integer coercion for discrete
parameters, loop-level and tiling declarations, emitter-level particle
surfaces, the ``shaders`` pragma for pinning 1.x shader editions, and inline
starters with per-instance state scopes. This page
documents how to migrate 1.x programs, scene programs, custom Portable effects,
and host integrations across every landed break.

1.x Programs
------------

How a Program Migrates
^^^^^^^^^^^^^^^^^^^^^^

A host calls ``migrate()`` where it imports a program written for an earlier
release:

.. code-block:: javascript

   import { migrate } from './shaders/src/index.js'

   const { source, report, changed } = migrate(text)

- **The original stays as it was.** ``migrate()`` returns a new text and a
  report, and changes nothing else. It rewrites only the parts of the text that
  a rule changes, so the rest stays as written, comments included.
- **The migration directive.** A program without a ``migration`` directive is
  treated as 1.x and migrated on import. ``migrate()`` writes ``migration <N>``
  after the ``search`` directive (revision 8 covers the unified camera, moved
  effect IDs, discrete integer rounding, input-texture renames,
  ``meshRender`` / ``renderLit3d`` camera migration, merging classic
  ``noise`` into ``synth/noise``, retiring classic ``caustic``,
  ``moodscape``, ``noise3d``, and ``splat`` to ``shaders 1``, and merging
  classic ``shapes`` into ``synth/shape``). A program that
  carries the current revision comes back unchanged, so migrating a migrated
  program changes nothing. Every 2.x DSL example below includes ``migration 8``
  so a host that migrates on import leaves it unchanged. A program at a later
  revision than the engine's also comes back unchanged, and the report says so.
- **The report** is plain data for the host to show or keep. Each entry names
  the effect, its line and the input. An entry with ``kind: 'case'`` is one of
  the cases below, by its number, with the value the migration wrote.
- **The 1.x shaders.** The ``shaders`` directive keeps a program on the 1.x
  shaders, with its 1.x render (:ref:`shader-migration-shaders-pragma`).
  ``migrate()`` leaves a program that declares it unchanged.

What the Migration Writes
^^^^^^^^^^^^^^^^^^^^^^^^^

For each of ``render/renderLandscape3d``, ``render/pointsRender``, and
``render/pointsBillboardRender``, with R the 1.x rotation, F the field of view
below, and f(x) = 1 / tan(x / 2) (see :ref:`shader-migration-mesh-lit-camera`
for ``render/meshRender`` and ``render/renderLit3d``):

.. list-table::
   :header-rows: 1
   :widths: 34 66

   * - 1.x
     - 2.x
   * - ``rotateX``, ``rotateY``, ``rotateZ`` (radians)
     - ``rotation``, in degrees: each value × 180 / π.
   * - ``posX``, ``posY``, ``posZ``
     - ``translation``, in world units: each value / 40.
   * - The fixed camera at Z = 80
     - One ``camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: F,
       height: 2)`` statement for the program.
   * - ``fieldOfView`` and ``viewScale``, in perspective
     - F is the ``fieldOfView`` of the first renderer that can draw in
       perspective, in program order, or 60 when none can. Each renderer gets
       ``zoom`` = ``viewScale`` × f(``fieldOfView``) / f(F), which is
       ``viewScale`` when the renderers agree. The landscape multiplies this by
       its own ``zoom``.
   * - ``viewScale``, particles in ``ortho``
     - ``zoom`` = ``viewScale``.
   * - The landscape's isometric ``ortho`` mode
     - ``viewMode: ortho`` with the isometric ``rotation``
       ``[45, 324.73561, 330]``, a zero ``translation``, and ``zoom`` = the 1.x
       ``zoom`` × 0.567012. ``lightDirection`` is turned by the same rotation.
       The inputs 1.x ignored in this mode are dropped.
   * - ``panX``, ``panY``
     - Unchanged.
   * - The billboard renderer's ``focalDistance``, ``sizeDistance`` and
       ``brightnessDistance``
     - Each value / 40. ``aperture`` is unchanged.
   * - An input the program does not write
     - The converted 1.x default is written, so the program's meaning never
       depends on a 2.x default.

A bound value keeps its binding. Its ``min`` and ``max`` are remapped so that
it takes the same values as before: a ``rotateY: osc(…)`` becomes the y
component of ``rotation``, bound by the same ``osc()``. A ``let`` binding that
several inputs share is copied, one ``let`` for each, and the copies keep
moving together.

What Does Not Migrate Exactly
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

The report names each of these cases by its number, with the value the
migration wrote.

1. **The particles' orthographic stretch.** On a non-square output, 1.x
   stretched ``ortho`` particles to fill the frame. The 2.x orthographic view
   is aspect-correct, so the horizontal framing changes by the aspect.
2. **The landscape's isometric fit on portrait outputs.** 1.x widened the
   isometric view on outputs narrower than about 0.866. The migrated view keeps
   1.x's framing at that aspect and wider, and is narrower than 1.x below it.
3. **A bound field of view** on a renderer that can draw in perspective, beside
   another one that can, or a scene. The binding of the renderer that sets F
   goes to the camera's ``fov``, and every other renderer keeps its fold
   factor at its value at time 0. In a scene program, each such renderer's
   bound field of view is folded at its value at time 0.
4. **A perspective landscape with both ``zoom`` and ``viewScale`` bound.**
   ``zoom`` keeps its binding, and ``viewScale`` is folded in at its value at
   time 0.
5. **A scene program whose 3D renderer has a bound ``rotation`` or
   ``translation``.** The renderer keeps its own bindings, and its framing
   follows the scene's camera.
6. **A value outside its 2.x range,** such as a folded ``zoom`` outside 0.01 to
   100, or a composed ``translation`` beyond ±100 world units under a distant
   scene camera. The value is clamped to its range.
7. **The landscape's geometry output, or composed ``meshRender`` framing.**
   Framing is unchanged, but a later effect that reads the landscape's geometry
   output sees different values (in isometric mode its depth scale, origin, and
   normal frame change; in a scene program its normals are in the world frame),
   and ``render/meshRender`` composed against an existing program camera is
   placed 10 units in front of that camera to preserve 1.x orthographic framing
   and depth range.
8. **Particles in a tiled export.** 1.x gave them no sub-frustum, so their
   tiles did not join. 2.x does, and in ``flat`` mode it offsets the image by
   the tile, as 2D effects do. This case is a correction.
9. **A particle renderer whose bound ``viewMode`` can draw in perspective, with
   a field of view that differs from the one it is folded against:** F, or in
   a scene program the scene camera's ``fov``. Its perspective frames and its
   orthographic frames need different ``zoom`` values. The migration writes the
   perspective one, and the report names the orthographic frames as scaled by
   f(``fieldOfView``) / f(F), or in a scene program by
   f(``fieldOfView``) / f(``fov``). In a scene program this holds even for the
   renderer that sets F: a scene with ``fov: 60`` and a sole particle renderer
   with ``fieldOfView`` 30 is this case.

"At time 0" is the value a binding gives at time 0 with no external input: an
``osc()`` at phase 0, and a ``midi()`` or ``audio()`` with no input, which gives
its ``min``.

Scene Programs
--------------

- **The camera.** A scene's ``camera()`` keeps its keywords, units and
  defaults, and becomes the program camera. A camera whose ``target`` equals
  its ``pos`` was the identity view, and it migrates to that view:
  ``pos: [0, 0, 0]``, ``target: [0, 0, -1]``.
- **A 3D renderer in a scene program** keeps its framing. It first gets the
  values above as if the program had no scene. Its ``rotation`` and
  ``translation`` are then composed with the scene's camera, so every point
  keeps its place relative to the camera, and its ``zoom`` is adjusted for the
  scene's field of view when it can draw in perspective. The cases above that
  apply to its renderer still apply. Cases 3 and 9 fold against the scene
  camera's ``fov``, and cases 5 and 6 arise only in a scene program.
- **The scene's place in the program.** A scene renders at its chain's place
  in the program, so it reads this frame of a surface that an earlier chain
  writes (:ref:`the scene's place in the program <shader-scene-program-order>`).

For Host Developers
-------------------

- **The camera's host API.** ``renderer.camera`` reads and writes the program
  camera (:ref:`shader-camera`). In a scene program, ``sceneTree.camera`` is the
  same object, so a host write to it now moves the landscape and the particles
  too.
- **The view globals.** Every effect pass receives the camera's matrices and
  values (:ref:`shader-camera`).
- **Rendering asynchronously.** ``CanvasRenderer.render()`` returns a promise
  that completes asynchronously for scene programs and paced WebGPU simulations
  (multi-step catch-up, tiled simulation renders, or renders queued behind
  in-flight paced work). Await it before reading the frame. Other 2D programs
  still submit before ``render()`` returns.
- **The scene's place in each frame.** The chains before the scene render
  first, then the scene, then the rest of the frame. A scene that read a
  surface written earlier in the program read its previous frame in 1.x, and
  reads this frame now.
- **Readback order.** ``readPixels()`` returns the image's top row first on both
  backends. On WebGPU this changes the readback of a surface that the texture
  holds bottom row first, a 2D program's surfaces among them.
- **Tiled exports.** The particle renderers use each tile's sub-frustum, so
  their tiles join as the scene's and the landscape's do
  (:doc:`tile-rendering`).

2.x Program and Effect Breaks
-----------------------------

The sections below cover each landed interface break in 2.x with before and
after examples for both DSL programs and Portable v2 effect definitions
(:ref:`portable-format`).

.. _shader-migration-moved-effects:

Moved Effect IDs
^^^^^^^^^^^^^^^^

The following effects moved out of ``classicNoisedeck`` into core namespaces in 2.x,
with no change to their rendered output:

.. list-table::
   :header-rows: 1
   :widths: 50 50

   * - 1.x ID
     - 2.x ID
   * - ``classicNoisedeck/coalesce``
     - ``mixer/coalesce``
   * - ``classicNoisedeck/composite``
     - ``mixer/composite``
   * - ``classicNoisedeck/kaleido``
     - ``filter/kaleido``
   * - ``classicNoisedeck/cellRefract``
     - ``filter/cellRefract``
   * - ``classicNoisedeck/refract``
     - ``filter/refract``

``migrate()`` (revision 2) rewrites calls that resolved to these
``classicNoisedeck`` IDs — whether through ``search`` order, qualified names,
or ``from(classicNoisedeck, …)`` — to ``from(filter, …)`` or
``from(mixer, …)`` while keeping the existing ``search`` directive. Seeded draw
keys remain bound to the original ``classicNoisedeck.*`` name so deterministic
draws stay unchanged. Hand-written 2.x programs may instead add ``filter`` or
``mixer`` to ``search`` and call the effect unqualified.

**Before (1.x):**

.. migration-example moved-effects-before migrate-then-compile-2x

.. code-block:: text

   search synth, classicNoisedeck
   noise().kaleido(sides: 6).write(o0)
   render(o0)

**After (``migrate()`` output in 2.x):**

.. migration-example moved-effects-after compile-2x

.. code-block:: text

   search synth, classicNoisedeck
   migration 9
   noise().from(filter, kaleido(sides: 6)).write(o0)
   render(o0)

.. _shader-migration-input-textures:

Input-Texture Names, Aliases, Category, and Unset Behavior
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

2.x replaces legacy generic surface, volume, and geometry parameter names
(``tex``, ``heightMap``, ``source``, ``geoSource``, ``layer0_tex``–``layer7_tex``,
``zone0_tex``–``zone7_tex``, and the older ``fieldTex`` alias) with
role-specific camelCase names: ``blendTex``, ``displacementTex``, ``depthTex``,
``heightTex``, ``colorTex``, ``uvTex``, ``spriteTex``, ``seedTex``,
``forceTex``, ``baseTex``, ``layer0Tex``–``layer7Tex``,
``zone0Tex``–``zone7Tex``, ``seedVol``, and ``seedGeo``. Existing role-specific
names (such as ``diffuseTex``, ``rTex``, ``gTex``, and ``bTex``) are kept
unchanged.

- **Migration and aliases.** ``migrate()`` (revision 4) rewrites old parameter
  names to their canonical names while preserving seeded draw keys under the
  original name and respecting ``search``-order shadowing when a user or custom
  namespace precedes core. Deprecated parameter aliases remain accepted during
  the transition window until ``2028-06-01``.
- **Category and control.** In a Portable v2 ``definition.json``, every surface
  input declares ``"type": "surface"`` with ``"ui": { "category": "input",
  "control": "surface", … }``.
- **Unset behavior.** Each surface input declares an explicit ``"unset"``
  contract:

  - ``"chain"`` — falls back to the upstream chained ``inputTex``.
  - ``"black"`` — samples transparent black when unset.
  - ``"own"`` — preserves the effect's own state or color when unset.
  - ``"named"`` — defaults to a named global resource (``vol0`` or ``geo0``).

**Before (1.x program using the deprecated ``tex`` alias):**

.. migration-example input-textures-dsl-before migrate-then-compile-2x

.. code-block:: text

   search synth, mixer
   noise().write(o1)
   solid(color: #336699).blendMode(tex: read(o1)).write(o0)
   render(o0)

**After (``migrate()`` output using the canonical ``blendTex`` name):**

.. migration-example input-textures-dsl-after compile-2x

.. code-block:: text

   search synth, mixer
   migration 9
   noise().write(o1)
   solid(color: #336699).blendMode(blendTex: read(o1)).write(o0)
   render(o0)

**Before (1.x ``mixer/blendMode`` parameter declaration):**

.. migration-example input-textures-def-before portable-v2-global

.. code-block:: json

   {
     "tex": {
       "type": "surface",
       "default": "none",
       "ui": {
         "label": "source b"
       }
     }
   }

**After (2.x ``mixer/blendMode`` parameter declaration):**

.. migration-example input-textures-def-after portable-v2-global

.. code-block:: json

   {
     "blendTex": {
       "type": "surface",
       "default": "none",
       "unset": "black",
       "ui": {
         "label": "source b",
         "control": "surface",
         "category": "input"
       }
     }
   }

.. _shader-migration-dropdowns:

Dropdown Display Order
^^^^^^^^^^^^^^^^^^^^^^

Choice parameters in ``definition.json`` map DSL identifiers to shader values
under ``choices`` (or reference a standard table via ``enum``). In 2.x, every
dropdown parameter with more than 8 selectable choices declares an explicit
``"displayOrder"`` array on the global without changing choice names, stored
numeric values, or choice key insertion order. Every selectable choice appears
once in ``displayOrder``, ordered in one of three forms: sorted alphabetically
after any leading ``none``, ``manual``, or ``input`` sentinel; grouped under
non-empty section headers ending with ``:`` while preserving the declared
choice order; or an approved semantic-order exception that preserves the
declared choice order (``synth/noise.type``, ``synth/media.position``,
``synth/media.flip``, and ``filter/flipMirror.mode``). The Portable v2 schema,
normalizer, effect validator, and dropdown catalog check validate and preserve
``displayOrder`` when declared. DSL choice identifiers do not change.

**Before (1.x ``filter/dither`` ``palette`` without ``displayOrder``):**

.. migration-example dropdown-def-before portable-v2-global

.. code-block:: json

   {
     "palette": {
       "type": "int",
       "default": 0,
       "uniform": "palette",
       "choices": {
         "input": 0,
         "monochrome": 1,
         "dotMatrixGreen": 2,
         "amberMonitor": 3,
         "pico8": 4,
         "commodore64": 5,
         "cgaPalette1": 6,
         "zxSpectrum": 7,
         "appleII": 8,
         "ega": 9
       },
       "ui": {
         "label": "palette",
         "control": "dropdown"
       }
     }
   }

**After (2.x ``filter/dither`` ``palette`` with ``displayOrder`` sorted after leading ``input``):**

.. migration-example dropdown-def-after portable-v2-global

.. code-block:: json

   {
     "palette": {
       "type": "int",
       "default": 0,
       "uniform": "palette",
       "choices": {
         "input": 0,
         "monochrome": 1,
         "dotMatrixGreen": 2,
         "amberMonitor": 3,
         "pico8": 4,
         "commodore64": 5,
         "cgaPalette1": 6,
         "zxSpectrum": 7,
         "appleII": 8,
         "ega": 9
       },
       "displayOrder": [
         "input",
         "amberMonitor",
         "appleII",
         "cgaPalette1",
         "commodore64",
         "dotMatrixGreen",
         "ega",
         "monochrome",
         "pico8",
         "zxSpectrum"
       ],
       "ui": {
         "label": "palette",
         "control": "dropdown"
       }
     }
   }

DSL programs keep using the same choice names before and after:

.. migration-example dropdown-dsl-before migrate-then-compile-2x

.. code-block:: text

   search synth, filter
   noise().dither(palette: pico8).write(o0)
   render(o0)

.. migration-example dropdown-dsl-after compile-2x

.. code-block:: text

   search synth, filter
   migration 9
   noise().dither(palette: pico8).write(o0)
   render(o0)

.. _shader-migration-int-params:

Integer Parameters and Rounding
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

Discrete counts, repetitions, octaves, seeds, and mode indices now declare
``"type": "int"`` (with ``"step": 1``) instead of ``"type": "float"`` (with or
without ``"step": 1``).

Because GPU uniforms transport values through 32-bit floats, 2.x enforces an
exact admission and rounding rule on every ``type: "int"`` parameter:

1. Non-finite inputs (``NaN``, ``Infinity``) and inputs whose raw or rounded
   magnitude reaches ``2^24`` (``16777216``) are rejected with diagnostic
   ``S016`` rather than silently clamped.
2. Valid numbers round via IEEE-754 binary64 ``Math.round(x)`` (ties toward
   ``+Infinity``, so ``3.5`` rounds to ``4`` and ``-0.5`` rounds to ``0``).
3. The rounded integer clamps to the parameter's declared ``[min, max]``
   (emitting ``S002`` when clamped), and ``-0`` canonicalizes to ``+0``.

``migrate()`` (revision 3) rewrites fractional numeric literals on promoted
parameters (in positional, keyword, and mixed calls) using the same rounding
and clamping rule. Dynamic expressions (``osc()``, ``rand()``, ``pick()``,
``midi()``, ``audio()``, variables) are left as written and rounded at runtime.

**Before (1.x program with fractional literals on discrete parameters):**

.. migration-example int-params-dsl-before migrate-then-compile-2x

.. code-block:: text

   search synth
   modPattern(repeat1: 3.5, repeat2: 2.4).write(o1)
   osc2d(rotation: -0.4).write(o0)
   render(o0)

**After (``migrate()`` output with exact integer literals):**

.. migration-example int-params-dsl-after compile-2x

.. code-block:: text

   search synth
   migration 9
   modPattern(repeat1: 4, repeat2: 2).write(o1)
   osc2d(rotation: 0).write(o0)
   render(o0)

**Before (1.x ``synth/modPattern`` ``repeat1`` using ``float``):**

.. migration-example int-params-def-before portable-v2-global

.. code-block:: json

   {
     "repeat1": {
       "type": "float",
       "default": 5,
       "min": 0,
       "max": 20,
       "randMin": 3,
       "uniform": "repeat1",
       "ui": {
         "label": "repeat1",
         "category": "layer 1"
       }
     }
   }

**After (2.x ``synth/modPattern`` ``repeat1`` using ``int``):**

.. migration-example int-params-def-after portable-v2-global

.. code-block:: json

   {
     "repeat1": {
       "type": "int",
       "default": 5,
       "min": 0,
       "max": 20,
       "randMin": 3,
       "uniform": "repeat1",
       "ui": {
         "label": "repeat1",
         "category": "layer 1"
       },
       "step": 1
     }
   }

.. _shader-migration-loop-tiling:

Loop Level and Tiling Declarations
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

2.x makes both animation-loop guarantees and tiled-export requirements explicit
in Portable v2 effect definitions (see also :doc:`tile-rendering`).

Loop Level
~~~~~~~~~~

An effect declares ``"loopLevel"`` in ``definition.json``:

- ``"noise"`` (default when omitted) — time-dependent noise and hash terms are
  1-periodic in ``time``, so evaluating ``time = 0`` and ``time = 1`` from
  identical state matches across both backends.
- ``"exact"`` — the full rendered loop is seamless: frame 0 and frame N at
  ``time = 1`` match on both WebGL2 and WebGPU within the cross-backend
  rounding bound.

Wrap ``time`` in 1-periodic functions (such as ``sin(time * TAU)``,
``cos(time * TAU)``, or ``fract(time)``, quantizing speed multipliers to
integers) rather than feeding linear ``time`` into noise or hash functions.

**Before (1.x effect definition omitting ``loopLevel``, defaulting to ``"noise"``):**

.. migration-example loop-def-before portable-v2-loop

.. code-block:: json

   {
     "name": "Example Wave",
     "namespace": "user",
     "func": "exampleWave",
     "globals": {
       "speed": {
         "type": "float",
         "default": 1,
         "min": 0,
         "max": 5,
         "uniform": "speed"
       }
     }
   }

**After (2.x effect definition declaring explicit ``"loopLevel": "exact"``):**

.. migration-example loop-def-after portable-v2-loop

.. code-block:: json

   {
     "name": "Example Wave",
     "namespace": "user",
     "func": "exampleWave",
     "loopLevel": "exact",
     "globals": {
       "speed": {
         "type": "float",
         "default": 1,
         "min": 0,
         "max": 5,
         "uniform": "speed"
       }
     }
   }

Tiling and ``samplingRadius``
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

An effect declares ``"tiling"`` in ``definition.json`` so tiled exports know
whether the effect tiles cleanly and how much border overlap its chain needs:

- ``"exact"`` — each output pixel depends only on that pixel's coordinates
  (honoring ``tileOffset``, ``fullResolution``, and ``renderScale``); zero
  border overlap is required.
- ``"overlap"`` — the effect reads a bounded neighborhood of ``inputTex`` and
  declares ``"samplingRadius"`` using a fixed pixel count
  (``{ "px": 16, "renderScale": true }``), a parameter expression
  (``{ "param": "radius", "scale": 2, "add": 1, "min": 0, "max": 64 }``), or a
  composed ``{ "max": […] }`` / ``{ "sum": […] }`` expression.
- ``"none"`` — the effect cannot tile across sub-rectangles (such as global
  feedback, full-frame reduction, or stateful simulation), paired with a
  ``"tilingReason"`` string.

**Before (illustrative 1.x blur effect with no tiling metadata):**

.. migration-example tiling-def-before portable-v2-tiling

.. code-block:: json

   {
     "name": "Example Blur",
     "namespace": "user",
     "func": "exampleBlur",
     "globals": {
       "radius": {
         "type": "float",
         "default": 4,
         "min": 0,
         "max": 32,
         "uniform": "radius"
       }
     }
   }

**After (illustrative 2.x blur effect with ``tiling`` and ``samplingRadius``):**

.. migration-example tiling-def-after portable-v2-tiling

.. code-block:: json

   {
     "name": "Example Blur",
     "namespace": "user",
     "func": "exampleBlur",
     "tiling": "overlap",
     "samplingRadius": {
       "param": "radius",
       "scale": 2,
       "renderScale": true
     },
     "globals": {
       "radius": {
         "type": "float",
         "default": 4,
         "min": 0,
         "max": 32,
         "uniform": "radius"
       }
     }
   }

A program built from ``exact`` and ``overlap`` effects tiles automatically:

.. migration-example tiling-dsl-before migrate-then-compile-2x

.. code-block:: text

   search synth, filter
   noise().blur(radiusX: 4, radiusY: 4).write(o0)
   render(o0)

.. migration-example tiling-dsl-after compile-2x

.. code-block:: text

   search synth, filter
   migration 9
   noise().blur(radiusX: 4, radiusY: 4).write(o0)
   render(o0)

.. _shader-migration-particles:

Particle Surfaces on ``render/pointsEmit``
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

``render/pointsEmit`` now declares ``heightTex`` and ``diffuseTex``
(``type: "surface"``, ``ui.category: "input"``, ``ui.control: "surface"``,
``unset: "chain"``) and forwards both surfaces down the particle chain to every
downstream particle behavior and both particle renderers
(:ref:`shader-smrticles`).

- **Per-behavior surfaces keep working unchanged.** ``migrate()`` does **not**
  hoist ``heightTex`` or ``diffuseTex`` from downstream behaviors onto
  ``render/pointsEmit``. Existing 1.x programs that pass ``heightTex:`` or
  ``diffuseTex:`` on a downstream behavior (such as ``flow()``) remain valid as
  per-behavior overrides; ``migrate()`` applies only the standard 2.x camera
  migration to ``pointsRender()`` / ``pointsBillboardRender()``.
- **Optional emitter-level wiring (look can differ).** Authoring ``heightTex:``
  or ``diffuseTex:`` on ``pointsEmit()`` is an optional 2.x pattern, not an
  equivalent rewrite of per-behavior inputs: ``pointsEmit(diffuseTex: …)``
  colors particles at spawn for ``pointsRender()`` and
  ``pointsBillboardRender()`` (even with no behavior in between), whereas
  passing ``diffuseTex:`` only on a downstream behavior does not.
- **Local overrides, inline subchains, and isolation.** Passing ``heightTex:``
  or ``diffuseTex:`` on a specific downstream behavior overrides only that
  step; later behaviors in the same chain continue receiving the emitter's
  surfaces. Inline surface subchains (such as ``heightTex: noise()`` or
  ``diffuseTex: solid(color: #ff0000)``) stay live through the last consumer
  without becoming emitter state, and a second ``pointsEmit()`` in the same
  program resets forwarded surfaces cleanly.

**Before (1.x program setting surfaces on a downstream behavior):**

.. migration-example particles-dsl-before migrate-then-compile-2x

.. code-block:: text

   search synth, points, render
   perlin().write(o1)
   noise(colorMode: rgb).write(o2)
   solid().pointsEmit(stateSize: x64).flow(heightTex: read(o1), diffuseTex: read(o2)).pointsRender().write(o0)
   render(o0)

**After (``migrate()`` output — per-behavior surfaces kept unchanged, camera migrated):**

.. migration-example particles-dsl-after compile-2x

.. code-block:: text

   search synth, points, render
   migration 9
   camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)
   perlin().write(o1)
   noise(colorMode: rgb).write(o2)
   solid().pointsEmit(stateSize: x64).flow(heightTex: read(o1), diffuseTex: read(o2)).pointsRender(rotation: vec3(17.188734, 0, 0), translation: vec3(0, 0, 0), zoom: 0.8).write(o0)
   render(o0)

**Optional 2.x emitter-level authoring form (not produced by ``migrate()``; look can differ):**

.. migration-example particles-dsl-emitter compile-2x

.. code-block:: text

   search synth, points, render
   migration 9
   perlin().write(o1)
   noise(colorMode: rgb).write(o2)
   solid().pointsEmit(stateSize: x64, heightTex: read(o1), diffuseTex: read(o2)).flow().pointsRender().write(o0)
   render(o0)

Unset Sampling Behavior
~~~~~~~~~~~~~~~~~~~~~~~

When ``heightTex`` or ``diffuseTex`` is omitted (or set to ``none``) on
``render/pointsEmit``, the emitter falls back to its upstream chained input
(``unset: "chain"``) and downstream behaviors keep their own unset contract.
``points/life`` declares ``unset: "own"`` on ``diffuseTex``, keeping each
particle's birth color (or type color when ``useTypeColor`` is enabled) when
``diffuseTex`` is unset.

.. _shader-migration-mesh-lit-camera:

Camera Inputs of ``meshRender`` and ``renderLit3d``
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

``render/meshRender`` and ``render/renderLit3d`` share the unified program
camera (:ref:`shader-camera`) alongside ``render/renderLandscape3d``,
``render/pointsRender``, and ``render/pointsBillboardRender``. ``migrate()``
(revision 5) converts 1.x camera inputs on both renderers:

- **``render/meshRender``.** Per-axis ``offsetX``, ``offsetY``, and ``offsetZ``
  consolidate into ``offset`` (``vec3``); ``rotateX``, ``rotateY``, and
  ``rotateZ`` negate from 1.x's transposed matrices into right-handed degrees
  in ``rotation`` (``vec3``); ``posX`` and ``posY`` map into ``translation``
  (``vec3``); and ``viewScale`` maps into the orthographic program camera's
  ``height`` (``2 / viewScale`` for mesh-only programs with a literal
  ``viewScale``, pairing with ``camera(pos: [0, 0, 10], …)`` and ``zoom: 1``)
  or into folded ``zoom``. Against an existing program camera (whether already
  declared in the program or emitted by ``migrate()`` for another renderer),
  ``meshRender`` is composed 10 units in front of that camera to preserve 1.x
  orthographic framing and depth range (recorded in the migration report).
  Mixing a legacy ``meshRender`` with a perspective renderer fails safely,
  preserving the original program and naming the conflicting renderer.
- **``render/renderLit3d``.** Literal ``cameraPosition`` migrates into a rigid
  model transform (``rotation`` and ``translation``) and image ``zoom`` against
  the program camera, rotating literal ``lightDirection`` by the same model
  rotation while leaving ``orbitSpeed`` unchanged. A bound, positional, or
  origin-interior (``|cameraPosition * 3.5| < 0.001``) ``cameraPosition``
  cannot convert into a rigid exterior view; ``migrate()`` preserves the
  original program and records the reason in the report.

**Before (1.x ``meshRender`` and ``renderLit3d`` camera inputs):**

.. migration-example mesh-camera-before migrate-then-compile-2x

.. code-block:: text

   search render
   meshLoader().meshRender(rotateX: 20, rotateY: -30, offsetX: 0.35, offsetY: 0.2, viewScale: 1.5).write(o0)
   render(o0)

.. migration-example lit3d-camera-before migrate-then-compile-2x

.. code-block:: text

   search synth3d, render
   noise3d().renderLit3d(cameraPosition: [0, 0.25, 1], orbitSpeed: 0).write(o0)
   render(o0)

**After (``migrate()`` output on the unified program camera):**

.. migration-example mesh-camera-after compile-2x

.. code-block:: text

   search render
   migration 9
   camera(pos: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 1.333333)
   meshLoader().meshRender(offset: vec3(0.35, 0.2, 0), rotation: vec3(-20, 30, 0), translation: vec3(0, 0, 0), zoom: 1).write(o0)
   render(o0)

.. migration-example lit3d-camera-after compile-2x

.. code-block:: text

   search synth3d, render
   migration 9
   camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)
   noise3d().renderLit3d(rotation: vec3(14.036243, 0, 0), translation: vec3(0, 0, -1.607717), zoom: 1.154701, lightDirection: vec3(0.408248, 0.19803, 0.891133), orbitSpeed: 0).write(o0)
   render(o0)

.. _shader-migration-shaders-pragma:

Pinning 1.x Shaders with the ``shaders`` Pragma
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

A 1.x program that should keep its 1.x shader catalog and 1.x rendering
behavior without migrating to 2.x can declare a ``shaders`` header directive
after ``search`` and before the first statement (see :ref:`shader-language`).
A program has at most one ``shaders`` directive, in any order alongside
``gamut``, ``seed``, and ``migration``. Version parts forbid leading zeros.

.. list-table::
   :header-rows: 1
   :widths: 24 24 52

   * - Form
     - Resolution Path
     - Semantics
   * - ``shaders 1``
     - ``/1/``
     - Floating 1.x line (latest compatible 1.x shader bundle).
   * - ``shaders 1.0``
     - ``/1.0/``
     - Floating 1.0 minor line (latest patch on the 1.0 series).
   * - ``shaders 1.0.353``
     - ``/1.0.353/``
     - Exact pinned 1.x release (immutable shader bundle).

- **Forward migration leaves pragma programs unchanged.** Calling ``migrate()``
  on a program that carries a ``shaders`` directive returns ``changed: false``
  and preserves the program text verbatim.
- **Isolated edition loading.** On the web, the renderer fetches the requested
  1.x line or release from the shader CDN into an isolated edition store so
  2.x registries (``effects``, ``ops``, enums, aliases, and starter ops) are
  never mutated. Offline and bundled hosts can supply 1.x shader bundles
  directly through ``legacyShadersProvider`` (a function, ``Map``, or plain
  object keyed by version or ``'*'``).
- **Wide gamut compatibility.** A program may pair ``shaders`` with
  ``gamut p3`` to run 1.x shaders with Display P3 presentation.

**Before (unpinned 1.x program, rewritten by ``migrate()`` for 2.x):**

.. migration-example shaders-pragma-before migrate-then-compile-2x

.. code-block:: text

   search synth, filter
   modPattern(repeat1: 3.5).bloom().write(o0)
   render(o0)

**After (floating 1.x line — ``migrate()`` leaves the program unchanged):**

.. migration-example shaders-pragma-major shaders-pragma-1x

.. code-block:: text

   search synth, filter
   shaders 1
   modPattern(repeat1: 3.5).bloom().write(o0)
   render(o0)

**After (floating minor line):**

.. migration-example shaders-pragma-minor shaders-pragma-1x

.. code-block:: text

   search synth, filter
   shaders 1.0
   modPattern(repeat1: 3.5).bloom().write(o0)
   render(o0)

**After (exact pinned release with wide gamut):**

.. migration-example shaders-pragma-patch shaders-pragma-1x

.. code-block:: text

   search synth, filter
   shaders 1.0.353
   gamut p3
   modPattern(repeat1: 3.5).bloom().write(o0)
   render(o0)

.. _shader-migration-inline-starters:

Inline Starters and Per-Instance State Scopes
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

In 1.x, starter effects had to begin a chain (``S005`` rejected a starter
placed after another effect), and effects with identically named internal
``global_*`` textures could collide across a program. 2.x permits inline
starters and isolates every stateful instance's buffers and sizes unless
effects explicitly declare a cooperating group.

Inline Starters
~~~~~~~~~~~~~~~

- **Allowed inline in a chain.** ``S005`` no longer rejects a starter after the
  first position in a chain.
- **First unset input of matching kind.** The upstream chain's output fills the
  inline starter's first unset input of matching kind in definition order: a 2D
  image fills a surface input, a 3D volume fills a ``volume`` input, and the
  geometry carried by a 3D chain fills a ``geometry`` input.
- **Authored inputs are never replaced.** Any input passed explicitly in the
  call stays bound as written, and the upstream image moves to the next unset
  input of matching kind. A starter with no unset input of that kind replaces
  the chain's image.
- **Isolated size parameters.** An inline starter owns its own size parameters:
  an inline 3D starter's ``volumeSize`` applies only to that starter and does
  not alter its parent chain's volume dimensions.

**Before (1.x program splitting chains with ``write()`` and ``read()``):**

.. migration-example inline-starters-before migrate-then-compile-2x

.. code-block:: text

   search synth
   noise().write(o1)
   cellularAutomata(seedTex: read(o1)).write(o0)
   render(o0)

**After (2.x inline starter with stable element identity):**

.. migration-example inline-starters-after compile-2x

.. code-block:: text

   search synth
   migration 9
   noise().cellularAutomata(_id: "ca").write(o0)
   render(o0)

Per-Instance State Scopes and ``cooperatingGroups``
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

- **Per-instance ownership.** Every stateful effect instance owns its internal
  state textures and size parameters, keyed by the element's ``_id`` and
  resolved op name (for example ``id_ca@synth.cellularAutomata``). Adding
  ``_id: "..."`` preserves that owner across live edits such as inserting an
  earlier chain, inserting an upstream filter, or reordering chains.
- **No sharing by coincidental name.** Two instances of the same stateful
  effect, or 2D and 3D effects that internally name a buffer ``global_ca_state``
  or ``global_rd_state``, keep completely separate state buffers even inside
  the same chain.
- **Explicit cooperating groups.** Effects share state across instances only
  when each participating effect declares a matching entry in
  ``"cooperatingGroups"`` with ``"group"``, ``"role"`` (``"owner"``,
  ``"writer"``, ``"reader"``, ``"reader-writer"``, or ``"host-filled"``), and
  ``"resources"`` mapping each shared ``global_*`` texture name to ``"read"``,
  ``"write"``, ``"read-write"``, or ``"host-filled"``. Built-in cooperating
  groups are ``"loop"`` (``render/loopBegin`` and ``render/loopEnd`` sharing
  ``global_accum``), ``"mesh"`` (``render/meshLoader`` and
  ``render/meshRender`` sharing ``global_mesh0_positions`` and
  ``global_mesh0_normals``), and ``"particles"`` (``render/pointsEmit`` as
  ``owner`` with particle behaviors as ``reader-writer`` and particle renderers
  as ``reader`` sharing ``global_xyz``, ``global_vel``, and ``global_rgba``,
  while each behavior and renderer keeps its own private state buffers
  isolated per instance).

**2D and 3D cellular automata chained together with isolated per-instance state and sizes:**

.. migration-example state-scopes-dsl-after compile-2x

.. code-block:: text

   search synth, synth3d
   migration 9
   cellularAutomata(_id: "ca2d").cellularAutomata3d(_id: "ca3d", volumeSize: x32).write3d(vol0, geo0)
   solid().write(o0)
   render(o0)

**Before (1.x effect definition relying on an implicit ``global_accum`` name):**

.. migration-example cooperating-groups-def-before portable-v2-cooperating

.. code-block:: json

   {
     "name": "Example Loop Writer",
     "namespace": "user",
     "func": "exampleLoopWriter",
     "textures": {
       "global_accum": {
         "width": "screen",
         "height": "screen",
         "format": "rgba16f"
       }
     }
   }

**After (2.x effect definition declaring an explicit ``cooperatingGroups`` entry):**

.. migration-example cooperating-groups-def-after portable-v2-cooperating

.. code-block:: json

   {
     "name": "Example Loop Writer",
     "namespace": "user",
     "func": "exampleLoopWriter",
     "textures": {
       "global_accum": {
         "width": "screen",
         "height": "screen",
         "format": "rgba16f"
       }
     },
     "cooperatingGroups": [
       {
         "group": "loop",
         "role": "writer",
         "resources": {
           "global_accum": "write"
         }
       }
     ]
   }

.. _shader-migration-classic-noise-merge:

Merging Classic ``noise`` into ``synth/noise``
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

In 2.x, ``classicNoisedeck/noise`` leaves the catalog and merges into
``synth/noise``. ``synth/noise`` gains the ``srgb``, ``oklab``, and ``hsv``
color modes together with ``hueRotation`` and ``hueRange`` (using a
compile-time ``COLOR_MODE`` define), while keeping its existing ``mono`` and
``rgb`` defaults and outputs.

``migrate()`` (revision 6) rewrites calls that resolved to
``classicNoisedeck/noise`` — whether via ``search`` order or
``from(classicNoisedeck, noise(…))`` — while leaving calls that already resolve
to ``synth/noise`` untouched:

.. list-table::
   :header-rows: 1
   :widths: 36 64

   * - 1.x ``classicNoisedeck/noise``
     - 2.x ``synth/noise`` + chain
   * - ``xScale``, ``yScale``
     - ``scaleX``, ``scaleY``
   * - ``speed`` (float)
     - ``speed`` (integer, rounded by the discrete-integer rule)
   * - Omitted ``colorMode``
     - Explicit ``colorMode: hsv`` (preserving classic's default instead of
       ``synth/noise``'s ``rgb`` default)
   * - ``colorMode: mono``, ``srgb``, ``oklab``, ``hsv``
     - Same mode on ``synth/noise``
   * - ``colorMode: 5`` (legacy unlisted)
     - ``colorMode: hsv`` with ``hueRotation`` doubled mod 360 (``358`` when
       omitted) and ``ridges`` removed to match the classic shader's second hue
       rotation and skipped ridge pass; a non-literal ``hueRotation`` fails
       under M3 and preserves the original program
   * - ``colorMode: linearRgb`` (``1``)
     - Fails under M3 and preserves the original program (classic's
       ``srgbToLinear`` conversion and hue rotation have no ``synth/noise``
       equivalent)
   * - ``refractAmt`` (non-zero or bound)
     - Chained ``filter/refract``: ``.refract(amount: …)`` (``refractMode`` is
       dropped)
   * - ``kaleido`` (> 1 or bound) and ``metric``
     - Chained ``filter/kaleido``: ``.kaleido(sides: …, metric: …, speed: 0)``
       (explicit ``speed: 0`` preserves static classic folding)
   * - ``colorMode: palette`` with ``palette``, ``cyclePalette``,
       ``rotatePalette``, ``repeatPalette``
     - ``colorMode: mono`` on ``synth/noise`` followed by chained
       ``.palette(index: …, rotation: …, offset: …, repeat: …)`` with explicit
       classic defaults (``index: fiveG``, ``rotation: fwd``) when omitted

Programs with a dynamic ``colorMode`` binding or explicit non-default
``paletteMode`` / palette-coefficient overrides fail migration without
modifying the source, keeping the original program intact and naming the
unsupported input in the report. Seeded or randomized programs preserve legacy
``classicNoisedeck.noise`` draw keys via ``_drawOp: "classicNoisedeck.noise"``
without altering existing ``synth/noise`` draw keys.

**Before (1.x program using ``classicNoisedeck/noise`` with refraction, kaleidoscope, and palette):**

.. migration-example classic-noise-merge-before migrate-then-compile-2x

.. code-block:: text

   search synth, filter, classicNoisedeck
   from(classicNoisedeck, noise(type: simplex, xScale: 40, yScale: 60, refractAmt: 35, kaleido: 6, metric: hexagon, colorMode: palette, palette: afterimage, rotatePalette: 12.6, repeatPalette: 2)).write(o0)
   render(o0)

**After (``migrate()`` output in 2.x):**

.. migration-example classic-noise-merge-after compile-2x

.. code-block:: text

   search synth, filter, classicNoisedeck
   migration 9
   from(synth, noise(type: simplex, scaleX: 40, scaleY: 60, colorMode: mono)).refract(amount: 35).kaleido(sides: 6, metric: hexagon, speed: 0).palette(index: afterimage, rotation: fwd, offset: 13, repeat: 2).write(o0)
   render(o0)

.. _shader-migration-retired-classic-effects:

Retiring Classic ``caustic``, ``moodscape``, ``noise3d``, and ``splat``
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

In 2.x, ``classicNoisedeck/caustic``, ``classicNoisedeck/moodscape``,
``classicNoisedeck/noise3d``, and ``classicNoisedeck/splat`` leave the 2.x
catalog. Rather than rewriting programs that call them onto 2.x replacements,
``migrate()`` (revision 7) keeps them on the 1.x shaders by inserting
``shaders 1`` after ``search`` without applying any other migration rule or
writing a ``migration`` directive.

- **Pragma-first short-circuit.** When a 1.x program (no ``migration``
  directive and no ``shaders`` directive) contains any call that resolves to
  one of the retired effects — whether via ``search`` order, qualified names,
  or ``from(classicNoisedeck, …)`` — ``migrate()`` inserts ``shaders 1`` and
  leaves the rest of the program verbatim, recording each retired effect in the
  report.
- **Disambiguation for ``noise3d``.** Calls that resolve to ``synth3d/noise3d``
  remain on 2.x and migrate normally; only calls that resolve to
  ``classicNoisedeck/noise3d`` trigger the ``shaders 1`` pragma rule.
- **Partially migrated programs fail safely.** If a program already carries an
  earlier ``migration`` directive (for example ``migration 1`` through
  ``migration 6``) and still calls a retired effect, ``migrate()`` returns
  ``changed: false``, leaves ``source`` unchanged, and records a
  ``kind: 'failed'`` entry in ``report`` naming every retired effect rather
  than silently mixing 2.x rewrites with ``shaders 1``.

**Before (1.x program using ``classicNoisedeck/caustic``):**

.. migration-example retired-classic-effects-before migrate-to-shaders-pragma-1x

.. code-block:: text

   search classicNoisedeck
   caustic(scale: 75).write(o0)
   render(o0)

**After (``migrate()`` output pinned to the 1.x shaders):**

.. migration-example retired-classic-effects-after shaders-pragma-1x-retired

.. code-block:: text

   search classicNoisedeck
   shaders 1
   caustic(scale: 75).write(o0)
   render(o0)

.. _shader-migration-classic-shapes-merge:

Merging Classic ``shapes`` into ``synth/shape``
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

In 2.x, ``classicNoisedeck/shapes`` leaves the catalog and merges into
``synth/shape`` with a chained ``filter/palette``. The eight core parameters of
``synth/shape`` keep their names, and ``speedA`` and ``speedB`` narrow from
``float`` to ``int`` by the discrete-integer rounding rule.

``migrate()`` (revision 8) rewrites calls that resolved to
``classicNoisedeck/shapes`` — whether via ``search`` order or
``from(classicNoisedeck, shapes(…))`` — while leaving existing ``synth/shape``
calls untouched:

.. list-table::
   :header-rows: 1
   :widths: 36 64

   * - 1.x ``classicNoisedeck/shapes``
     - 2.x ``synth/shape`` + chain
   * - ``loopAOffset``, ``loopBOffset``, ``loopAScale``, ``loopBScale``,
       ``seed``, ``wrap``
     - Same parameter names on ``synth/shape``
   * - ``speedA``, ``speedB`` (float)
     - ``speedA``, ``speedB`` (integer, rounded by the discrete-integer rule)
   * - Omitted ``palette``
     - Chained ``.palette(index: sulphur, rotation: fwd)`` (preserving
       classic's default palette and forward cycling)
   * - ``palette: none`` (or ``0``)
     - ``synth/shape`` alone with no chained ``filter/palette``
   * - ``palette``, ``cyclePalette``, ``rotatePalette``, ``repeatPalette``
     - Chained ``.palette(index: …, rotation: …, offset: …, repeat: …)``
       (``cyclePalette`` maps ``off``/``0`` → ``none``,
       ``forward``/``1``/omitted → ``fwd``, ``backward``/``-1`` → ``back``;
       fractional ``rotatePalette`` and ``repeatPalette`` round to integers)

Programs with an explicit non-default ``paletteMode`` or explicit
cosine-palette coefficient overrides (``paletteOffset``, ``paletteAmp``,
``paletteFreq``, ``palettePhase``) or an out-of-range numeric ``palette`` fail
migration without modifying the source, keeping the original program intact and
naming the unsupported input in the report. Seeded or randomized programs
preserve legacy ``classicNoisedeck.shapes`` draw keys via
``_drawOp: "classicNoisedeck.shapes"`` without altering existing ``synth/shape``
draw keys.

**Before (1.x program using ``classicNoisedeck/shapes``):**

.. migration-example classic-shapes-merge-before migrate-then-compile-2x

.. code-block:: text

   search synth, filter, classicNoisedeck
   shapes(loopAOffset: square, loopBOffset: diamond, loopAScale: 25, loopBScale: 40, speedA: 50.4, speedB: -24.6, wrap: true, palette: netOfGems, cyclePalette: backward, rotatePalette: 15.2, repeatPalette: 2).write(o0)
   render(o0)

**After (``migrate()`` output in 2.x):**

.. migration-example classic-shapes-merge-after compile-2x

.. code-block:: text

   search synth, filter, classicNoisedeck
   migration 9
   shape(loopAOffset: square, loopBOffset: diamond, loopAScale: 25, loopBScale: 40, speedA: 50, speedB: -25, wrap: true).palette(index: netOfGems, rotation: back, offset: 15, repeat: 2).write(o0)
   render(o0)

.. _shader-migration-classic-cellnoise-merge:

Merging Classic ``cellNoise`` into ``synth/cell``
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

In 2.x, ``classicNoisedeck/cellNoise`` leaves the catalog and merges into
``synth/cell`` with an optional chained ``filter/invert`` or
``filter/palette``. The core cellular parameters keep their names, ``smooth``
renames to ``cellSmooth``, and ``speed`` and ``seed`` coerce literal floats to
integers by the discrete-integer rounding rule.

``migrate()`` (revision 9) rewrites calls that resolved to
``classicNoisedeck/cellNoise`` — whether via ``search`` order or
``from(classicNoisedeck, cellNoise(…))`` — while leaving existing
``synth/cell`` calls untouched:

.. list-table::
   :header-rows: 1
   :widths: 36 64

   * - 1.x ``classicNoisedeck/cellNoise``
     - 2.x ``synth/cell`` + chain
   * - ``shape``, ``scale``, ``cellScale``, ``variation``, ``speed``, ``seed``
     - Same parameter names on ``synth/cell`` (``speed`` and ``seed`` round
       literal floats to integers)
   * - ``smooth``
     - ``cellSmooth`` on ``synth/cell``; omitted ``smooth`` emits explicit
       ``cellSmooth: 11`` to preserve classic's default instead of
       ``synth/cell``'s ``0``
   * - ``colorMode: mono`` (or ``0`` / omitted)
     - ``synth/cell`` alone with no chained color filter
   * - ``colorMode: monoInverse`` (or ``1``)
     - Chained ``.invert()``
   * - ``colorMode: palette`` (or ``2``)
     - Chained ``.palette(index: …, rotation: …, offset: …, repeat: …)``
       (omitted ``palette`` emits ``index: netOfGems``; ``cyclePalette`` maps
       ``off``/``0`` → ``none``, ``forward``/``1``/omitted → ``fwd``,
       ``backward``/``-1`` → ``back``; fractional ``rotatePalette`` and
       ``repeatPalette`` round to integers)

Programs that pass the removed texture-influence inputs (``tex``,
``texInfluence``, ``texIntensity``), a dynamic or unknown ``colorMode``, an
explicit non-default ``paletteMode`` or cosine-palette coefficient overrides
(``paletteOffset``, ``paletteAmp``, ``paletteFreq``, ``palettePhase``), or an
out-of-range numeric ``palette`` fail migration without modifying the source,
keeping the original program intact and naming every unsupported input in the
report. Seeded or randomized programs preserve legacy
``classicNoisedeck.cellNoise`` draw keys (including ``smooth`` and moved
``filter/palette`` parameters) and downstream filter occurrence counts via
``_drawOp: "classicNoisedeck.cellNoise"`` without altering existing
``synth/cell`` draw keys.

**Before (1.x program using ``classicNoisedeck/cellNoise``):**

.. migration-example classic-cellnoise-merge-before migrate-then-compile-2x

.. code-block:: text

   search synth, filter, classicNoisedeck
   cellNoise(shape: hexagon, scale: 60, cellScale: 50, smooth: 20, variation: 40, speed: 2, colorMode: palette, palette: barstow, cyclePalette: backward, rotatePalette: 15.2, repeatPalette: 2).write(o0)
   render(o0)

**After (``migrate()`` output in 2.x):**

.. migration-example classic-cellnoise-merge-after compile-2x

.. code-block:: text

   search synth, filter, classicNoisedeck
   migration 9
   cell(shape: hexagon, scale: 60, cellScale: 50, cellSmooth: 20, variation: 40, speed: 2).palette(index: barstow, rotation: back, offset: 15, repeat: 2).write(o0)
   render(o0)
