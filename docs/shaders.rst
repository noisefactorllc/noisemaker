Shaders
=======

Noisemaker's GPU rendering engine. Dual WebGL2 and WebGPU backends, a composable DSL for building effect chains, a growing library of shader effects, :doc:`Portable effect packages <shaders/portable-packages>` (:ref:`specification <portable-format>`), and a preview :ref:`3D scene graph <shader-scene>` that renders into the same chains.

.. raw:: html

   <div class="shader-viewer-container">
     <div class="shader-viewer-example">
       <div class="shader-viewer-canvas-wrapper">
         <canvas class="shader-viewer-canvas" width="384" height="384"></canvas>
         <pre class="shader-viewer-dsl-overlay"></pre>
         <button class="shader-viewer-random">Random</button>
         <div class="shader-viewer-loading">Loading...</div>
       </div>
       <div class="shader-viewer-controls">
         <div class="shader-viewer-select-wrapper">
           <label for="shader-effect-select">Effect</label>
           <select class="shader-viewer-select" id="shader-effect-select">
             <option>Loading effects...</option>
           </select>
         </div>
         <div class="shader-viewer-params-label">Parameters</div>
         <div class="shader-viewer-params">
           <!-- Dynamic controls will be inserted here -->
         </div>
       </div>
     </div>
   </div>
   <style>
   .shader-viewer-canvas-wrapper {
     position: relative;
   }
   .shader-viewer-dsl-overlay {
     position: absolute;
     top: 8px;
     left: 8px;
     right: 8px;
     margin: 0;
     padding: 0;
     background: transparent;
     font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace;
     font-size: 11px;
     line-height: 1.4;
     pointer-events: none;
     z-index: 10;
     overflow: visible;
     white-space: pre-wrap;
     word-wrap: break-word;
   }
   .shader-viewer-dsl-overlay span {
     background: rgba(0, 0, 0, 0.7);
     color: #fff;
     padding: 2px 4px;
     display: inline;
     box-decoration-break: clone;
     -webkit-box-decoration-break: clone;
   }
   </style>
   <script src="/_static/noisemaker-shaders-core.min.js"></script>
   <script src="/_static/shader-viewer.js"></script>

.. toctree::
   :maxdepth: 2

   shaders/integration
   shaders/effect-i18n
   shaders/specs
   shaders/camera
   shaders/migration
   shaders/features
   case-studies

Project Structure
-----------------

Shader development lives under ``shaders/``:

.. code-block:: text

   shaders/
   ├── src/                      # Runtime, compiler, and backend code
   ├── portable/                 # Portable v2 JSON Schema, workspace codec, worked examples, host providers
   ├── effects/                  # Effect definitions
   │   ├── synth/                # 2D generators
   │   ├── filter/               # Image processors
   │   ├── mixer/                # Blend/composite effects
   │   ├── render/               # Rendering utilities (pointsEmit, pointsRender)
   │   ├── points/               # Particle/agent simulations
   │   ├── synth3d/              # 3D volumetric generators
   │   ├── filter3d/             # 3D volumetric processors
   │   ├── classicNoisedeck/     # Ported complex shaders
   │   └── manifest.json         # Auto-generated effect registry
   └── tests/                    # Test suites
   demo/
   └── shaders/                  # Interactive development UI and Portable package viewer (package.html)

The engine prepares these directories from the revision in ``hub.json``.
The `Hub source catalog <https://github.com/noisefactorllc/hub/tree/main/shaders/effects>`_
owns the Portable definitions, backend programs and optional help.
A prepared effect directory contains the following files.

.. code-block:: text

   effects/filter/blur/
   ├── definition.json          # Portable v2 effect declaration
   ├── definition.js            # Generated runtime module wrapper
   ├── glsl/                    # WebGL 2 shaders
   ├── wgsl/                    # WebGPU shaders
   └── help.md                  # Optional documentation

Double Buffering
----------------

Global surfaces (``o0``-``o7``, ``geo0``-``geo7``) are double-buffered. Each has a read buffer and write buffer that swap at frame end.

**Display surfaces** (``o0``-``o7``) swap normally—previous frame's write becomes current frame's read.

**State surfaces** (textures with names containing ``xyz``, ``vel``, ``rgba``, ``trail``, or ``state``) persist their bindings for simulation continuity.

See ``createSurfaces()`` and ``swapBuffers()`` in ``shaders/src/runtime/pipeline.js``.

Multi-Pass Effects
------------------

Use internal textures (prefixed with ``_``) to chain passes.

**Example:** ``filter/blur`` uses ``_blurTemp`` as intermediate storage between horizontal and vertical blur passes.

**Pattern:**

1. Define an internal texture in ``textures: { _temp: { ... } }``
2. Pass 1 writes to ``_temp``
3. Pass 2 reads from ``_temp`` and writes to ``outputTex``

Feedback Effects
----------------

Read from previous output by copying to an internal texture each frame.

**Example:** ``filter/feedback`` uses ``_selfTex``:

1. Main pass reads ``inputTex`` + ``_selfTex``, writes to ``outputTex``
2. Copy pass copies ``outputTex`` to ``_selfTex`` for next frame

Iteration
---------

Use ``repeat: "uniformName"`` to run a pass multiple times per frame.

The simulate pass in ``synth/reactionDiffusion`` sets ``repeat: "iterations"``. The pipeline swaps buffers when a pass reads and writes the same texture.

Agent-Based Effects
-------------------

In 2.x each effect instance owns its state textures, including those with a
``global_`` prefix. Effects that share state declare the group, role and
access to each shared texture in ``cooperatingGroups``.

In ``pointsEmit().physarum().pointsRender()`` the effects participate in the
``particles`` group.

- ``pointsEmit`` owns ``global_xyz``, ``global_vel`` and ``global_rgba``.
- ``physarum`` reads and updates all three textures.
- ``pointsRender`` reads ``global_xyz`` and ``global_rgba`` and draws into its
  own ``global_points_trail`` texture.

**MRT (Multiple Render Targets):** Use ``drawBuffers: N`` for passes writing multiple textures.

**Points rendering:** Use ``drawMode: "points"`` and ``blend: true`` for scatter operations.

See: ``render/pointsEmit``, ``render/pointsRender``, ``points/physarum``

Running Tests
-------------

In the Noisemaker checkout, build the runtime and the effect bundles selected
by ``hub.json``. Point the renderer tests at that output.

.. code-block:: bash

   npm run bundle:shaders
   export SHADE_EFFECTS_DIR="$PWD/dist/effects"
   npm run test:shaders

The `Hub workflow <https://github.com/noisefactorllc/hub/blob/main/.github/workflows/deploy.yml>`_
runs the effect tests. It checks out the compiler named in ``engine.json``
and runs ``node tools/prepare-tests.mjs`` to assemble the catalog, tests and
fixtures. In that job's ``engine`` directory, select a specific effect or
namespace with the test harness.

.. code-block:: bash

   node shaders/tests/test-harness.js --effects synth/noise --backend webgl2
   node shaders/tests/test-harness.js --effects "synth/*" --backend webgpu

Development Workflow
--------------------

Install the engine dependencies and prepare the exact Hub revision before using
the demo or Shade against a source checkout.

.. code-block:: bash

   npm ci
   npm run prepare:effects
   npm run dev

Open ``/demo/shaders/`` on the development server. The preparation command
generates wrappers and a manifest from the selected Portable definitions.
Set ``NOISEMAKER_HUB_REPO`` to a local Hub checkout to read the same Git
objects offline. Uncommitted edits in that checkout remain private.

Edit ``definition.json``, GLSL, WGSL and shared includes in Hub. Use the
``user`` namespace for scratch work only. For a catalog update, select the
reviewed Hub commit in the engine's ``hub.json`` and run the preparation
command again. It preserves local edits by refusing to replace a modified
catalog.

.. code-block:: bash

   npm run bundle:shaders

Downstream Integration
----------------------

Use the core, manifest and effect bundles from the same qualified 2.x
release. For a source build, the engine's Hub pin selects the catalog.
The distribution contains inlined shared shader code and its own manifest
in ``dist/effects/``. Keep that manifest with its bundles.
