.. _shader-integration:

Shader Pipeline Integration
===========================

This guide shows how to integrate Noisemaker's shader engine with your own UI. It separates rendering, state, and UI. You can use its shader pipeline without a frontend framework.

For release artifacts and versioning, see :doc:`../releases`.

Architecture
------------

::

    ┌─────────────────────────────────────────────────────────────┐
    │                     Your Application                        │
    ├─────────────────────────────────────────────────────────────┤
    │                                                             │
    │   ┌──────────────┐    ┌──────────────┐    ┌──────────────┐  │
    │   │  Your UI     │───▶│ ProgramState │───▶│CanvasRenderer│  │
    │   │  (React,     │◀───│  (state)     │◀───│ (shader)     │  │
    │   │   Vue, etc)  │    │              │    │              │  │
    │   └──────────────┘    └──────────────┘    └──────────────┘  │
    │                              │                    │         │
    │                              ▼                    ▼         │
    │                       ┌─────────────────────────────┐       │
    │                       │       DSL Compiler          │       │
    │                       │  (compile, unparse, etc)    │       │
    │                       └─────────────────────────────┘       │
    └─────────────────────────────────────────────────────────────┘

.. list-table::
   :header-rows: 1
   :widths: 20 40 20

   * - Component
     - Purpose
     - Required?
   * - **CanvasRenderer**
     - WebGL2 or WebGPU shader pipeline
     - Yes
   * - **ProgramState**
     - Centralized state with event-driven updates
     - Recommended
   * - **DSL Compiler**
     - Parse and generate effect chain text
     - For DSL workflows

Installation
------------

CDN (recommended)
^^^^^^^^^^^^^^^^^

Import the module directly from the CDN. For a 2.x prerelease, use the full published version for both the core module and the effect bundles. These examples use ``2.0.0-pre.52``.

.. code-block:: javascript

    const SHADER_CDN = 'https://shaders.noisedeck.app/2.0.0-pre.52'

    const { CanvasRenderer, ProgramState, compile, unparse, getEffect } =
        await import(`${SHADER_CDN}/noisemaker-shaders-core.esm.min.js`)

Add a preconnect hint in your HTML for faster loading:

.. code-block:: html

    <link rel="preconnect" href="https://shaders.noisedeck.app" crossorigin>

The CDN serves per-effect bundles from ``${SHADER_CDN}/effects/``. Before each ``compile()`` call, load the required effects with ``renderer.loadEffect(effectId)`` or ``loadEffects([...])`` for multiple effects. These methods fetch bundles on demand. See Quick Start below.

Pinning levels
""""""""""""""

A prerelease has its own immutable directory. Replace ``N`` in
``https://shaders.noisedeck.app/2.0.0-pre.N`` with the published prerelease
number. When you upgrade, change ``SHADER_CDN`` once so the renderer loads
the matching core module, manifest and effects.

Only stable releases update the major and minor aliases. See
:doc:`../releases` for the distinction between stable and prerelease paths.

Vendored Bundles
^^^^^^^^^^^^^^^^

For offline or self-hosted deployments. Each release (see :doc:`../releases`) publishes ``noisemaker-shaders.tar.gz`` as an attachment on the GitHub release.

.. code-block:: bash

    mkdir -p vendor/noisemaker
    gh release download --repo noisefactorllc/noisemaker --pattern 'noisemaker-shaders.tar.gz' --dir .
    tar -xzf noisemaker-shaders.tar.gz -C vendor/noisemaker
    rm noisemaker-shaders.tar.gz

The archive holds the engine and the manifest under ``shaders/``, and the
effect bundles under ``effects/``:

.. code-block:: none

    vendor/noisemaker/shaders/noisemaker-shaders-core.esm.js
    vendor/noisemaker/shaders/noisemaker-shaders-core.esm.min.js
    vendor/noisemaker/shaders/noisemaker-shaders-core.min.js
    vendor/noisemaker/shaders/effects/manifest.json      (and strings.<locale>.json)
    vendor/noisemaker/shaders/share/meshes/<mesh>.obj
    vendor/noisemaker/effects/<namespace>/<name>.js

Then import from the local path instead of the CDN, and set both paths for
this layout:

.. code-block:: javascript

    const { CanvasRenderer } =
        await import('./vendor/noisemaker/shaders/noisemaker-shaders-core.esm.min.js')

    const renderer = new CanvasRenderer({
        canvas,
        basePath: './vendor/noisemaker/shaders',  // fetch(): relative to the page
        useBundles: true,
        bundlePath: '../effects'                  // import(): relative to the engine module
    })

``basePath`` and ``bundlePath`` resolve against different bases. See
**Path configuration** under ``CanvasRenderer`` below.

The IIFE build (``noisemaker-shaders-core.min.js``) exposes everything on ``window.NoisemakerShadersCore``.

Source Imports
^^^^^^^^^^^^^^

For development within the noisemaker repo, or when noisemaker is a git submodule.

.. code-block:: javascript

    import { CanvasRenderer, getEffect, isStarterEffect } from '../../shaders/src/renderer/canvas.js'
    import { compile, unparse } from '../../shaders/src/lang/index.js'
    import { ProgramState } from '../../demo/shaders/lib/program-state.js'

In source mode, the renderer loads effects at runtime from ``shaders/effects/``. Set ``basePath`` to an absolute URL of the ``shaders/`` directory, for example ``new URL('../../shaders', import.meta.url).href``. The renderer fetches the manifest and shader files with ``fetch()``, relative to the page, and it loads each ``definition.js`` with ``import()``, relative to ``canvas.js``. A relative ``basePath`` therefore points at two different directories.

Quick Start
-----------

Minimal (render only)
^^^^^^^^^^^^^^^^^^^^^

.. code-block:: javascript

    const SHADER_CDN = 'https://shaders.noisedeck.app/2.0.0-pre.52'

    const { CanvasRenderer } = await import(`${SHADER_CDN}/noisemaker-shaders-core.esm.min.js`)

    const canvas = document.getElementById('canvas')
    const renderer = new CanvasRenderer({
        canvas,
        width: 1024,
        height: 1024,
        basePath: SHADER_CDN,
        useBundles: true,
        bundlePath: `${SHADER_CDN}/effects`
    })

    await renderer.loadManifest()
    await renderer.loadEffect('synth/noise')

    await renderer.compile(`
        search synth
        noise().write(o0)
        render(o0)
    `)

    renderer.start()

The renderer sizes an unsized ``<canvas>`` element from ``width`` and
``height`` at construction. A canvas that already has a size (attribute or
property) keeps it.

With State Management
^^^^^^^^^^^^^^^^^^^^^

.. code-block:: javascript

    const SHADER_CDN = 'https://shaders.noisedeck.app/2.0.0-pre.52'

    const { CanvasRenderer, ProgramState } =
        await import(`${SHADER_CDN}/noisemaker-shaders-core.esm.min.js`)

    const renderer = new CanvasRenderer({
        canvas: document.getElementById('canvas'),
        width: 1024, height: 1024,
        basePath: SHADER_CDN,
        useBundles: true,
        bundlePath: `${SHADER_CDN}/effects`
    })
    await renderer.loadManifest()
    await renderer.loadEffect('synth/noise')

    const dsl = `
        search synth
        noise(octaves: 4, scaleX: 50, scaleY: 50).write(o0)
        render(o0)
    `
    await renderer.compile(dsl)

    const state = new ProgramState({ renderer })
    state.fromDsl(dsl)

    renderer.start()

    // Modify parameters (automatically applied to the pipeline)
    state.setValue('step_0', 'octaves', 6)
    state.setValue('step_0', 'scaleX', 30)

Core API
--------

CanvasRenderer
^^^^^^^^^^^^^^

Creates and manages the WebGL2 or WebGPU rendering pipeline.

**Constructor options:**

.. code-block:: javascript

    const SHADER_CDN = 'https://shaders.noisedeck.app/2.0.0-pre.52'

    const renderer = new CanvasRenderer({
        canvas,                            // HTMLCanvasElement (required)
        width: 1024,                       // Render resolution width
        height: 1024,                      // Render resolution height
        basePath: SHADER_CDN,              // CDN or local path to shader assets
        useBundles: true,                  // Load effects from pre-built bundles
        bundlePath: `${SHADER_CDN}/effects`, // Path to effect bundles
        preferWebGPU: false,               // Use WebGPU backend if available
        softwareRendering: 'off',           // 'off', 'auto', or 'on'
        onContextLost: () => {},             // Called when a WebGL context or WebGPU device is lost
        onContextRestored: () => {},         // Called after context restore or fresh-canvas recovery
        onFPS: (fps) => {},                // Called about once per second with the rounded FPS
        onError: (err) => {},              // Called on pipeline errors
        onFrame: (frameCount) => {},       // Called after each rendered frame with the frame count
        onLoadingStart: () => {},          // Called when effect loading begins
        onLoadingEnd: () => {}             // Called when effect loading finishes
    })

**Canvas sizing:**

``width`` and ``height`` set the render resolution. When the canvas element
has no ``width``/``height`` attributes, the renderer sizes the element from
these options at construction, so ``toDataURL`` and captures match the render
resolution. When the element is already sized (attribute or property), the
element's size wins; a diagnostic warns when it differs from the options.

**Path configuration:**

``basePath``
    Root URL for shader assets. Use one of these paths:

    - An exact release URL from `Pinning levels`_, such as ``https://shaders.noisedeck.app/2.0.0-pre.52``
    - A local vendor path, such as ``./vendor/noisemaker/shaders`` for the
      layout in `Vendored Bundles`_
    - An absolute URL of ``shaders/`` for source mode (see `Source Imports`_)

    Use the same version for ``basePath`` and ``bundlePath``.

    The renderer reads ``${basePath}/effects/manifest.json`` with ``fetch()``.
    A relative ``basePath`` therefore resolves against the page URL. In source
    mode (``useBundles: false``) the engine module also imports each
    ``definition.js`` from ``basePath`` with ``import()``, which resolves a
    relative path against the engine module URL.

``bundlePath``
    Directory containing the per-effect bundles, ``<namespace>/<name>.js``.
    For the CDN, use ``${SHADER_CDN}/effects``. For the vendored archive, use
    ``'../effects'``.

    The engine module loads each bundle with a dynamic ``import()``. A
    relative ``bundlePath`` therefore resolves against the URL of the engine
    module, not the page.

``useBundles``
    When ``true``, loads effects from pre-built JS bundles. When ``false``, loads from source directories.

**Methods:**

.. code-block:: javascript

    // Lifecycle
    await renderer.loadManifest()          // Load effect registry (call first)
    await renderer.loadEffect('synth/noise')           // Fetch one effect bundle, or...
    await renderer.loadEffects(['synth/noise', 'filter/bloom'])  // ...several at once
    await renderer.compile(dsl)            // Compile DSL string into a shader pipeline
    renderer.start()                       // Start the render loop
    renderer.stop()                        // Stop the render loop
    await renderer.render(0.5)             // Render a single frame (time 0-1); await before readback (async for scenes and paced WebGPU simulations)
    renderer.stepFrame()                   // Advance one frame when the loop is stopped
    renderer.softwareRendering             // { mode, active, report }

    // Parameters
    renderer.applyStepParameterValues(values)  // Apply parameter values from state

    // Textures
    renderer.updateTextureFromSource(id, source, options = {})  // Update texture from image/video/canvas/VideoFrame
    renderer.getMediaSteps()               // List per-step media texture ids (imageTex_step_N, or an element key)

    // Backend
    await renderer.switchBackend('wgsl')   // Switch to WebGPU
    await renderer.switchBackend('glsl')   // Switch to WebGL2
    renderer.preferredBackend              // 'wgsl' or 'glsl': the backend that preferWebGPU or switchBackend() asked for
    renderer.backend                       // 'wgsl' or 'glsl': the backend that renders (WebGL2 when WebGPU is unavailable)

    // Output (after compile)
    const removeSink = renderer.addSink(sink)
    const exportQueue = renderer.createFrameExportQueue({ slots: 3 })
    await renderer.pipeline.whenAsyncInitsSettled()  // Before a one-off capture: wait for async CPU effects (fibers, scratches, strayHair, ...) to finish drawing

    // Effect loading
    await renderer.loadEffects(['synth/noise', 'filter/bloom'])
    renderer.getEffectsFromManifest('synth')  // List effects in a namespace

    // Scene programs — after compile of a program containing scene()
    renderer.isScene                       // true for a scene() program
    renderer.sceneTree                     // live tree: camera, lights, getById(), ... (null for 2D)
    renderer.sceneRenderer                 // the deferred renderer (null for 2D)
    renderer.clock                         // { elapsed, delta, frame } (null for 2D)

    // Loaded models for meshRender() — mesh0..mesh7 surfaces (after compile)
    const obj = await renderer.loadOBJFromURL(url, 'mesh0')
    if (!obj.success) throw new Error(obj.error)
    const gltf = await renderer.loadGLTFFromURL(url, 'mesh0')   // .gltf or .glb; also loadOBJFromString / loadGLTFFromString
    if (!gltf.success) throw new Error(gltf.error)

    // Frame timing
    renderer.lastRenderTime                // last pipeline frame, ms
    renderer.getFrameTimeStats()           // { mean, std, min, max, count } over the last 120 frames
    renderer.resetFrameTimeStats()

``loadEffects()`` does not reject when an effect fails to load; the ``failed`` property of the array it returns lists ``{ effectId, error }`` for each effect that could not load.

Create the source canvas's 2D context with ``willReadFrequently: true``.
Pass that context as ``options.context2d``.
WebGPU uploads the context's pixel bytes, as WebGL2 does.
The renderer does not create a context on the source canvas.

See :doc:`software-rendering` for detection and single-frame mode behavior.
See :doc:`renderer-output` for sink lifecycle, asynchronous frame export, and
the packed RGBA8 frame contract, and :ref:`shader-scene` for the scene tree
and what a scene host needs.

Compile failures
^^^^^^^^^^^^^^^^

``compile()`` rejects with a plain object, not an ``Error``, when the program
fails validation:

.. code-block:: javascript

    try {
        await renderer.compile(dsl)
    } catch (err) {
        if (Array.isArray(err.diagnostics)) {
            // { code: 'ERR_COMPILATION_FAILED', diagnostics: [{ code, message, severity, location: { line, column } }] }
            for (const d of err.diagnostics) console.error(`${d.code} ${d.message} (line ${d.location?.line})`)
        } else {
            // A parse error, or a scene() error, is a SyntaxError whose message ends "at line N col M"
            console.error(err.message || err)
        }
    }

The canvas keeps its last frame (or stays blank on a first compile) until a
later compile succeeds; nothing is drawn to signal the failure.

Scene programs
^^^^^^^^^^^^^^

A program containing ``scene()`` is hosted the same way. Load the 2D effects
after the scene before ``compile()``; the scene nodes need no effect loading.
See :ref:`shader-scene`.

ProgramState
^^^^^^^^^^^^

Manages parameter state for a compiled pipeline. Emits events so your UI can react to changes.

.. code-block:: javascript

    const state = new ProgramState({ renderer })

    // Read/write parameters
    state.getValue('step_0', 'scaleX')             // Get a single value
    state.setValue('step_0', 'scaleX', 50)         // Set a single value
    state.getStepValues('step_0')                  // All values for a step
    state.setStepValues('step_0', { scaleX: 50, octaves: 4 })

    // Batch multiple changes into a single event
    state.batch(() => {
        state.setValue('step_0', 'scaleX', 50)
        state.setValue('step_0', 'octaves', 4)
    })

    // DSL round-trip
    state.fromDsl(dslText)                         // Parse DSL into state
    state.toDsl()                                  // Generate DSL from state

    // Serialization (for undo/redo, persistence)
    const snapshot = state.serialize()
    state.deserialize(snapshot)

    // Skip/bypass an effect step
    state.setSkip('step_0', true)
    state.isSkipped('step_0')

    // Reset a step to its default values
    state.resetStep('step_0')

**Events:**

.. code-block:: javascript

    state.on('change', ({ stepKey, paramName, value }) => {
        // A parameter value changed
    })

    state.on('stepchange', ({ stepKey }) => {
        // Multiple parameters on a step changed (e.g. from setStepValues)
    })

    state.on('structurechange', () => {
        // The pipeline structure changed (steps added/removed/reordered)
    })

    state.on('reset', ({ stepKey }) => {
        // A step was reset to defaults
    })

    state.on('load', () => {
        // A new program was loaded via fromDsl or deserialize
    })

DSL Compiler
^^^^^^^^^^^^

Direct access to parsing and code generation, independent of state or rendering.

.. code-block:: javascript

    import { compile, unparse, validate } from '...'

    // Compile DSL text to a structured representation
    const compiled = compile('search synth\nnoise(octaves: 4).write(o0)\nrender(o0)')

    // Generate DSL text from a compiled structure
    const dsl = unparse(compiled)

    // Check user input. compile() throws for lexer and parser errors
    // (L and P codes). It returns semantic errors (S codes) in
    // diagnostics and does not throw for them.
    try {
        const { diagnostics } = compile(userInput)
        for (const d of diagnostics.filter(d => d.severity === 'error')) {
            console.error(`${d.code}: ${d.message}`)
        }
    } catch (err) {
        console.error(err.message)
    }

Effect Registry
^^^^^^^^^^^^^^^

Query effect definitions to build parameter UIs. Load effects with ``loadManifest()`` and ``loadEffects()`` before querying.

.. code-block:: javascript

    import { getEffect, getAllEffects, isStarterEffect } from '...'

    const noiseDef = getEffect('synth/noise')

    // Inspect parameters
    for (const [name, spec] of Object.entries(noiseDef.globals)) {
        console.log({ name, type: spec.type, default: spec.default, min: spec.min, max: spec.max })
    }

    // Check if this is a generator (vs a filter). isStarterEffect() reads
    // effect.instance, so pass a { namespace, instance } record, like the
    // { namespace, name, instance } records in renderer.loadedEffects.
    // A definition has no instance field, so isStarterEffect(noiseDef)
    // returns false even for a generator. is3dGenerator() and
    // is3dProcessor() take the same record.
    isStarterEffect({ namespace: 'synth', instance: noiseDef })  // true for generators

    // Iterate all loaded effects. getAllEffects() returns the registry Map,
    // which holds each effect under up to four names: func, namespace.func,
    // namespace/name and namespace.name. The namespace/name keys give one
    // entry per effect.
    for (const [id, def] of getAllEffects()) {
        if (!id.includes('/')) continue
        console.log(`${id}: ${def.description}`)
    }

Loading Effects from a DSL
^^^^^^^^^^^^^^^^^^^^^^^^^^

Use ``extractEffectNamesFromDsl`` for DSL from user input, saved presets, or dynamically generated chains. It checks the DSL against the manifest and collects effect IDs. Pass that list to ``loadEffects()``:

.. code-block:: javascript

    const { extractEffectNamesFromDsl } =
        await import(`${SHADER_CDN}/noisemaker-shaders-core.esm.min.js`)

    await renderer.loadManifest()

    const effectIds = extractEffectNamesFromDsl(userDsl, renderer.manifest)
        .map(e => e.effectId)

    await renderer.loadEffects(effectIds)
    await renderer.compile(userDsl)

Returns ``[{ effectId, namespace, name }, ...]`` for every call site in the DSL that resolves against ``renderer.manifest``. The helper skips unknown calls, so you can safely pass the resulting list to ``loadEffects()``.

In source mode the helper is not exported by the engine entry points; it lives in ``demo/shaders/lib/demo-ui.js`` (which the bundle re-exports). A page that knows its program can pass the effect ids to ``loadEffects()`` directly instead.

The static-DSL quickstart at the top of this guide loads its single effect by ID directly — reach for ``extractEffectNamesFromDsl`` when the DSL text isn't known at write time.

.. note::

   The current bundle's ``extractEffectNamesFromDsl`` is regex-based and consumes inline ``//`` comments on the same line as the ``search`` directive (it folds the comment text into the namespace name). If your DSL uses inline comments after ``search``, either move them to their own line or strip line comments before calling: ``dsl.replace(/\/\/.*$/gm, '')``.

Parameter Types
---------------

Each effect's ``globals`` defines its parameters. Use these types to build UI controls.

.. list-table::
   :header-rows: 1
   :widths: 15 30 20

   * - Type
     - JS Value
     - Typical Control
   * - ``float``
     - ``number``
     - Slider
   * - ``int``
     - ``number``
     - Slider (integer step)
   * - ``boolean``
     - ``boolean``
     - Toggle/checkbox
   * - ``color``
     - ``[r, g, b]`` (0-1) or ``"#rrggbb"``
     - Color picker
   * - ``vec2``, ``vec3``, ``vec4``
     - Array of 2, 3 or 4 numbers
     - Vector input or sliders
   * - ``mat3``
     - Array of 9 numbers
     - None (``ui.control: false``)
   * - ``palette``
     - ``number`` (palette index)
     - Dropdown/select
   * - ``member``
     - ``string`` enum path (``"channel.r"``)
     - Dropdown/select
   * - ``string``
     - ``string``
     - Text field
   * - ``surface``
     - ``string`` (``"none"``, ``"o0"``, ``"o1"``, ...)
     - Surface picker
   * - ``volume``
     - ``string`` (``"vol0"``, ...)
     - Volume picker
   * - ``geometry``
     - ``string`` (``"geo0"``, ...)
     - Geometry picker

Each parameter spec may include ``min``, ``max``, ``step``, ``default``, and ``choices``. ``choices`` maps labels to values, and such a parameter usually sets ``ui.control: 'dropdown'``. In the current effects, ``int``, ``float``, ``palette`` and ``string`` parameters use ``choices``.

Media Inputs
------------

Some effects accept external textures (images, video, camera). Check for this via the effect definition:

.. code-block:: javascript

    const def = getEffect('synth/media')
    if (def.externalTexture) {
        // This effect expects a texture source
    }

Each program step that uses a media effect binds its own texture. A step
without an ``_id:`` binds ``imageTex_step_N``, where ``N`` is the step's node
index in the compiled program (every step counts, including ``.write()``), so
an edit before the step changes the id. A step with an ``_id:`` binds its
element key, such as ``id_photo@synth.media_imageTex`` for
``media(_id: "photo")`` (see :ref:`element-state-keys`): it keeps that id
across ``compile()`` calls, and an upload to it stays bound when other steps
or chains are inserted, deleted or reordered. ``text`` binds ``textTex`` the
same way. A bare ``'imageTex'`` id binds nothing. List the current program's
media textures with ``renderer.getMediaSteps()``, and call it again after each
``compile()``, since the ids follow the compiled program:

.. code-block:: javascript

    // [{ textureId: 'imageTex_step_0', uniform: 'imageTex', stepIndex: 0, effect: 'synth.media' }, ...]
    const mediaSteps = renderer.getMediaSteps()

When a step gains an ``_id:``, or its id is renamed, move its upload to the new
key with ``renderer.moveState()``: take the old id before the program changes.

.. code-block:: javascript

    const from = renderer.getMediaSteps()[0].textureId   // 'imageTex_step_0'
    await renderer.compile(source.replace('media(', 'media(_id: "photo", '))
    renderer.moveState(from, renderer.keyOf('photo', 'imageTex'))

Upload each step's source to its own texture id, then publish the returned
dimensions into that step's ``imageSize`` uniform — the media shader places
the image from ``imageSize``:

.. code-block:: javascript

    function uploadMediaStep(step, source) {
        const { width, height } = renderer.updateTextureFromSource(step.textureId, source)
        renderer.applyStepParameterValues({
            [`step_${step.stepIndex}`]: { imageSize: [width, height] }
        })
    }

    // Image
    const img = new Image()
    img.src = 'photo.jpg'
    img.onload = () => uploadMediaStep(renderer.getMediaSteps()[0], img)

    // Video
    const video = document.createElement('video')
    video.src = 'clip.mp4'
    video.play()
    function tick() {
        uploadMediaStep(renderer.getMediaSteps()[0], video)
        requestAnimationFrame(tick)
    }
    tick()

    // Camera
    const stream = await navigator.mediaDevices.getUserMedia({ video: true })
    const video = document.createElement('video')
    video.srcObject = stream
    await video.play()
    // Then feed frames via requestAnimationFrame as above

    // VideoFrame (e.g. from MediaStreamTrackProcessor or WebCodecs)
    // Synchronously uploaded; callers retain ownership and may close the frame immediately
    uploadMediaStep(renderer.getMediaSteps()[0], frame)
    frame.close()

.. _host-inputs:

Host Inputs: Media, Text and Meshes
-----------------------------------

An effect that shows a camera, a video, an image, text or a mesh declares what
the host fills, and the host fills it. Neither a definition nor a Portable
package opens a camera, draws text or loads a mesh by itself; a capability
provider (:ref:`portable-capabilities`) does not either. These declarations
name what a host provides.

**External textures** (``externalTexture: "<uniform>"``, as ``synth/media``
declares ``imageTex`` and ``filter/text`` declares ``textTex``):

- *Texture ids.* Each step of such an effect binds its own texture, with the
  ids of the Media Inputs section above. ``renderer.getMediaSteps()`` lists
  them for the current program; the ids follow each ``compile()``, and
  ``renderer.moveState()`` carries an upload to a step's new id.
- *Updates.* ``renderer.updateTextureFromSource(textureId, source, options)``
  uploads an image, a video, a canvas, an ``ImageBitmap`` or a ``VideoFrame``
  at once, and returns the source's ``{ width, height }``. The texture takes
  the size of each upload.
- *Orientation and alpha.* ``options.flipY``, true by default, turns the
  source over, so that its top row is the texture's last row. The texture
  holds the source's colors with straight alpha, not premultiplied, on both
  backends. ``options.context2d``, the source canvas's 2D context, makes
  WebGPU upload a ``willReadFrequently`` canvas with the bytes WebGL2 uploads.
- *Size.* The host publishes each upload's size into the step's size
  parameter: ``imageSize`` for ``synth/media``, with
  ``renderer.applyStepParameterValues()`` as shown above.
  ``synth/media`` also has ``setMediaDimensions(width, height)``, which sets
  the registered effect's own state. Every node of the effect, in every
  pipeline, shares that state. Its ``onUpdate`` returns that size as
  ``imageSize``, which binds only where a pass does not resolve
  ``imageSize``, and ``synth/media``'s passes resolve it from the parameter.
  So the step's parameter is the host's path.
- *Resize.* A step's upload texture is the host's, not one of the graph's
  textures, so a resize leaves it as it is, at the size of its last upload.
- *Ownership and release.* The host owns each source. A ``VideoFrame`` is
  copied while ``updateTextureFromSource()`` runs, and the host may close it
  right after. For any other source, the renderer keeps the last one of each
  texture. After a compile that changes the ``gamut`` directive, it uploads
  that source again, so the texture holds the new decode. A source that can
  no longer be read keeps its old decode. The textures belong to the
  pipeline's backend: after ``switchBackend()``, the host uploads its sources
  again.
- *Text.* ``filter/text`` draws no text. The host draws the step's text on a
  canvas of its own, from the step's parameters (``text``, ``font``,
  ``size``, ``color`` and the others), and uploads that canvas to the step's
  ``textTex`` id. The demo viewer does this in ``demo/shaders/lib/demo-ui.js``.
  ``filter/text`` also declares an optional ``baseTex`` surface parameter
  (default ``none``). Calling ``text().write(o0)`` starts a chain over a
  transparent surface: pixels outside the text stay transparent at the default
  ``matteOpacity: 0``, and raising ``matteOpacity`` fills behind the text with
  ``matteColor``. Chaining ``.text()`` after another effect binds the incoming
  image to ``baseTex``, and passing ``baseTex: read(oN)`` selects an explicit
  background surface.

**External meshes** (``externalMesh: "mesh0"`` to ``"mesh7"``, as
``render/meshLoader`` declares):

- ``renderer.loadOBJFromURL(url, meshId)``,
  ``renderer.loadOBJFromString(objText, meshId)``,
  ``renderer.loadGLTFFromURL(url, meshId)`` and
  ``renderer.loadGLTFFromString(source, meshId)`` parse a mesh and upload it to
  the mesh surface ``meshId``, as the textures
  ``global_<meshId>_positions``, ``_normals`` and ``_uvs``. Call them after
  ``await renderer.compile(dsl)`` has initialized the pipeline and backend.
  Each resolves to ``{ success, vertexCount, error }`` and does not throw on
  failure: calling a mesh loader before ``compile()`` resolves with
  ``{ success: false, vertexCount: 0, error: 'Pipeline not ready' }``. Always
  check ``result.success`` and handle ``result.error``.
- The renderer keeps the data of each mesh it loaded, and uploads it again
  after a backend switch and after a lost WebGL context is restored.

**Built-in meshes** (``builtinMeshes``: a name to a path, as
``render/meshLoader``'s ``sphere: "share/meshes/sphere.obj"``): the renderer
does not read them. A host offers the names, and loads the one it picks with
``loadOBJFromURL()`` from the path joined to its base path. The demo viewer
joins it to the renderer's ``basePath``.

Undo/Redo
---------

Use ``serialize()``/``deserialize()`` for undo/redo. A snapshot can hold another program than the compiled one, for example after a step was added or removed, or after a reseed. Then ``deserialize()`` makes the snapshot's program the renderer's ``currentDsl``. When its structure or a compile-time define differs, it emits ``recompileNeeded``, and the host compiles ``state.toDsl()``:

.. code-block:: javascript

    const undoStack = []
    const redoStack = []

    // Also emitted when a compile-time define parameter changes
    state.on('recompileNeeded', () => renderer.compile(state.toDsl()))

    function pushUndo() {
        undoStack.push(state.serialize())
        redoStack.length = 0
    }

    function undo() {
        if (!undoStack.length) return
        redoStack.push(state.serialize())
        state.deserialize(undoStack.pop())
    }

    function redo() {
        if (!redoStack.length) return
        undoStack.push(state.serialize())
        state.deserialize(redoStack.pop())
    }

Effect Chains
-------------

Build multi-effect pipelines using the DSL:

.. code-block:: javascript

    await renderer.loadEffects(['synth/noise', 'filter/posterize', 'filter/bloom'])

    const dsl = `
        search synth, filter
        noise(octaves: 4, scaleX: 50, scaleY: 50)
          .posterize(levels: 8)
          .bloom(threshold: 0.5)
          .write(o0)
        render(o0)
    `
    await renderer.compile(dsl)
    state.fromDsl(dsl)

Connect effects with ``.``. A chain follows this sequence:

1. A generator produces the initial image.
2. Filters process the image.
3. The ``.write(oN)`` call assigns the result to a surface.

The ``render(oN)`` directive displays a surface. Multiple chains can write to different surfaces for composition.

Composition Utilities
^^^^^^^^^^^^^^^^^^^^^

Built-in composition effects combine surfaces written by separate chains:

- ``filter/crop`` (``crop``) fills the output with a normalized sub-rectangle
  of its input (``x``, ``y``, ``width``, ``height``; defaults ``0``, ``0``,
  ``1``, ``1``). Samples outside the input image, or with non-positive
  ``width`` or ``height``, output transparent black.
- ``mixer/compose`` (``compose``) composites an overlay surface
  (``overlayTex``, also accepted via the parameter alias ``tex``; default
  ``none``) over the incoming image with ``anchor`` (default ``[0.5, 0.5]``),
  ``offset`` (default ``[0, 0]``), ``scale`` (default ``1``), aspect-preserving
  ``rotation`` in degrees (default ``0``), ``opacity`` (default ``1``), and
  ``blend`` (default ``mix``). When ``overlayTex`` is ``none``, or when
  ``scale`` or ``opacity`` is ``0``, the incoming image passes through
  unchanged.
- ``mixer/mux`` (``mux``) is a starter effect that selects among the surface
  inputs ``slot0Tex``, ``slot1Tex``, ``slot2Tex``, and ``slot3Tex`` (each
  defaulting to ``none``, which reads as black) using ``index`` (``0`` to
  ``3``, default ``0``) and ``blend`` (``0`` to ``1``, default ``1``). Setting
  ``blend: 0`` switches directly between adjacent slots; positive ``blend``
  sets the crossfade width between them.
- ``filter/text`` (``text``) works either chained over an incoming image or
  standalone as a starter with optional ``baseTex`` (see :ref:`host-inputs`).

Effect Directory Structure
--------------------------

::

    shaders/effects/
      manifest.json
      synth/
        noise/
          definition.js     # Effect class (globals, tags, metadata)
          glsl/             # GLSL shader sources
          wgsl/             # WGSL shader sources
          help.md           # Per-effect documentation
        fractal/
        gradient/
        ...
      filter/
        bloom/
        blur/
        ...
      mixer/
      points/
      render/
      ...

When ``useBundles: true``, effects load from pre-built JS files that inline the shaders. When ``false``, they load from the source directories above.

Effect Namespaces
^^^^^^^^^^^^^^^^^

.. list-table::
   :header-rows: 1
   :widths: 25 50

   * - Namespace
     - Description
   * - ``synth/``
     - Generators: noise, fractal, voronoi, gradient, etc.
   * - ``synth3d/``
     - 3D volume generators
   * - ``filter/``
     - Image processing: bloom, blur, posterize, warp, etc.
   * - ``filter3d/``
     - 3D processing filters
   * - ``mixer/``
     - Blend and composition
   * - ``points/``
     - Agent-based simulations: physarum, flow, flock, particles
   * - ``render/``
     - Render utilities: render3d, loopBegin/End, pointsEmitter/Render
   * - ``classicNoisedeck/``
     - Noisedeck-original effects

Custom Namespaces
^^^^^^^^^^^^^^^^^

External integrations with their own effect collection can add a top-level namespace beside the built-ins. They need not vendor the engine or share the ``user`` namespace.

.. code-block:: javascript

    import { registerNamespace, registerEffect, registerOp } from '...'

    registerNamespace('myLib', { description: 'My effect collection' })
    registerEffect('myLib/bar', myLibBarInstance)
    registerEffect('myLib.bar', myLibBarInstance)
    registerOp    ('myLib.bar', myLibBarOpSpec)

After registration, the DSL parser accepts the new namespace in the ``search`` directive:

.. code-block:: none

    search myLib
    bar(...).write(o0)

**API:**

.. code-block:: javascript

    // Register a new namespace. Returns the frozen descriptor.
    // Throws on invalid id, reserved word, built-in collision, or
    // re-registration with a mismatched description. Same-description
    // re-registration is an idempotent no-op.
    registerNamespace(id, { description })

    // Remove a previously-registered namespace. Returns true on
    // removal, false if the id was never registered. Throws on
    // built-in ids. Effects already registered remain in the
    // registry but become unreachable via `search`.
    unregisterNamespace(id)

    // Remove an effect from the registry. Returns true on removal,
    // false if the name was never registered. Symmetric with
    // registerEffect.
    unregisterEffect(name)

**Validation rules for namespace ids:**

* Must match ``/^[a-z][a-zA-Z0-9]*$/`` (lowercase-leading identifier).
* Must not start with a surface reference. The lexer reads ``o`` or ``s``, or ``vol``, ``geo``, ``xyz``, ``vel``, ``rgba`` or ``mesh``, followed by a digit as a surface reference (``o1``, ``s1``, ``vol0``, ``mesh6x``), and ``search`` cannot name it.
* Must not be a DSL reserved keyword (``let``, ``render``, ``write``, ``write3d``, ``if``, ``elif``, ``else``, ``break``, ``continue``, ``return``, ``search``, ``subchain``, ``true``, ``false``).
* Must not collide with an IO function name (``read``, ``write``, ``read3d``, ``write3d``, ``render``, ``render3d``).
* Must not be a reserved function name (``from``, ``osc``, ``midi``, ``audio``, ``null``, ``undefined``).
* Must not collide with a built-in namespace (``synth``, ``filter``, ``mixer``, ``render``, ``points``, ``synth3d``, ``filter3d``, ``classicNoisedeck``, ``io``, ``user``).

Integrations sharing an engine instance must choose distinct namespace ids. The ``registerNamespace`` function throws an error on collision, making the conflict visible.

.. _portable-registration:

Registering Portable Effect Packages
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

The Portable Effects Format ships an effect as a plain ``definition.json``
plus its GLSL and WGSL program sources — the same package the demo editor
imports from a zip (see :doc:`../coding-agents`). The format is specified in
:ref:`portable-format`. Hosts that load effects
programmatically register a loaded package through
``CanvasRenderer.registerPortableEffect()`` and then compile DSL that calls
it, without touching the built-in effect catalogs.

The definition is the raw Portable JSON. Its shader sources must already be
loaded as strings under ``shaders``, keyed by the ``program`` name each pass
references:

.. code-block:: javascript

    definition.shaders = {
      main: { glsl: glslSource, wgsl: wgslSource }
    };

    const effect = await renderer.registerPortableEffect(definition);
    await renderer.compile('search user\nmyEffect().write(o0)');

A GLSL program is one fragment stage under ``glsl``, or split stages under
``vertex`` and ``fragment``, the keys the built-in loader uses:

.. code-block:: javascript

    definition.shaders = {
      deposit: { vertex: vertexSource, fragment: fragmentSource, wgsl: wgslSource }
    };

A host that holds the package files loads them with ``loadPortablePackage()``
(exported from ``shaders/src/index.js``, the core bundle
``noisemaker-shaders-core.esm.min.js``, and ``shaders/src/portable/package.js``).
It takes a map of package paths to bytes or text, which a host reads from a
directory, or from a ZIP archive with ``fileMapFromZip()``. It reads that map
and nothing else: it fetches nothing and runs no code from the package
(:ref:`portable-format`, Section 8.1):

.. code-block:: javascript

    import {
      CanvasRenderer,
      createCapabilityRegistry,
      fileMapFromZip,
      loadPortablePackage,
      packageFiles
    } from './shaders/src/index.js';

    const report = diagnostics => diagnostics.map(d => `${d.path}: ${d.message}`).join('\n');
    const archive = await fileMapFromZip(zipBytes);
    if (!archive.files) throw new Error(report(archive.diagnostics));
    const loaded = loadPortablePackage(archive.files, { backend: 'webgpu' });
    if (loaded.diagnostics.length) throw new Error(report(loaded.diagnostics));
    await renderer.registerPortableEffect({ ...loaded.definition, shaders: loaded.shaders });
    await renderer.compile(loaded.definition.defaultProgram);
    const meshUpload = await renderer.loadOBJFromString(
      new TextDecoder().decode(loaded.assets.get('assets/mesh.obj')),
      'mesh0'
    );
    if (!meshUpload.success) throw new Error(meshUpload.error || 'Mesh upload failed');

For multi-effect composition packages (workspace version 2), use the isolated
composition scope APIs on ``CanvasRenderer`` so member effects never mutate
global registries:

.. code-block:: javascript

    const diagnostics = await renderer.validateComposition(workspace, {
      engineVersion: '2.0.0',
      backend: 'webgl2'
    });
    if (diagnostics.length) throw new Error(report(diagnostics));

    const scope = await renderer.registerComposition(workspace, {
      engineVersion: '2.0.0'
    });
    await renderer.compile(workspace.composition.dsl, { scope });
    await renderer.applyCompositionMedia(workspace);
    // Later, after compiling another program or calling renderer.dispose():
    scope.dispose();

``validateComposition()`` checks the engine pin, member packages (without
instantiating capability providers), DSL compilation, dependency declarations,
and ``composition.media`` bindings. ``registerComposition()`` instantiates
members into an isolated scope and aborts every created provider signal if any
member fails. ``compile(dsl, { scope })`` layers the scope over active
registries, retains the scope from queue time until replacement or
``renderer.dispose()``, and runs scoped lifecycle hooks per instance.
``setSeed()`` and context restore retain the active scope. ``scope.dispose()``
refuses while the scope is queued, in flight, or accepted.
``applyCompositionMedia()`` validates every media binding and image byte header
before decoding or uploading any asset.

When the DSL program uses only registered ``user`` effects, the host does not
need to call ``loadManifest()`` or bundle Noisemaker's built-in effect catalog.

To serve a third-party capability declared by a version 2 package
(:ref:`portable-capabilities`), register the trusted provider in either the
engine registry (``registerPortableCapability()``) or an isolated per-host
registry (``createCapabilityRegistry()``) before registering the package:

.. code-block:: javascript

    import { gradientProvider } from './shaders/portable/host-providers/gradient.js';

    const capabilities = createCapabilityRegistry();
    capabilities.register(gradientProvider);
    await renderer.registerPortableEffect(
      { ...loaded.definition, shaders: loaded.shaders },
      { capabilities }
    );

Each diagnostic has a ``code``, a ``path`` and a ``message``. ``loaded.assets``
holds every file that is not the definition, a shader stage, ``help.md``, or a
version 2 capability descriptor under ``capabilities/``, as raw bytes. No pass
binds an asset by declaration: the host compiles the program first so the
pipeline and backend are initialized, then uploads each asset and checks the
returned ``success`` field, as the mesh above (mesh loaders resolve with
``{ success: false, vertexCount: 0, error: 'Pipeline not ready' }`` if called
before ``compile()``).
``packageFiles(loaded)`` gives back the package files, byte for byte. For
multi-effect editing and archive round-trips, use
``shaders/portable/workspace.mjs`` (:ref:`portable-workspace`), and for
command-line checks and ZIP creation, use ``scripts/validate-portable.mjs`` and
``scripts/package-portable.mjs``.

Registration returns the cached user effect with a live ``Effect``
instance. ``renderer.loadEffect('user/<func>')`` returns that effect again
afterwards.

Registration belongs to the ``user`` namespace: the effect is reachable as
``user.<func>`` and ``user/<func>`` in ``search`` directives and effect
lookups. A namespace is registration context, not a claim of privilege. This
public call keeps its behavior: a definition with no ``namespace`` or with
``user`` registers in ``user``. The built-in catalog registers its effects
through an internal registration context, not through this call. A host that
needs its own namespace registers it with ``registerNamespace()`` (Custom
Namespaces above), whose collision rules and bare-name lookup are unchanged. Whether it may start a program follows the usual rule: an explicit
``starter`` value on the definition wins, and otherwise the effect is a
starter when no pass consumes a pipeline input (``inputTex``,
``inputTex3d``, ``inputGeo``, ``inputXyz``, ``inputVel``, ``inputRgba``,
``src``, ``o0``..``o7``). Starter effects register their operation under
``user.<func>``. The definition's enum ``choices`` and uniform layout behave exactly
as for built-in effects, and choices merge into the shared enum registry
under the effect's own path.

A definition with no ``format`` and ``version`` marker takes the legacy path
of :ref:`portable-format-versions` unchanged. A definition that declares an
explicit major version the core does not know is refused with the diagnostic
code ``unsupported-version``, and nothing is registered.

``registerPortableEffect`` checks registration inputs and fails with a
``Portable effect: ...`` error before anything is registered:

- ``func`` (or ``name``) must be a DSL identifier that ``search user`` +
  ``func()`` calls: not a reserved keyword, not a surface reference
  (``o1``, ``s1``, ``vol2``, ...) and not a call that the parser handles
  itself (``osc``, ``midi``, ``audio``, ``read``, ``read3d``, ``from``).
  The namespace, when present, must be ``user``.
- ``passes`` names each pass and its program. In version 2 it is a
  non-empty object keyed by pass name (:ref:`portable-format-versions`). In
  the legacy form it is a non-empty array of passes. Either way, any
  supplied ``inputs``/``outputs`` mapping must map names to non-empty
  texture references.
- Every referenced program needs nonempty shader source. If any pass
  carries a GLSL (or WGSL) source, every pass must carry that language's
  source, so a backend never encounters a missing shader mid-pipeline. A
  GLSL source is ``glsl``, or ``fragment`` with an optional ``vertex``.
- A program that gives ``glsl`` beside ``vertex`` or ``fragment`` is refused
  with the diagnostic code ``duplicate-stage``, and a ``vertex`` without its
  ``fragment`` with ``missing-stage``.
- The backend that will run the effect needs its language for every program:
  GLSL on WebGL2, WGSL on WebGPU. A package without it is refused with the
  diagnostic code ``missing-backend``, at the path ``shaders/<program>``. The
  backend is certain while the renderer has a pipeline, and when it prefers
  WebGL2. A renderer that prefers WebGPU and has no pipeline yet may still
  fall back to WebGL2, so the language is checked when the program compiles.
  A package with one complete language is valid; built-in effects carry both.
- A pass whose ``program`` is a reserved key (``prototype``, and
  ``constructor``, ``__proto__`` and the other keys of ``Object.prototype``)
  is refused.
- ``globals`` must contain parameter objects. ``choices`` must map names to
  numbers — or strings for string-typed parameters — or null.
- ``paramAliases`` is retired and causes registration to fail.
- ``outputTex``, ``outputXyz``, ``outputVel`` and ``outputRgba``, when
  present, must be nonempty texture names.

A refusal that has a diagnostic code carries it in the error's
``diagnostics`` array. Registration does not compile shaders: a package that
passes registration can still fail at ``compile()`` time like any other
effect.

Effect registries are shared within a JavaScript realm, so registration:

- rejects a name that is already registered as ``user.<func>`` — a
  duplicate package can never replace an accepted effect;
- never displaces a built-in that owns the same bare name: a portable
  effect called ``noise`` does not change what bare ``noise()`` resolves to;
- rejects metadata keys that could reach object prototypes (``prototype``
  and every own key of ``Object.prototype``) anywhere in the definition.

Hosts that verify a replacement effect should do so in a fresh realm, so
the accepted effect set cannot change underneath them.

Consumer contract
"""""""""""""""""

``registerPortableEffect`` performs the registration steps below. A consumer
application that registers package data by other means MUST wrap it in an
``Effect`` instance before it reaches ``registerEffect``. The runtime pipeline
uses identity checks against ``Effect.prototype`` (for example
``effectDef.asyncInit === Effect.prototype.asyncInit``) to decide which
lifecycle hooks to run. A plain object literal fails those guards and causes
runtime errors such as ``TypeError: t.asyncInit is not a function``.

The pattern, for a legacy package:

.. code-block:: javascript

    import { CanvasRenderer, Effect, mergeIntoEnums, registerStarterOps } from './noisemaker/bundle.js'

    const instance = new Effect({
        name: effectData.name,
        namespace: 'user',
        func: effectData.func,
        description: effectData.description,
        tags: effectData.tags,
        globals: effectData.globals,
        passes: effectData.passes,
        textures: effectData.textures,
        outputTex3d: effectData.outputTex3d,
        outputGeo: effectData.outputGeo,
        uniformLayout: effectData.uniformLayout,
        uniformLayouts: effectData.uniformLayouts,
        defaultProgram: effectData.defaultProgram
    })
    instance.shaders = effectData.shaders  // attached after construction
    const pipelineInputs = ['inputTex', 'inputTex3d', 'inputGeo', 'src',
        'o0', 'o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7']
    instance.starter = effectData.starter ?? !(instance.passes || []).some(pass =>
        Object.values(pass.inputs || {}).some(input => pipelineInputs.includes(input)))

    const choices = CanvasRenderer.prototype.registerEffectWithRuntime({
        namespace: 'user', name: instance.func, instance
    })
    if (choices && Object.keys(choices).length) await mergeIntoEnums(choices)
    if (instance.starter) registerStarterOps([`user.${instance.func}`])

The ``shaders`` object is attached after construction because the ``Effect``
constructor does not accept it as configuration. It is runtime data that the
pipeline reads directly from the registered instance. The input list in this
example omits ``inputXyz``, ``inputVel`` and ``inputRgba``; the starter rule
above, which ``registerPortableEffect`` applies, includes them.

Use the runtime registration method to retain uniform names and sanitized
choice names. A consumer that requires namespace-only registry entries also
preserves any existing bare-name entry around this call, as Foundry does and
as ``registerPortableEffect`` does.

Preserve the same declarative fields when saving workspaces, importing shared
effects, re-sharing them and exporting ZIPs. Preserve **both** shader
languages, including WGSL-only packages. A consumer that discards the 3D
metadata cannot run volume packages correctly. Register parameter choice enums
before compiling; an explicit ``enum`` or ``enumPath`` takes precedence over a
generated choice path. Keep effects in the ``user`` namespace. If ``starter``
is omitted, infer it from pipeline input bindings, not from the effect's
position in a sample program.

Bundle Exports Reference
-------------------------

The core bundle (``noisemaker-shaders-core.esm.js``) exports:

.. list-table::
   :header-rows: 1
   :widths: 20 60

   * - Category
     - Exports
   * - **Renderer**
     - ``CanvasRenderer``, ``cloneParamValue``, ``isStarterEffect``, ``is3dGenerator``
   * - **Language**
     - ``compile``, ``unparse``, ``lex``, ``parse``, ``applyParameterUpdates``, ``formatValue``, ``validate``
   * - **Runtime**
     - ``Effect``, ``registerEffect``, ``unregisterEffect``, ``getEffect``, ``getAllEffects``, ``Pipeline``
   * - **Namespaces**
     - ``registerNamespace``, ``unregisterNamespace``, ``isValidNamespace``, ``getNamespaceDescription``, ``NAMESPACE_DESCRIPTIONS``, ``VALID_NAMESPACES``
   * - **Backends**
     - ``WebGL2Backend``, ``WebGPUBackend``
   * - **External Input**
     - ``MidiState``, ``MidiChannelState``, ``AudioState``,
       ``MidiInputManager``, ``AudioInputManager``, ``ExternalInputManager``
   * - **State**
     - ``ProgramState``, ``Emitter``, ``extractEffectsFromDsl``, ``extractEffectNamesFromDsl``
   * - **Portable**
     - ``normalizePortableDefinition``, ``toPortablePackage``, ``loadPortablePackage``, ``packageFiles``,
       ``fileMapFromZip``, ``readFileMap``, ``normalizePackagePath``, ``normalizeCapabilityDescriptor``,
       ``checkCapabilityDeclarations``, ``registerPortableCapability``, ``getPortableCapability``,
       ``createCapabilityRegistry``, ``resolvePortableCapabilities``, ``defaultCapabilityRegistry``,
       ``instantiatePortableEffect``, ``wormOverlayProvider``, ``mediaDimensionsProvider``

.. note::

   The core bundle also exports the demo app's UI components ``UIController``, ``EffectSelect`` and ``ToggleSwitch``. ``scripts/bundle-shaders.js`` adds them from ``demo/shaders/lib/``.

Example: Vanilla JS
--------------------

.. code-block:: html

    <!DOCTYPE html>
    <html>
    <head>
        <link rel="preconnect" href="https://shaders.noisedeck.app" crossorigin>
    </head>
    <body>
        <canvas id="canvas" width="512" height="512"></canvas>
        <div>
            <label>Octaves: <input type="range" id="octaves" min="1" max="8" value="4"></label>
            <label>Horizontal scale: <input type="range" id="scaleX" min="1" max="100" step="1" value="50"></label>
        </div>

        <script type="module">
            const SHADER_CDN = 'https://shaders.noisedeck.app/2.0.0-pre.52'

            const { CanvasRenderer, ProgramState } =
                await import(`${SHADER_CDN}/noisemaker-shaders-core.esm.min.js`)

            const renderer = new CanvasRenderer({
                canvas: document.getElementById('canvas'),
                width: 512, height: 512,
                basePath: SHADER_CDN,
                useBundles: true,
                bundlePath: `${SHADER_CDN}/effects`
            })

            await renderer.loadManifest()
            await renderer.loadEffect('synth/noise')

            const dsl = `
                search synth
                noise(octaves: 4, scaleX: 50, scaleY: 50).write(o0)
                render(o0)
            `
            await renderer.compile(dsl)

            const state = new ProgramState({ renderer })
            state.fromDsl(dsl)

            renderer.start()

            document.getElementById('octaves').addEventListener('input', e => {
                state.setValue('step_0', 'octaves', +e.target.value)
            })
            document.getElementById('scaleX').addEventListener('input', e => {
                state.setValue('step_0', 'scaleX', +e.target.value)
            })
        </script>
    </body>
    </html>

Example: React
--------------

.. code-block:: jsx

    import { useEffect, useState, useRef } from 'react'

    const SHADER_CDN = 'https://shaders.noisedeck.app/2.0.0-pre.52'

    function NoiseGenerator() {
        const canvasRef = useRef(null)
        const [state, setState] = useState(null)
        const [params, setParams] = useState({ octaves: 4, scaleX: 50 })

        useEffect(() => {
            let renderer

            async function init() {
                const { CanvasRenderer, ProgramState } =
                    await import(`${SHADER_CDN}/noisemaker-shaders-core.esm.min.js`)

                renderer = new CanvasRenderer({
                    canvas: canvasRef.current,
                    width: 512, height: 512,
                    basePath: SHADER_CDN,
                    useBundles: true,
                    bundlePath: `${SHADER_CDN}/effects`
                })

                await renderer.loadManifest()
                await renderer.loadEffect('synth/noise')

                const dsl = `
                    search synth
                    noise(octaves: 4, scaleX: 50, scaleY: 50).write(o0)
                    render(o0)
                `
                await renderer.compile(dsl)

                const programState = new ProgramState({ renderer })
                programState.fromDsl(dsl)

                renderer.start()
                setState(programState)
            }

            init()
            return () => renderer?.stop()
        }, [])

        const handleChange = (key, value) => {
            if (!state) return
            state.setValue('step_0', key, value)
            setParams(p => ({ ...p, [key]: value }))
        }

        return (
            <div>
                <canvas ref={canvasRef} width={512} height={512} />
                <label>
                    Octaves: {params.octaves}
                    <input type="range" min={1} max={8} value={params.octaves}
                        onChange={e => handleChange('octaves', +e.target.value)} />
                </label>
                <label>
                    Horizontal scale: {params.scaleX}
                    <input type="range" min={1} max={100} step={1} value={params.scaleX}
                        onChange={e => handleChange('scaleX', +e.target.value)} />
                </label>
            </div>
        )
    }

Further Reading
---------------

- :doc:`language`: DSL syntax and semantics
- :doc:`effect-reference`: per-effect documentation
- :doc:`pipeline`: how the rendering pipeline works
- :doc:`renderer-output`: sending rendered frames to sinks or CPU consumers
- :doc:`midi-audio`: connecting external controllers
- :doc:`../releases`: how and when releases are published
