.. _shader-camera:

Camera and Coordinates
======================

A program has one camera. The scene, the landscape renderer
(``render/renderLandscape3d``) and the particle renderers
(``render/pointsRender`` and ``render/pointsBillboardRender``) all view their
content through it, and so does any effect that reads the view globals. This
page states the coordinate systems they share, the camera's fields and rules,
how each view projects and clips, and the inputs that place each renderer's
content in the world. :ref:`shader-language-camera` gives the syntax that
declares the camera.

The 3D World
------------

- The world is right-handed. +X is to the right, +Y is up, and +Z points
  toward the viewer of the default camera. Seen from above, the image top is
  -Z.
- A volume at unit placement spans ``[-1, 1]`` on each axis: two world units,
  as a scene ``volume()`` at ``scale: 1`` does.
- Angles are degrees. A positive rotation follows the right-hand rule. An
  Euler rotation turns about X, then Y, then Z: R = Rz · Ry · Rx.

The 2D Image
------------

The image coordinate system is the presented frame. Its origin is at the
bottom left, +x is to the right and +y is up, and it runs from ``0`` to ``1``
across the full output. A tile's offset is measured from the same corner.

A 2D surface holds its bottom row first on both backends. So in a fragment
shader ``gl_FragCoord.y`` (GLSL) and ``@builtin(position).y`` (WGSL) both count
up from the bottom of the image, and both backends convert a fragment
coordinate to image coordinates the same way:

.. code-block:: glsl

   vec2 image = (gl_FragCoord.xy + tileOffset) / fullResolution;

On WGSL the expression is the same, with ``position.xy`` in place of
``gl_FragCoord.xy``. ``tileOffset`` and ``fullResolution`` are the tile's
offset and the full output's size (:doc:`tile-rendering`). Without a tile,
``tileOffset`` is zero and ``fullResolution`` is the output's size.

``readPixels()`` returns the image's top row first on both backends.

Content to World
----------------

- **Volumes.** A ``vol`` surface maps onto its node's local ``[-1, 1]`` cube:
  atlas x is X, the row within a slice is Y, and the slice index is Z, with
  +Y up. The extent is the cube. The landscape fills whole cells, and a scene
  ``volume()`` samples at cell corners.
- **Particles.** A particle renderer maps 3D agent positions to the world by
  dividing them by 40, so an attractor's ±40 units span ±1 world units.
  Particles whose positions are in the ``0`` to ``1`` range keep their own
  mapping in orthographic mode (see the particle renderers' inputs below).
- **Heightfields.** ``synth3d/heightmap3d`` and ``points/heightGrid`` place
  the image's right on +X and the image's top on -Z.

The Program Camera
------------------

The camera is declared by the scene's ``camera()`` node, or, in a program with
no scene, by a ``camera(…)`` statement. A program that declares none uses the
default camera.

.. list-table::
   :header-rows: 1
   :widths: 12 10 18 20 40

   * - Field
     - Type
     - Default
     - Binding range
     - Rule
   * - ``pos``
     - ``vec3``
     - ``[0, 0, 5]``
     - ±100 world units per component
     - Not equal to ``target``.
   * - ``target``
     - ``vec3``
     - ``[0, 0, 0]``
     - ±100 world units per component
     -
   * - ``up``
     - ``vec3``
     - ``[0, 1, 0]``
     - ±1 per component
     - An ``up`` parallel to the view direction is replaced: by -Z looking
       down, by +Z looking up, and by +Y where ``up`` itself lies along Z.
   * - ``fov``
     - ``float``
     - ``60``
     - 1 to 179 degrees
     - The vertical field of view: greater than 0 and at most 179.
   * - ``height``
     - ``float``
     - ``2``
     - 0.01 to 100 world units
     - The vertical extent of an orthographic view: greater than 0.
   * - ``near``, ``far``
     - ``float``
     - ``0.1``, ``1000``
     - 0.0001 to 10000 world units
     - 0 < ``near`` < ``far``.

- **Ranges.** A binding range applies only to what a binding selects. A
  literal value is checked by the rule alone.
- **Bindings.** ``fov``, ``height``, ``near`` and ``far`` accept ``osc()``,
  ``midi()`` and ``audio()``, and ``pos``, ``target`` and ``up`` accept them
  for each component (:ref:`vector values <shader-language-vectors>`). A bound field selects
  within its range by the rule of an effect parameter, so a bound camera can
  move through the world. Scene nodes keep their own rule, in which a bound
  position takes the ``0..1`` value as it is.
- **The defaults** are the scene camera's, so a scene program frames as
  before.
- **The host** reads and writes the camera as ``renderer.camera`` (below).

Projection and Clipping
-----------------------

- **Perspective.** A vertical field of view ``fov``, with an aspect of the
  output's width over its height.
- **Orthographic.** A vertical extent ``height``, and a horizontal extent of
  ``height`` times the aspect. The image is aspect-correct.
- **Which applies.** The scene renders in perspective only. Each of the three
  renderers chooses its projection by its own ``viewMode``, and all of them
  read the same camera.
- **Clipping.** ``near`` and ``far`` clip the scene. The renderers keep their
  own clipping, in world units, whatever the camera's ``near`` and ``far``:

  - the particle renderers cull points at a view depth of 0.0025 world units
    in perspective, with no far plane, and do not cull in orthographic or flat
    mode;
  - the landscape starts its rays at a view depth of 0.0025 world units, with
    no far plane.

- **Clip space and depth** are the runtime's. No effect shader converts
  between the backends' clip spaces itself.

The View Globals
----------------

Every effect pass receives these uniforms beside ``resolution`` and
``aspect``. A shader declares the ones it reads.

.. list-table::
   :header-rows: 1
   :widths: 28 10 62

   * - Uniform
     - Type
     - Meaning
   * - ``viewMatrix``
     - ``mat4``
     - World to view.
   * - ``projectionMatrix``
     - ``mat4``
     - View to clip, in perspective, in the backend's own clip space, and for
       the tile when tiling.
   * - ``inverseViewProjection``
     - ``mat4``
     - The inverse of ``projectionMatrix * viewMatrix``.
   * - ``viewPosition``
     - ``vec3``
     - The camera's position, in world units.
   * - ``viewNear``, ``viewFar``
     - ``float``
     - The clip distances.
   * - ``viewTanHalfFov``
     - ``float``
     - tan(fov / 2), for a renderer that builds its own rays.
   * - ``viewOrthoHeight``
     - ``float``
     - The vertical extent of an orthographic view. Its horizontal extent is
       this times ``aspect``.

A tile region applies to every view: in a tiled export, each tile's matrices
are its sub-frustum, so the tiles join.

The host reads and writes the camera as ``renderer.camera``. A write sets the
named fields together, takes effect on the next frame, and does not change the
program's text. A refused write throws and changes nothing. In a scene
program, ``sceneTree.camera`` is the same object, so a host write to it moves
the landscape and the particles too.

The Renderers' Inputs
---------------------

The three renderers take no camera of their own. Each places its content in
the world with these inputs, and the program camera views it.

.. list-table::
   :header-rows: 1
   :widths: 22 30 48

   * - Input
     - Type and range
     - Meaning
   * - ``rotation``
     - ``vec3``, 0 to 360 degrees per component
     - Rotates the content about its centre, about X, then Y, then Z.
   * - ``translation``
     - ``vec3``, ±100 world units per component
     - Moves the rotated content in the world.
   * - ``zoom``
     - ``float``, 0.01 to 100
     - Scales the projected image about its centre.
   * - ``panX``, ``panY``
     - ``float``, ±1
     - The landscape only: shifts the image before the zoom.
   * - ``focalDistance``, ``sizeDistance``, ``brightnessDistance``
     - ``float``, 0 to 12.5 world units
     - ``pointsBillboardRender`` only: its focus and fade distances.
   * - ``viewMode``
     - choice
     - ``perspective`` or ``ortho``, and for the particle renderers also
       ``flat``.

.. list-table:: Defaults
   :header-rows: 1
   :widths: 22 39 39

   * - Input
     - The landscape
     - The particle renderers
   * - ``rotation``
     - ``[45, 324.73561, 330]``, the isometric view
     - ``[17.1887, 0, 0]``
   * - ``translation``
     - ``[0, 0, 0]``
     - ``[0, 0, 0]``
   * - ``zoom``
     - ``0.567012``, the isometric fit
     - ``0.8``
   * - ``viewMode``
     - ``ortho``
     - ``flat``

- **Flat mode** ignores ``rotation``, ``translation``, ``zoom`` and the
  camera. In a tiled export it takes the tile as an image offset, as 2D
  effects do.
- **Orthographic depth.** An orthographic projection does not depend on
  depth, so the part of ``translation`` along the camera's view direction
  leaves the image unchanged. It still moves the content along the view, which
  the billboard renderer's depth terms read. ``translation`` is in world units,
  so which of its components that is depends on the camera: with the default
  camera, which looks down -Z, it is the Z component.
- **2D-range particles.** In orthographic mode, a particle whose position is
  in the ``0`` to ``1`` range on X and Y, with Z near 0, is centred about
  ``(0.5, 0.5)`` and projects at 140 times its view position.
- **The billboard renderer.** Its focus and fade distances are in world units,
  and its depth terms run in every 3D mode. ``aperture`` is unchanged.
- **The landscape** lights its content in the world, after its rotation.
  Its geometry output has depth as the view depth over 8 world units, in both
  modes, and normals in the world frame.
