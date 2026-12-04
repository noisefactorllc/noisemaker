.. _shader-migration:

Migrating Programs to 2.x
=========================

In 2.x the scene, the landscape renderer (``render/renderLandscape3d``) and the
particle renderers (``render/pointsRender`` and
``render/pointsBillboardRender``) view their content through one program
camera (:ref:`shader-camera`). The renderers' own camera inputs are replaced
by inputs that place the content in the world. A program written for 1.x
migrates forward to these inputs. This page is for people with 1.x programs,
for people with scene programs, and for host developers.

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
- **The migration directive.** The new text carries ``migration 1`` after its
  ``search`` directive. A program that carries the current revision comes back
  unchanged, so migrating a migrated program changes nothing. A program at a
  later revision than the engine's also comes back unchanged, and the report
  says so.
- **The report** is plain data for the host to show or keep. Each entry names
  the renderer, its line and the input. An entry with ``kind: 'case'`` is one
  of the cases below, by its number, with the value the migration wrote.
- **The 1.x shaders.** A later release adds a pragma that keeps a program on
  the 1.x shaders, with its 1.x render. The migration already leaves a program
  that declares it unchanged.

What the Migration Writes
^^^^^^^^^^^^^^^^^^^^^^^^^

For each of the three renderers, with R the 1.x rotation, F the field of view
below, and f(x) = 1 / tan(x / 2):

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
7. **The landscape's geometry output.** Framing is unchanged, but a later
   effect that reads the geometry output sees different values. In the
   isometric mode its depth scale and origin and the frame of its normals
   change. In a scene program its normals are in the world frame.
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
- **Rendering a scene program.** ``CanvasRenderer.render()`` returns a promise
  for a scene program. Await it before reading the frame. A program without a
  scene renders before ``render()`` returns, as before.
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
