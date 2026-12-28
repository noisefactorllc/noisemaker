.. _shader-scene:

Scene Graph
===========

.. stability:begin scene

.. note::

   Experimental. Complete and supported in Noisemaker 1.x, outside the 1.x stability guarantee. It seeds the Noisemaker 2.x feature set. See :ref:`shader-experimental`.

.. stability:end scene

``scene()`` adds a third dimension to the Polymorphic DSL. A scene program
describes a camera, lights, and a hierarchy of meshes and volumes with PBR
materials. The :ref:`deferred renderer <shader-deferred-rendering>` turns that
description into pixels and writes the result into an ordinary pipeline
surface, so 3D output composes with the existing 2D filter library rather than
needing its own post-processing stack.

The scene vocabulary and its renderer first shipped, as experimental features,
in Noisemaker 1.5.0.

Scene nodes are not effects and need no ``loadEffect()``; the one extra hosting
step is described under `Hosting`_.

.. raw:: html

   <div class="scene-viewer-container" data-default-scene="materials-lab">
     <div class="scene-viewer-example">
       <div class="scene-viewer-canvas-wrapper">
         <canvas class="scene-viewer-canvas" width="384" height="384" role="img" aria-label="Live 3D scene preview"></canvas>
         <div class="scene-viewer-loading">Loading...</div>
       </div>
       <div class="scene-viewer-controls">
         <div class="scene-viewer-select-wrapper">
           <label for="scene-example-select">Example</label>
           <select class="scene-viewer-select" id="scene-example-select">
             <option>Loading examples...</option>
           </select>
         </div>
         <div class="scene-viewer-code-wrapper">
           <div class="scene-viewer-code-header">
             <label for="scene-example-code">Scene Program</label>
             <div class="scene-viewer-actions">
               <button type="button" class="scene-viewer-run">Run</button>
               <button type="button" class="scene-viewer-reset">Reset</button>
             </div>
           </div>
           <textarea class="scene-viewer-code" id="scene-example-code" spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="off" aria-describedby="scene-example-status"></textarea>
         </div>
         <div class="scene-viewer-status" id="scene-example-status" role="status" aria-live="polite"></div>
       </div>
     </div>
   </div>
   <script src="/_static/noisemaker-shaders-core.min.js"></script>
   <script src="/_static/scene-viewer.js"></script>

Quick start
-----------

.. code-block:: none

   search filter, synth

   scene(
     ambient: 0.15,
     background: [0.05, 0.05, 0.1],

     camera(fov: 60, pos: [0, 3, 8], target: [0, 0, 0]),
     light(type: "directional", dir: [-1, -1, -1], intensity: 2),

     mesh("sphere", radius: 1.5, pos: [0, 1, 0])
       .material(solid(color: [0.9, 0.9, 0.95]).pbr(metallic: 0.1, roughness: 0.6))
   ).write(o0)

   read(o0).bloom(threshold: 0.7, radius: 15, taps: 45).vignette(brightness: 0.2).write(o1)

   render(o1)

Two ways to run it:

- **The shader demo.** Open the demo, press *Edit DSL program*, paste the
  program, press *run*. The status line reads ``compiled successfully`` or
  ``compilation failed:`` followed by the reason. Scene nodes have no sliders
  in the demo — the sidebar shows only the 2D effects after the scene, and
  the scene itself is edited as text.
- **Your own page.** See `Hosting`_.

What you should see: a pale sphere lit from the upper right on a dark blue
background, with a soft bloom. If the frame is a flat grey silhouette, the
scene compiled but has no lights — see `Lights`_. If it is empty, nothing is
in front of the camera — see `Coordinate system and units`_.

The ``search`` line names no namespace for ``scene()`` itself; it is there for
the 2D effects chained after the scene (``bloom`` and ``vignette`` live in
``filter``). A scene program with no 2D effects still needs the directive, as
every program does, but it can name any namespace.

A scene behaves like any other generator: it must terminate in ``.write(oN)``,
and everything downstream of that write is ordinary effect chaining.

``//`` comments may appear anywhere in a scene, including between the
arguments of ``scene()``. Comments inside an argument list are dropped when a
program is re-emitted from its parsed form, which the demo does whenever a
parameter is changed from the sidebar; comments on their own lines between
statements are preserved.

.. note::

   This is mesh rendering — cameras, geometry and PBR materials. It is a
   separate subsystem from :ref:`the volumetric 3D pipeline <shader-3d-pipeline>`,
   which marches density fields held in ``vol`` and ``geo`` surfaces. Both
   terminate in ordinary surfaces, so they can be composited together, and
   `Volumes`_ brings a ``vol`` surface into the scene graph as a node.

Coordinate system and units
---------------------------

The scene is a right-handed space with ``+Y`` up. A scene that declares no
``camera()`` gets one at ``[0, 0, 5]`` looking at the origin, and from there
``+X`` runs to the right of the frame, ``+Y`` runs up, and ``+Z`` comes out of
the screen toward the viewer. Objects at negative ``Z`` are farther away.

The shipped demo scenes keep their camera on that same ``+Z`` side, so in
``hello-engine.dsl`` the box at ``x: 3`` is on the right and the torus at
``x: -3`` on the left. A camera placed at negative ``Z`` looking back toward
the origin sees the world from the other side, with ``+X`` on the viewer's
**left**; that is not wrong, but remember which side you chose when placing
things.

Distances are unitless world units. Every primitive is centred on its node, so
this is how big each one is at ``scale: [1, 1, 1]``:

.. list-table::
   :header-rows: 1
   :widths: 16 84

   * - Primitive
     - Extent at scale 1
   * - ``sphere``
     - ``radius: 1`` spans two units across.
   * - ``box``
     - ``size: [1, 1, 1]`` spans one unit per axis (width, height, depth).
   * - ``plane``
     - Lies flat in the XZ plane facing ``+Y`` — a floor by default —
       ``width`` along X and ``height`` along Z. It is single-sided: seen from
       below it is invisible. Tilt it with ``rot`` to make a wall; stood up
       with ``rot: [90, 0, 0]`` it faces ``+Z``, toward the default camera,
       and shows a ``surface()`` texture upright.
   * - ``cylinder``
     - Axis along Y, ``height`` split evenly above and below the node, capped.
   * - ``torus``
     - Ring lies flat in the XZ plane, tube axis Y. ``radius`` is the ring
       radius and ``tube`` the tube radius, so the outer edge is at
       ``radius + tube``.
   * - ``cone``
     - Points along +Y with a closed base at the bottom.
   * - ``capsule``
     - Extends along Y. The height includes both hemispheres.
   * - ``icosphere``
     - The vertices lie on a sphere of the given radius.
   * - ``grid``
     - Lies in XY facing +Z, with width along X and height along Y.
   * - ``volume()``
     - The local ``[-1, 1]`` cube: **two** units per axis, twice a unit box.
       See `Volumes`_.

Angles are degrees everywhere: ``fov``, ``rot``, a spot light's ``angle``.
``rot: [x, y, z]`` turns the node about the world X axis first, then Y, then
Z, following the right-hand rule: ``rot: [0, 90, 0]`` swings the node's ``+X``
side around to ``-Z``, and ``rot: [90, 0, 0]`` swings ``+Y`` to ``+Z``. A node's
``scale`` is applied first, then ``rot``, then ``pos``.

A light's ``dir`` is the direction the light **travels**: ``[0, -1, 0]`` is a
light shining straight down from above. A spot light's ``dir`` is the axis of
its cone, pointing away from the light.

Structure
---------

.. code-block:: none

   SceneCall      ::= 'scene' '(' SceneArg ( ',' SceneArg )* ')'
   SceneArg       ::= Kwarg | CameraCall | LightCall | EnvironmentCall | NodeChain
   GroupCall      ::= 'group' '(' ( GroupArg ( ',' GroupArg )* ','? )? ')'
   GroupArg       ::= Kwarg | NodeChain | CameraCall | LightCall
   NonSolidCall   ::= ( 'billboard' | 'sprite' | 'line' | 'ribbon' ) '(' ArgList? ')'
   NodeChain      ::= ( MeshCall | NonSolidCall | VolumeCall | GroupCall | ScatterCall | EchoCall ) ( '.' NodeLink )*
   ScatterCall    ::= 'scatter' '(' ( Kwarg ',' )* NodeChain ( ',' NodeChain )* ','? ')'
   EchoCall       ::= 'echo' '(' ( Kwarg ',' )* NodeChain ( ',' NodeChain )* ','? ')'
   VolumeCall     ::= 'volume' '(' ArgList ')'
   NodeLink       ::= MaterialCall | 'reflector' '(' ')' | WireframeLink | DeformLink
   DeformLink     ::= 'deform' '(' Kwarg ( ',' Kwarg )* ','? ')'
   WireframeLink  ::= 'wireframe' '(' ArgList? ')'
   MaterialCall   ::= 'material' '(' MaterialSpec ')'
   MaterialSpec   ::= ( 'solid' | 'surface' ) '(' ArgList? ')' ( '.' MaterialTerm )*
   MaterialTerm   ::= 'pbr' '(' ArgList? ')' | 'emit' '(' ArgList? ')' | MaterialBlend
   MaterialBlend  ::= 'blend' '(' ArgList? ')'

Only one ``scene()`` is permitted per program. Scene children are positional
arguments; settings are keyword arguments, and the two may be interleaved.

The geometry calls, including :ref:`sprites and paths <shader-scene-non-solid>`,
are children of a scene or group. A bare value such as ``scene(0.15, ...)``
raises ``Unknown scene child '<name>'``.

Geometry and groups accept ``.material()``. A mesh also accepts
``.wireframe()`` or, for a plane, ``.reflector()``. Any other link raises
``Unknown link '<name>()' on <kind>()``; transforms are keyword arguments on the
node itself, so ``mesh("sphere").pos([0, 0, -4])`` is that error and not a
placement. ``camera()``, ``light()`` and ``environment()`` take no link, and
one written there is the same error.

Every scene error names the line and column of the offending argument, in the
form ``<message> at line N col M``, and an "unknown" error lists what would
have been accepted — ``Unknown mesh type 'pyramid' (expected: sphere, box, plane,
cylinder, torus, cone, capsule, icosphere, grid)``. In the demo it appears in the status line
as ``compilation failed: <message>``; in host code it is the rejection of
``renderer.compile()``.

Name resolution
^^^^^^^^^^^^^^^

The validator first resolves every chain call against the registered effects in
the active :ref:`search order <shader-language>`. ``solid`` is both a scene
material source and the ``synth/solid`` generator, and a top-level ``solid()``
under ``search synth`` still compiles to the 2D effect.

Only ``scene`` falls through to the scene layer when no effect matches. The
other eleven names — ``camera``, ``light``, ``environment``, ``mesh``,
``volume``, ``group``, ``material``, ``solid``, ``surface``, ``pbr`` and
``emit`` — are children *inside* a ``scene()`` call and never reach the chain.
Written as a chain element with no effect behind them they raise
``Unknown effect: '<name>'. Scene nodes like <name>() are only valid inside
scene().`` A ``camera(…)`` statement on its own, with no ``write()``, is the
camera of a program with no scene (see :ref:`shader-language-camera`).

``scene()`` is a generator: it must start its chain. ``noise().scene(...)`` has
no meaning — the incoming surface would simply be discarded — and raises
``scene() is a generator and must start a chain``.

Everything inside the parentheses of ``scene()`` is preserved as argument AST
and is never validated against the effect registry, which is why terms like
``reflector()`` need no registration.

Settings
--------

Keyword arguments on ``scene()`` configure the renderer. All are optional.
The scalar settings must be finite non-negative numbers (``ssaoRadius``
greater than zero), the colour settings finite non-negative ``[r, g, b]``
triples, and none accepts an automation descriptor — a descriptor raises
``scene() <setting> does not accept osc(), midi() or audio()``.

.. list-table::
   :header-rows: 1
   :widths: 22 16 62

   * - Setting
     - Default
     - Meaning
   * - ``ambient``
     - ``0.1``
     - Uniform ambient term. Supplies the default for ``sky`` and ``ground``.
   * - ``sky``
     - ``ambient``
     - Upper hemisphere ambient colour, ``[r, g, b]``.
   * - ``ground``
     - ``ambient``
     - Lower hemisphere ambient colour, ``[r, g, b]``.
   * - ``background``
     - ``[0, 0, 0]``
     - Colour where no geometry is hit.
   * - ``exposure``
     - ``1``
     - Multiplier applied before tonemapping.
   * - ``ssao``
     - ``1``
     - Strength of screen-space ambient occlusion. ``0`` disables it.
   * - ``ssaoRadius``
     - ``0.75``
     - World-space sampling radius for SSAO.
   * - ``reflections``
     - ``1``
     - Strength of screen-space and planar reflections.
   * - ``reflectionProbe``
     - none
     - ``[x, y, z]`` position to capture a cubemap probe from. Must be a finite
       vec3.
   * - ``reflectionProbeSize``
     - ``128``
     - Probe cube face resolution. Integer in ``16..512``; requires
       ``reflectionProbe``.

.. _shader-scene-hierarchy:

Camera
------

.. stability:begin scene.hierarchy2

.. stability:end scene.hierarchy2

``camera()`` declares the program's one camera (see
:ref:`shader-language-camera`). It is optional. Every keyword has a default, so
the node as a whole does too: a scene that declares no camera gets ``fov: 60``,
``near: 0.1``, ``far: 1000``, ``pos: [0, 0, 5]``, ``target: [0, 0, 0]``,
``up: [0, 1, 0]`` and ``height: 2``. Declaring ``camera()`` with no keywords is
the same thing written out.

Perspective remains default. ``height`` is the vertical world span for
orthographic and retains the shared camera range. FOV is ignored only by
the scene renderer in orthographic mode and preserved in the tree.

``renderer.camera`` remains a ``ProgramCamera`` containing local authored
fields. Host writes update those local fields and the next scene frame
reapplies the parent transform. Mixed scene/non-scene programs observe the
same local ``renderer.camera``. Non-scene renderers ignore scene projection.

Unknown keywords are errors, and so is a positional argument: ``camera(60)``
raises ``camera() takes keyword arguments only``. ``fov`` must lie between
``0`` and ``179`` degrees, ``height``, ``near`` and ``far`` must be greater
than zero, ``far`` must be greater than ``near``, and ``pos`` must not equal
``target``. Declare at most one camera: a second ``camera()``, in the scene or
as a statement beside it, is a compile error at the second one.

.. code-block:: none

   camera(fov: 52, pos: [0, 3.2, 8.5], target: [0, 0.6, 0])

.. code-block:: none

   camera(projection: "orthographic", height: 4)

.. list-table::
   :header-rows: 1
   :widths: 18 22 60

   * - Keyword
     - Default
     - Meaning
   * - ``projection``
     - ``"perspective"``
     - ``"perspective"`` | ``"orthographic"``
   * - ``fov``
     - ``60``
     - Vertical field of view of a perspective view, in degrees.
   * - ``near``
     - ``0.1``
     - Near clip distance.
   * - ``far``
     - ``1000``
     - Far clip distance.
   * - ``pos``
     - ``[0, 0, 5]``
     - Eye position.
   * - ``target``
     - ``[0, 0, 0]``
     - Look-at point.
   * - ``up``
     - ``[0, 1, 0]``
     - Up direction.
   * - ``height``
     - ``2``
     - Vertical extent of an orthographic view.

The camera's up vector is ``up``, ``+Y`` by default. A camera aimed exactly
straight down or straight up cannot use ``+Y``, and takes ``-Z`` as up when it
looks down and ``+Z`` when it looks up: the frame a viewer on the ``+Z`` side
reaches by tilting until the view is vertical, with ``+X`` still on the right.

Every numeric camera field accepts ``osc()``, ``midi()`` and ``audio()``, and
``pos``, ``target`` and ``up`` accept them per component, so the DSL can orbit
or dolly the camera over time. A bound field selects within its binding range,
not within ``0..1`` (see :ref:`shader-language-camera`):
``pos: [osc(type: saw), 2, 8]`` sweeps ``x`` from ``-100`` to ``100``.
Host code can also drive the camera (see `Controlling a scene from host
code`_).

Lights
------

``type`` selects the light model and determines which other keywords apply. It
defaults to ``"directional"``; an unrecognised value raises
``Unknown light type``.

.. code-block:: none

   light(type: "directional", dir: [-0.6, -1, -0.4], color: [1, 0.96, 0.88], intensity: 1.6)
   light(type: "point", pos: [0, 4, 6], intensity: 0.25, falloff: 0)
   light(type: "spot", pos: [3, 6, 2], dir: [-0.35, -1, -0.25], angle: 24, penumbra: 0.35)

.. list-table::
   :header-rows: 1
   :widths: 16 14 18 52

   * - Keyword
     - Default
     - Applies to
     - Meaning
   * - ``color``
     - ``[1, 1, 1]``
     - all
     - Light colour.
   * - ``intensity``
     - ``1``
     - all
     - Scalar brightness: a finite non-negative number, or a descriptor (see
       `Animation`_).
   * - ``dir``
     - ``[0, -1, 0]``
     - directional, spot
     - Direction the light travels.
   * - ``pos``
     - ``[0, 0, 0]``
     - point, spot
     - World position.
   * - ``falloff``
     - ``1``
     - point, spot
     - Distance attenuation. Must be non-negative; ``0`` disables falloff.
   * - ``angle``
     - ``45``
     - spot
     - Cone half-angle in degrees.
   * - ``penumbra``
     - ``0.1``
     - spot
     - Softness of the cone edge.
   * - ``shadow``
     - ``false``
     - directional
     - Whether meshes and volumes block the light: ``true`` or ``false``, written
       out. See :ref:`Cast shadows <shader-scene-shadow>`.

A keyword outside a type's column is an error: ``pos`` on a directional light
raises ``Unknown keyword 'pos' for light()``. A positional argument is an
error too: ``light("point")`` raises ``light() takes keyword arguments only``.

Any number of lights may be declared. A scene with no ``light()`` is lit by
the ambient hemisphere alone (``ambient``, ``sky``, ``ground``) — it compiles
and renders, but as a flat silhouette with no shading. Lights take no ``id``;
from host code they are reached by index in declaration order.

Point and spot intensities are divided by distance squared (see
:ref:`shader-deferred-rendering`), so a spot several units away needs an
``intensity`` in the tens where a directional light needs about ``1``–``3``.

Only a directional light with ``shadow: true`` is blocked by what stands in its
way. Under every other light a mesh does not darken the floor beneath it, and
one object does not shade another. Contact darkening then comes from
screen-space ambient occlusion on the ambient terms only.

.. _shader-scene-deform:

Mesh deformation
^^^^^^^^^^^^^^^^

.. stability:begin scene.deform

.. stability:end scene.deform

.. code-block:: none

   scene(
     mesh("grid", segX: 32, segY: 32).deform(mode: "wave", strength: 0.2, frequency: 5, phase: 0.5),
     mesh("box").deform(mode: "twist", strength: 1)
   ).write(o0)

Use one ``.deform()`` link on a mesh. Give it a ``mode`` and a finite
``strength``. A strength of zero leaves the mesh unchanged. The modifier
moves existing vertices, so use enough subdivisions to describe the curve.
It runs in object space before the mesh transform and any copies. The
renderer reconstructs normals from the local change in the surface.

* ``"twist"`` rotates around Y. ``"bend"`` curves the Y axis toward X.
  Strength is in radians per unit of Y. ``"taper"`` scales X and Z by
  one plus strength times Y.
* ``"wave"`` adds a sine wave to Y. Its angle is X times ``frequency`` plus
  ``phase`` in radians. Phase defaults to zero.
* ``"noise"`` displaces Y by signed noise sampled at the scaled position.
  Set ``seed`` to an unsigned 32-bit integer. The default is zero.
* ``"heightMap"`` reads the red channel of a surface such as ``heightMap: o1``.
  Write the surface earlier in the program to use the current frame.
  X and Z, scaled by frequency and offset by half a unit, give the texture
  coordinates. Samples clamp to the edge. Keep the red channel in the
  zero to one range for shadow bounds.

Frequency defaults to one for waves, noise and height maps. The parameters
are constant for a draw. Blended meshes and copies use the same deformation
as opaque meshes. Deformed meshes receive lighting but cannot act as planar
reflectors, analytic world bodies or area lights.

.. _shader-scene-echo:

Scene echoes
^^^^^^^^^^^^

.. stability:begin scene.echo

.. stability:end scene.echo

.. code-block:: none

   scene(
     echo(copies: 5, span: 0.25, opacity: [1, 0.15], scale: [1, 0.5],
       sprite(pos: [4 * time - 2, 0, 0]).material(solid(color: [1, 0.4, 0.1]).blend())
     )
   ).write(o0)

The current pose counts as one copy. Use ``step`` for the time between
copies or ``span`` for the interval from newest to oldest, in fractions
of a loop. With neither, all copies sample the current pose. The default
``boundary: "wrap"`` samples across the loop seam. Use ``"clamp"`` to
stop at the start. The default ``order: "oldestFirst"`` draws the current
pose last. Use ``"newestFirst"`` to reverse the order.

Both decay pairs run from newest to oldest, independently of draw order.
``curve`` uses the same choices as ``replicate()`` and defaults to
``"linear"``. Scale acts about each mesh origin. A zero scale omits that
copy. Opacity multiplies the material's ``.blend()`` opacity. Both pairs
default to ``[1, 1]``.

Use a mesh, sprite, billboard, line, ribbon, group or a template with
``replicate()``, ``scatter()`` or ``iterate()``. Outer transforms stay
at the current time. Cameras, lights, volumes, reflectors, nested echoes
and live MIDI or audio inputs cannot appear inside the template.

.. _shader-scene-scatter:

Seeded scene placement
^^^^^^^^^^^^^^^^^^^^^^

.. stability:begin scene.scatter

.. stability:end scene.scatter

.. code-block:: none

   scene(
     scatter(layout: "ring", count: 12, radius: 2, seed: 7, scaleVariation: 0.3,
       billboard(width: 0.25, height: 0.25)
     ).material(solid(color: [0, 1, 0]).blend(mode: "add", opacity: 0.5))
   ).write(o0)

Inside a scene, ``scatter()`` places the whole template at each sample. On
an image chain, ``.scatter()`` still applies the image filter. Use a mesh,
sprite, billboard, line, ribbon or group as a template. The material on
the scatter applies to children without a material of their own. Nested
templates multiply the number of instances. The scene limit is 65535
instances in total. Cameras, lights, reflectors and volumes cannot be copied.

The default layout is ``"grid"`` with ``count: 1``. The placement seed defaults
to the program seed, or zero when absent. Each scatter has its own stream
in scene order. Use ``appearanceSeed`` and ``rotationSeed`` to vary size and
rotation independently of placement. Both default to the placement seed.
All seeds are unsigned 32-bit integers. Set ``center``, ``scale`` and
``rotation`` with XYZ vectors. ``scaleVariation`` ranges from zero to one.
``rotationVariation`` gives the maximum deviation per axis. All angles are
in degrees. Layout settings are fixed when the program compiles.

* ``"grid"`` and ``"cloud"`` divide ``extent`` into XYZ cells. The product of
  ``cells`` must equal ``count``. The default ``jitter`` is zero on a grid and
  one in a cloud. For ``"clusters"``, match the cells to ``clusters`` and
  set ``spread`` to control the width of each cluster.
* ``"ring"`` uses ``radius``, ``innerRadius``, ``phase`` and ``sweep``.
  ``"spiral"`` uses ``radius``, ``phase``, ``turns`` and ``pitch``.
  ``"path"`` follows a list of XYZ ``points`` by distance. Set ``closed: true``
  to join the endpoints. Each curve accepts ``jitter`` from zero to one.
* ``"box"`` fills an XYZ ``extent``. ``"sphere"`` fills a volume of the given
  ``radius``. ``"shell"`` samples the outer ``thickness`` at that radius.
* ``"mesh"`` samples triangles by area after applying ``meshScale``. Supply
  ``positions`` as a flat list of XYZ triples, three vertices per triangle.
  Both mesh and shell accept a signed ``normalOffset``.
* ``"mask"`` and ``"height"`` weight placement by ``source: o1``. Choose ``channel``
  from ``"r"`` (default), ``"g"``, ``"b"``, ``"a"`` or ``"luma"``. Values above
  ``threshold`` contribute according to ``curve`` (``"linear"``, ``"smoothstep"``
  or ``"power"`` with an exponent in ``power``). Texture rows advance along Y.
  Height also raises each sample along Z by the channel value times ``heightScale``.
* ``"volume"`` takes ``source: vol0`` and the same weight controls as a mask.
  Each square slice advances along Z. All weighted layouts accept ``extent``,
  ``offset``, ``normalOffset`` and ``jitter``. Use a separate material to color the mesh.
* ``"points"`` reads the first ``count`` slots of ``source: xyz0``. The XYZ channels
  give position and a positive fourth channel marks a live slot. Dead slots
  leave gaps. The default ``space: "image"`` centers normalized positions about
  ``pivot: [0.5, 0.5, 0]`` and scales by ``extent``. Use ``"object"`` for local
  units or ``"world"`` for positions already in world space. The default
  ``boundary: "open"`` keeps outside points. Choose ``"wrap"`` or ``"discard"``
  to wrap or drop them. Reading positions never steps the emitter.

.. code-block:: none

   search synth
   gradient().write(o1)
   scene(scatter(layout: "height", source: o1, count: 128, extent: [3, 3, 1],
                 mesh("box", size: [0.05, 0.05, 0.05]))).write(o0)
   render(o0)

Place the producer before the scene to use its current output. Each draw
reads each source once and builds one distribution per weighted layout.
Cube faces share the sample set. Each source can contain up to 1,048,576
texels. A missing source or a field with no positive weight produces no
instances. Inspect ``sceneTree.scatterDiagnostics`` for ``missing-source``
or ``zero-mass``.

.. _shader-scene-non-solid:

Sprites, billboards, paths and wireframes
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

.. stability:begin scene.nonSolid

.. stability:end scene.nonSolid

.. code-block:: none

   scene(
     billboard(width: 1, height: 2).material(surface(o1).blend(opacity: 0.6)),
     sprite(pos: [1, 0, 0], rot: [0, 30, 0]),
     line(points: [[-1, 0, 0], [0, 1, 0], [1, 0, 0]], width: 0.05),
     ribbon(points: [[0, -1, 0], [1, 0, 1], [2, 1, 0]], widths: [0.2, 0.4, 0.1], twist: 90),
     mesh("box").wireframe(width: 0.02)
   ).write(o0)

A ``sprite()`` lies in its local XY plane. A ``billboard()`` aligns that
plane with the main camera, with the authored rotation relative to the
camera axes. Both keep their world position. Set ``width`` and ``height``
in local units. Each defaults to 1.

A ``line()`` or ``ribbon()`` joins a list of distinct XYZ points with a
two-sided strip. Consecutive duplicate points collapse. Use ``closed: true``
to join the ends. Width is the full distance across the strip, in local
units, and defaults to 1. A ribbon accepts a positive width per input
point in ``widths`` and distributes ``twist`` in degrees along its length.

Append ``.wireframe(width: 0.02)`` to a primitive or loaded mesh to draw
each triangle edge once, including face diagonals. Choose a positive
width in local units. The default is 1. A wireframe cannot be a reflector.

.. _shader-scene-transparency:

Transparent meshes
^^^^^^^^^^^^^^^^^^

.. stability:begin scene.transparency

.. stability:end scene.transparency

.. code-block:: none

   scene(
     mesh("box"),
     mesh("plane", pos: [0, 0, 1]).material(solid(color: [0, 1, 0]).blend(opacity: 0.5)),
     mesh("sphere").material(surface(o1).blend(mode: "add", opacity: 0.35))
   ).write(o0)

Append ``.blend()`` once to a ``solid()`` or ``surface()`` material. The default
``mode: "alpha"`` mixes the mesh colour over the existing image. Use
``mode: "add"`` to add the colour scaled by opacity. Opacity defaults to 1
and accepts a number from 0 to 1 or a live binding, including an iterator's
``i.pos``.

Draw distant transparent meshes first. They draw in scene order after
reflections, with fog and without deferred lighting. Opaque surfaces hide
fragments behind them. Blended meshes leave depth unchanged and stay out
of shadows, indirect lighting, mirrors and reflection probes.

.. _shader-scene-shadow:

Cast shadows
^^^^^^^^^^^^

.. stability:begin scene.shadow

.. stability:end scene.shadow

.. code-block:: none

   scene(
     light(type: "directional", dir: [-1, -2, -1], shadow: true),
     mesh("plane", width: 20, height: 20),
     mesh("box", pos: [0, 0.5, 0]),
     ...
   ).write(o0)

Every mesh, copy and volume then casts a shadow of this light, onto itself too,
and every lit surface receives it. At most two lights of a scene take
``shadow: true``. A third raises
``At most 2 lights of a scene can cast shadows``.

Each of these lights has a map of 2048 by 2048 texels that fits itself to the
scene. The closer the casters stand together, the finer their shadows are. A
large ``plane``, ``grid`` or ``box``, such as a floor, does not make them
coarser, unless it dips behind another large one. That holds for 16 such meshes
at most, so one large ``plane`` is better than a floor of many tiles.

Limits:

- The edge of a shadow is about three texels of the map wide, at every distance
  from the caster. Casters spread over 100 units share texels of about 0.05
  units.
- When a large ``plane``, ``grid`` or ``box`` moves over the edge of another one,
  all shadows of the light become coarser from one frame to the next.
- Two surfaces that nearly touch do not shadow each other. How close that is
  depends on the texel. It is more under a low light, and far from the origin.
- An object thinner than a texel can lose its shadow.
- On a smooth mesh with few segments, the edge between light and shadow follows
  the facets.
- The back of a ``plane`` gets nothing from such a light. That shows in a
  ``.reflector()``, which mirrors both sides of a face.
- Point and spot lights and the area lights of ``gi()`` cast no shadow.

Environment
-----------

``environment()`` promotes a pipeline surface to an environment map that lights
the scene and shows up in reflections.

.. code-block:: none

   gradient(color1: [0.5, 0.65, 0.95], color2: [0.14, 0.1, 0.2], colorCount: 2).write(o3)

   scene(
     environment(o3, intensity: 0.55),
     ...
   ).write(o0)

The positional argument must be a surface reference (``o0``–``o7``); anything
else raises ``environment() expects a surface reference``, and a second
positional raises ``environment() takes one positional argument, the surface
reference``. ``intensity`` defaults to ``1`` and must be a finite non-negative
number. Declare at most one: a second raises ``Only one environment() per
scene is supported``.

The top row of the 2D program is the sky and the bottom row the ground, on
both backends: a ``gradient()`` whose first colour renders at the top of the
frame puts that colour overhead.

The environment is **never drawn**: pixels with no geometry still take the flat
``background`` colour. To see a sky behind your meshes, composite one in 2D
after the scene — for example by mixing the scene surface over the same
gradient.

.. _shader-scene-fog:

Fog
---

.. stability:begin scene.fog

.. stability:end scene.fog

``fog()`` blends lit scene geometry toward a linear RGB fog colour before tone
mapping and gamma output. Background pixels (``depth <= 0``) and reflection
probe captures stay unfogged.

.. code-block:: none

   scene(
     fog(mode: "linear", distance: "radial", color: [0.2, 0.4, 0.7], near: 2, far: 12),
     ...
   ).write(o0)

Declare at most one ``fog()`` directly inside ``scene()``; a second raises
``Only one fog() per scene is supported``, and placing ``fog()`` inside
``group()`` is an error. ``fog()`` takes keyword arguments only:

- ``mode``: ``"linear"`` (default), ``"exp"`` or ``"exp2"``.
- ``distance``: ``"radial"`` (default, ``length(viewPos)``), ``"plane"``
  (``max(-viewPos.z, 0)``) or ``"planeAbs"`` (``abs(viewPos.z)``).
- ``color``: linear RGB 3-vector (default ``[0, 0, 0]``); components must be
  non-negative finite numbers or animation descriptors.
- ``near``, ``far``: linear fog bounds (defaults ``0`` and ``100``); linear
  mode requires ``far > near``.
- ``density``: non-negative falloff factor for ``"exp"`` and ``"exp2"``
  (default ``0.01``).

.. _shader-scene-gi:

Global illumination
-------------------

.. stability:begin scene.gi

.. stability:end scene.gi

With ``gi()``, meshes that ``.emit()`` light the scene, and lit surfaces light
each other.

.. code-block:: none

   scene(
     gi(mode: "screen", intensity: 1, radius: 10),
     mesh("torus", radius: 0.5, tube: 0.04)
       .material(solid(color: [0.3, 0.6, 1]).emit(strength: 5)),
     ...
   ).write(o0)

Declare at most one ``gi()`` directly inside ``scene()``; a second raises
``Only one gi() per scene is supported``. ``gi()`` takes keyword arguments only:

- ``mode``: where bounced light comes from.

  - ``"screen"``, the default: from what the camera sees and what lies just outside
    the frame.
  - ``"world"``: from the meshes of the scene, wherever they are.
  - ``"full"``: as ``"world"``, but light from close by comes from the picture where
    that shows its source. It draws the shade close to small things.

- ``intensity``: scales all light that ``gi()`` adds, from 0 to 4 (default
  ``1``). At ``0`` the scene draws as it does without ``gi()``.
- ``radius``: how far bounced light travels in world units, from 0.01 to 100
  (default ``10``). It does not limit the light of glowing meshes. ``"world"``
  ignores it, and in ``"full"`` it can only shorten the part that comes from the
  picture.

A glowing mesh is an area light. A box, plane, grid, evenly scaled sphere or
icosphere, and a torus light with their own shape, and a plane or grid from its
visible side. A capsule, cylinder, cone or stretched sphere lights as a box of
about the same surface area. A textured mesh lights with the mean colour of its
texture.

Limits:

- The first 64 glowing meshes and copies in scene order are area lights (S017
  reports more). The glow of the others only adds to the bounced light, where it
  counts as at most ``1``. So does the glow of loaded meshes and volumes, where that
  light comes from the picture.
- Nothing blocks the light of an area light, and it gives no highlight. Light
  that a shadow cuts off does not bounce.
- Light bounces once. With ``"screen"`` it comes from surfaces that the camera sees
  or that lie just outside the frame, and can change as a surface leaves the view.
  The faces of a cubemap export gather it from all six directions, so that hardly any
  difference shows at their edges.
- A ``.reflector()`` and the reflection probe show area lights and no bounced
  light.

With ``"world"`` and ``"full"`` up to 512 probes stand in a grid that fits itself to
the scene over the whole loop. Limits of these two modes:

- They cost more than ``"screen"``. A frame of 1920 by 1080 pixels of a closed room of 12
  meshes takes 15.1 ms on an Apple M4 in WebGL2 with ``"full"``, and 9.0 ms without
  ``gi()``.
- A scene holds at most 4096 meshes and copies besides loaded ones. More are an error
  at ``gi()``.
- Loaded meshes and volumes receive the light of the probes, but send none to them and
  stop none (S018 reports them). In ``"full"`` the picture still brings light from what
  it shows of them close by.
- A thing between a surface and the source of its light does not always stop that
  light. The shade close to small things is too light with ``"world"``.
- The light of a narrow bright place, such as a strip of sun in a dark room, can look
  uneven on a smooth wall, because few rays of a probe meet it.
- Where a wall and the gap behind it are together thinner than a tenth of the distance
  between two probes, light passes to the far side of the gap. The probes of a scene of
  10 by 3 by 10 units stand 1 unit apart, those of 100 by 30 by 100 units 10.4.
- A place that no probe near it looks into gets no light, such as the inside of a box
  that is open to one side and small against that distance.
- The probes stay where they are while every mesh keeps to the places that it takes
  during the loop. A live value such as ``midi()`` or a write from host code can move a
  mesh far beyond them, and so can a motion that repeats 127 times in the loop, or 31
  times in a scene of more than 512 meshes. Then the probes can change their places from
  one frame to the next, and the light changes with them in steps.

Groups and transforms
---------------------

``group()`` nests nodes. Its positional arguments are child ``mesh()``,
``volume()``, ``replicate()``, ``iterate()``, ``scatter()``, ``echo()`` or ``group()`` chains, and its transform applies to the whole
subtree. Its only keywords are the four transform keywords below. Anything
else raises ``Unknown keyword '<name>' for group()``. An ``environment()``,
``fog()`` or ``gi()`` inside a group is an error.

``group(...children)`` additionally accepts camera and light children.
Parent composition treats camera ``pos``/``target`` and light ``pos`` as points
(full affine transform). Camera ``up`` and light ``dir`` use the inverse-transpose
normal matrix, are renormalized, and reject singular transforms.
Light intensity and scale remain unchanged.

.. code-block:: none

   group(id: "spinner", rot: [0, 45, 0],
     mesh("sphere", radius: 1.3, pos: [0, 0.7, 0]),
     mesh("box", size: [1.1, 1.1, 1.1], pos: [-3, -0.05, 0])
   )

``mesh()``, ``volume()`` and ``group()`` accept the same transform keywords:

.. list-table::
   :header-rows: 1
   :widths: 14 86

   * - Keyword
     - Meaning
   * - ``id``
     - Optional name, used to find the node from host code. Nodes without one
       get ``mesh_<type>`` or ``volume_<surface>``, and two ``mesh("sphere")``
       nodes share ``mesh_sphere`` — name anything you intend to look up. A
       list, an object or another call here raises ``id must be a string, a
       number or a boolean``.
   * - ``pos``
     - Translation, exactly 3 components.
   * - ``rot``
     - Rotation in degrees, exactly 3 components.
   * - ``scale``
     - Scale, exactly 3 components.

A vector with the wrong arity raises ``<name> must contain exactly 3 values``.
Transforms compose down the hierarchy; a child's ``pos`` is measured in its
parent's space, so a group offsets and orients everything inside it.

Meshes
------

``mesh()`` takes a quoted primitive name or a bare reference to a loaded mesh.

Keywords split into two groups. ``id``, ``pos``, ``rot`` and ``scale`` describe
placement; the rest are shape parameters, and each primitive accepts only the
ones listed below. A keyword outside both groups raises
``Unknown keyword '<name>' for mesh("<type>")`` rather than being dropped in
silence, and ``mesh()`` takes exactly one positional argument — none, or a
second one, raises ``mesh() takes one positional argument, the mesh type``.

Shape parameter values are checked before they reach the geometry builders:
``radius``, ``tube``, ``width`` and ``height`` must be greater than zero,
``segments`` and ``tubeSegments`` must be integers in ``3..512``, and ``size``
must be a vec3 of finite numbers.

.. list-table::
   :header-rows: 1
   :widths: 16 84

   * - Primitive
     - Shape parameters (with defaults)
   * - ``sphere``
     - ``radius: 1``, ``segments: 32``
   * - ``box``
     - ``size: [1, 1, 1]``
   * - ``plane``
     - ``width: 1``, ``height: 1``
   * - ``cylinder``
     - ``radius: 1``, ``height: 2``, ``segments: 32``
   * - ``torus``
     - ``radius: 1``, ``tube: 0.4``, ``segments: 32``, ``tubeSegments: 16``
   * - ``cone``
     - ``radius: 1``, ``height: 2``, ``segments: 32``
   * - ``capsule``
     - ``radius: 0.5``, ``height: 2``, ``segments: 32``, ``rings: 8``
   * - ``icosphere``
     - ``radius: 1``, ``subdivisions: 2``
   * - ``grid``
     - ``width: 1``, ``height: 1``, ``segX: 1``, ``segY: 1``

.. code-block:: none

   mesh("torus", radius: 1, tube: 0.32, pos: [3, -0.28, 0])

.. _shader-scene-geometry:

Additional primitives and loaded meshes
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

.. stability:begin scene.geometry2

.. stability:end scene.geometry2

The experimental ``scene.geometry2`` feature adds the cone, capsule, icosphere,
grid and loaded meshes. Each accepts the usual transforms, materials and
:ref:`instancing <shader-scene-instancing>`.

Capsule height must be at least twice the radius. Each hemisphere has
``2..256`` rings. An icosphere accepts ``0..6`` subdivisions and wraps its
texture across the longitude seam. Grid segment counts range from ``1..512``
per axis. Its UVs match a plane rotated +90 degrees about X. All counts
are integers.

To use an OBJ, glTF or GLB file, first compile a program to initialize the
renderer. Load the asset into ``mesh0`` through ``mesh7`` with the
:ref:`mesh loading API <shader-language-gltf>`, wait for a successful result,
then compile the scene. Use the slot without quotes or shape parameters.

.. code-block:: none

   scene(mesh(mesh0, pos: [0, 1, 0]).material(solid(color: [1, 0.5, 0]))).write(o0)

An empty slot fails compilation. A slot holds up to 65,535 de-indexed vertices
in complete triangles. A failed load preserves the last successful mesh.
Every view of a compiled scene, including tiled and cubemap exports, keeps
the same geometry. Recompile to pick up a replacement.

.. _shader-scene-volumes:

Volumes
-------

.. stability:begin scene.volume

.. note::

   Experimental. Complete and supported in Noisemaker 1.x, outside the 1.x stability guarantee. It seeds the Noisemaker 2.x feature set. See :ref:`shader-experimental`.

.. stability:end scene.volume

``volume()`` places a density volume in the scene graph. Its positional
argument is one of the pipeline's eight volume surfaces, so a 3D program that
fills an atlas with ``write3d()`` becomes a node beside the meshes rather than a
separate fullscreen marcher with its own camera and lights.

.. code-block:: none

   search synth3d

   noise3d().write3d(vol0, geo0)

   scene(
     camera(fov: 60, pos: [0, 2, 6]),
     light(type: "directional", dir: [-1, -1, -1]),
     volume(vol0, threshold: 0.5, pos: [0, 1, 0], scale: [2, 2, 2])
       .material(solid(color: [0.9, 0.4, 0.2]).pbr(roughness: 0.7)),
     mesh("plane", width: 10, height: 10)
   ).write(o0)

   render(o0)

``write3d()`` still takes its ``geo`` target, but ``volume()`` reads only the
``vol`` atlas: density is the atlas's red channel, and its RGB is the colour a
volume shows when it has no material.

``volume()`` takes an ordinary argument list; the shape of it is enforced by
the scene compiler rather than by the grammar. Exactly one argument is
positional, and it must be a volume reference ``( VolRef | Ident )`` naming
``vol0``–``vol7`` — written directly as in the example above, or reached
through a ``let`` binding:

.. code-block:: none

   let density = vol0

   scene(volume(density, threshold: 0.5)).write(o0)

Every other argument is a keyword. The two may be interleaved in any order —
``volume(threshold: 0.5, vol0)`` is the same node as the example above — and a
trailing comma is permitted.

A surface reference, a string, an out-of-range index, or no positional argument
at all raises ``volume() expects a volume reference (vol0..vol7)``. A second
positional raises
``volume() takes one positional argument, the volume reference``.

.. list-table::
   :header-rows: 1
   :widths: 14 12 74

   * - Keyword
     - Default
     - Meaning
   * - ``threshold``
     - ``0.5``
     - Level, in ``0..1``. In ``smooth`` mode the isosurface is where the
       volume's density crosses this value; in ``voxel`` mode a cell is solid
       when its density exceeds it. Both are the meaning the ``threshold``
       uniform carries in the ``render3d`` family.
   * - ``mode``
     - ``"smooth"``
     - Marching mode, one of ``"smooth"`` or ``"voxel"``. Anything else raises
       ``Unknown volume mode '<name>' (expected: smooth, voxel)``.
   * - ``id``
     - —
     - Optional name, used to find the node from host code.
   * - ``pos``
     - ``[0, 0, 0]``
     - Translation, exactly 3 components.
   * - ``rot``
     - ``[0, 0, 0]``
     - Rotation in degrees, exactly 3 components.
   * - ``scale``
     - ``[1, 1, 1]``
     - Scale, exactly 3 components.

Anything outside that set raises ``Unknown keyword '<name>' for volume()``
rather than being dropped in silence. The transform keywords behave exactly as
they do on ``mesh()``: they compose down a ``group()`` hierarchy and accept
``osc()``, ``midi()`` and ``audio()`` descriptors in place of numbers.
``threshold`` does not — it is read as a plain number, and all three
descriptors are rejected there alike.

Marching modes
^^^^^^^^^^^^^^

``mode`` picks the algorithm that turns the density atlas into a surface. Both
fill the same G-buffer and are lit, depth-occluded, reflected and
occlusion-tested identically; they differ only in where the surface is and
which way it faces.

``mode: "smooth"`` — the default, and what ``volume()`` has always done. The
atlas is sampled trilinearly, the ray steps until ``threshold - density``
changes sign, and bisection refines the crossing. The normal is the central
difference of the field, so the surface is continuous and curved.

``mode: "voxel"`` — a 3D-DDA walk of the atlas grid. The ray crosses one cell
wall at a time and stops at the first cell whose density exceeds ``threshold``.
The hit is on that cell's wall and the normal is the wall's own face, so the
surface is made of axis-aligned squares one cell across. With no material the
albedo is the hit cell's own colour, read without filtering.

.. code-block:: none

   volume(vol0, threshold: 0.5, mode: "voxel")
     .material(solid(color: [0.9, 0.4, 0.2]).pbr(roughness: 0.7))

Cell size follows the atlas, not the node: the ``vol0``–``vol7`` atlases are
64 cubed, so a voxel volume is 64 cells per axis whatever its ``scale``. Scaling
the node makes the cells bigger, not more numerous.

.. note::

   ``mode`` selects the marching algorithm and nothing else. The bounding volume
   is always the local ``[-1, 1]`` cube described under **Extent** below —
   ``volume()`` has no alternate bounds, and in particular no spherical bound
   like the one ``renderLit3d`` carries as a ``shape`` uniform. A volume's
   silhouette is always that of its box.

A volume takes a ``.material()`` on the same terms as a mesh — ``solid()``,
refined by ``.pbr()`` and ``.emit()`` — and inherits a group's material when it
declares none. ``surface()`` is the one exception: a raymarched isosurface has
no UVs to map a texture onto, so both ``volume(vol0).material(surface(o2))`` and
a volume inheriting such a material from its group raise ``volume() cannot take
a surface() material``.

.. note::

   The scene renders at its chain's place in the program, so a ``volume(vol0)``
   reads the frame's ``vol0`` when a chain before the scene writes it, and the
   previous frame's when only a later chain writes it. ``surface(oN)``
   materials and ``environment(oN)`` follow the same rule (see
   :ref:`the scene's place in the program <shader-scene-program-order>`).

Three behaviours worth knowing:

- **Extent.** A volume's body space is the local ``[-1, 1]`` cube — the same
  space the volumetric renderers march — so a ``volume()`` at ``scale: 1``
  spans **two** world units per axis, where ``mesh("box")`` at ``scale: 1``
  spans one. Halve the scale to match a unit box.
- **Resolution.** The ``vol0``–``vol7`` atlases are fixed at 64 cubed. A
  ``volume()`` node samples a 64-cube regardless of the ``volumeSize`` the
  producing effect was configured with; a producing chain that declares a
  different numeric ``volumeSize`` is rejected at compile time.
- **Reflections.** Volumes are lit by scene lights, occlude meshes through the
  shared depth buffer, and appear in planar reflections and in the reflection
  probe on the same terms a mesh does. The reflector's clip plane governs the
  marched hit, so the part of a volume behind a mirror is absent from its
  reflection rather than clipped at the bounding box. A volume in the probe
  costs one extra march per probe face: six on the frame that primes the cube,
  then one per frame as the probe amortizes.

Materials
---------

``.material()`` attaches a material to a node. It takes exactly one material
*source* — ``solid()`` or ``surface()`` — optionally refined by ``.pbr()`` and
``.emit()``.

.. code-block:: none

   .material(solid(color: [0.85, 0.2, 0.12]).pbr(metallic: 0.3, roughness: 0.35))
   .material(surface(o2, tint: [0.8, 0.95, 1], uvScale: [2.5, 1.5]).pbr(roughness: 0.65))
   .material(solid(color: [0.4, 0.9, 1.0]).emit(strength: 1.5))

.. list-table::
   :header-rows: 1
   :widths: 14 22 64

   * - Term
     - Keywords
     - Meaning
   * - ``solid``
     - ``color`` (``[1, 1, 1]``)
     - Flat base colour. Components must be non-negative.
   * - ``surface``
     - ``tint`` (``[1, 1, 1]``), ``uvScale`` (``[1, 1]``), ``uvOffset``
       (``[0, 0]``)
     - Uses a pipeline surface (``o0``–``o7``) as the albedo map, so a live 2D
       program becomes a texture. The positional argument is the surface;
       ``tint`` multiplies the sampled colour. Seen from outside, every
       primitive shows the program unmirrored, on both backends. It is
       upright on a ``sphere``, on the side of a ``cylinder`` and on the
       faces of a ``box`` that stand. A face that lies flat shows it as a
       viewer on the ``+Z`` side sees it when looking down or up at that
       face: on a ``plane`` the top of the 2D frame runs along the ``-Z``
       edge. A ``torus`` wraps the program around its tube: upright on the
       wall that faces away from the ring's axis, half-turned on the wall
       that faces the hole.
   * - ``pbr``
     - ``metallic`` (``0``), ``roughness`` (``1``)
     - Cook-Torrance parameters. Both must lie within ``0..1``; a value outside
       is an error, not a clamp.
   * - ``emit``
     - ``strength`` (``1``)
     - Emissive output, non-negative. Pairs naturally with a downstream
       ``bloom()``.

Colours are ``[r, g, b]`` triples of linear values in ``0..1``; a hex colour
literal is not accepted here. A node with no ``.material()`` — and none to
inherit — renders as matte white: ``solid(color: [1, 1, 1])`` with
``metallic: 0`` and ``roughness: 1``.

Supplying two sources, omitting the source entirely, or using an unknown term
raises a scene error. A node accepts only one ``material()``.

A term reports an argument it does not read. ``solid()``, ``pbr()`` and
``emit()`` take keywords only, so ``pbr(0.7)`` raises ``pbr() takes keyword
arguments only``. ``surface()`` and ``material()`` take one positional
argument, and ``material()`` takes no keyword.

Materials **inherit**: a material on a ``group()`` applies to every descendant
that does not declare its own.

Planar reflections
------------------

``.reflector()`` marks a plane as a mirror, rendering the scene a second time
from the reflected viewpoint.

.. code-block:: none

   mesh("plane", width: 22, height: 22, pos: [0, -0.6, 0])
     .reflector()
     .material(solid(color: [0.62, 0.64, 0.7]).pbr(metallic: 0.9, roughness: 0.2))

It takes no arguments, requires a ``plane`` mesh, and only one reflector is
supported per scene. Violating any of these raises a scene error. On a
``volume()`` or a ``group()`` the diagnostic names the node kind —
``reflector() is not supported on volume() nodes`` — rather than the plane
constraint, which was never the thing those nodes failed.

.. _shader-scene-animation:

Animation
---------

.. stability:begin scene.inputs

.. note::

   Experimental. Complete and supported in Noisemaker 1.x, outside the 1.x stability guarantee. It seeds the Noisemaker 2.x feature set. See :ref:`shader-experimental`.

.. stability:end scene.inputs

Transform components and light intensity accept the same three :ref:`automation
descriptors <shader-language>` an effect uniform does, in place of numbers:
``osc()`` for a built-in waveform, ``midi()`` for a MIDI channel, and
``audio()`` for a frequency band.

.. code-block:: none

   search synth

   scene(
     camera(fov: 60, pos: [0, 3, 8], target: [0, 0, 0]),
     light(type: "directional", dir: [-1, -1, -1], intensity: 2),

     group(id: "spinner", rot: [0, osc(type: saw), 0],
       mesh("box", pos: [-3, 0, 0])),
     mesh("sphere", pos: [0, osc(type: sine), 0]),
     light(type: "point", intensity: midi(channel: 1, mode: velocity)),
     mesh("box", pos: [3, 0, 0], scale: [1, audio(band: low, min: 0.5), 1])
   ).write(o0)

   render(o0)

What accepts a descriptor: the components of ``pos``, ``rot`` and ``scale`` on
``mesh()``, ``volume()`` and ``group()``, camera keywords, and every field of
the expanded scene binding table below. What remains strictly literal:
``reflectionProbe``, ``reflectionProbeSize``, ``light()``
``falloff``/``angle``/``penumbra``/``shadow``,
mesh shape parameters, and enum/string settings.

.. _shader-scene-signals:

Scene signals
~~~~~~~~~~~~~

.. stability:begin scene.signals

.. stability:end scene.signals

Write expressions in the units of the receiving field. For example,
``pos: [map(time, to: [-2, 2]), 0, 0]`` moves a mesh from left to right.
``time`` is the normalized loop phase. All views of a sample share that
phase. Constant expressions fold when the scene compiles.

``map(x, from: [0, 1], to: [0, 1], clamp: true)`` accepts reversed intervals.
Set ``clamp: false`` to extrapolate. A zero-width input interval, division or
remainder by zero, or a non-finite result raises an error at the expression.

``sin``, ``cos`` and ``tan`` take radians. Transform rotations use degrees.
``abs``, ``sqrt``, ``floor``, ``ceil``, ``round`` and ``fract`` take one scalar.
``min``, ``max`` and ``pow`` take two. For a closed path use whole cycles,
for example ``sin(2 * Math.PI * time)``.

``snoise(x, y: 0, z: 0, seed: 0)`` returns simplex noise in ``[-1, 1]``.
Its seed must be a constant unsigned 32-bit integer. A circular path such
as ``snoise(cos(2 * Math.PI * time), y: sin(2 * Math.PI * time))``
returns to the starting sample. A linear time input need not loop.

.. _shader-scene-stateful-signals:

Stateful scene signals
~~~~~~~~~~~~~~~~~~~~~~

.. stability:begin scene.statefulSignals

.. stability:end scene.statefulSignals

Give each signal a distinct literal ``_id``. A signal samples its input on
the fixed simulation grid. Drawing the same step again reuses the result.
An explicit clock seek preserves history. A jump beyond the clock's
catch-up limit starts a fresh sample at the requested step. A newly
compiled scene also starts with fresh state.

.. code-block:: text

   scene(
     mesh("box", pos: [smooth(sin(time * 6.28), tau: 0.2, _id: "slide"), 0, 0])
   ).write(o0)

* ``interp(from, to, t, curve: "linear")`` eases between endpoints using
  the curves of ``replicate()``. It clamps ``t`` to the unit interval.
* ``smooth(input, tau)`` filters a scalar with a time constant in seconds.
  Zero follows the input immediately. The image filter ``.smooth()`` is unchanged.
* ``inertia(input, stiffness, damping)`` follows a scalar with a spring.
* ``pulse(input, edge: "rising")`` emits one for a single step on a rising
  edge. Other edge modes are ``"falling"`` and ``"change"``.
* ``hold(input, trigger)`` samples the input when the trigger becomes positive.
* ``counter(trigger, step: 1)`` counts rising edges. An optional ``reset: true``
  restores the initial count.
* ``integrate(input)`` adds the input multiplied by the step duration in seconds.
* ``select(index, values)`` chooses from a nonempty array and clamps the integer
  index to its endpoints.

Pass ``initial`` to set the starting value of a filter, spring, hold,
counter or integral. A counter starts at its minimum and the others at zero.
Counters and integrals accept ``min``, ``max`` and ``wrap``. The counter
includes the upper bound when wrapping. The integral wraps at that bound.
Use live signals outside ``echo()``. Historical copies require expressions
that can be evaluated at any phase without shared state.

.. _shader-scene-colors:

Scene colors
~~~~~~~~~~~~

.. stability:begin scene.colors

.. stability:end scene.colors

``hsl(h: 0, s: 1, l: 0.5)`` returns linear RGB. Hue wraps in turns.
Saturation and lightness clamp to the unit interval.

``colorMix(a, b, amount: 0.5, space: "linear")`` takes linear RGB vectors
or sRGB hex colors such as ``#f80`` and ``#336699``. The amount clamps to
the unit interval. Choose ``"linear"``, ``"srgb"`` or ``"hsl"`` for the
interpolation. HSL follows the shortest hue arc, takes the positive
direction for a half-turn tie and borrows the chromatic endpoint's hue
when its partner is gray. For HSL mixing, the shared sRGB interval
starts at zero and ends at one. Extend it to include every channel of
both colors before normalizing them. After mixing, restore that interval
and decode to linear RGB. This preserves HDR values without clipping.

.. _shader-scene-bindings:

Expanded scene bindings
~~~~~~~~~~~~~~~~~~~~~~~

.. stability:begin scene.bindings2

.. stability:end scene.bindings2

Normalized ``osc()``, ``midi()`` and ``audio()`` descriptors map linearly from
``0..1`` onto each bindable field's real-unit interval once per frame; literals
continue to go directly through field validation (preserving HDR colours,
mirrored ``uvScale`` values, authored roughness ``0`` and omitted ``sky``/``ground``
ambient inheritance). Vector fields accept ``[a, b, ...]`` or ``vec2(a, b)`` /
``vec3(a, b, c)`` with per-component descriptors; implicit scalar broadcast onto
a vector field is rejected. Complete evaluated tuples (zero light direction,
crossed linear fog planes, singular bound parent transforms, non-finite values)
are validated deterministically before upload.

.. list-table::
   :header-rows: 1
   :widths: 34 22 44

   * - Field
     - Default
     - Real-unit binding range
   * - ``light.pos.{x,y,z}``
     - ``[0, 0, 0]``
     - ``[-100, 100]``
   * - ``light.dir.{x,y,z}``
     - ``[0, -1, 0]``
     - ``[-1, 1]`` (renormalized; zero direction rejected)
   * - ``light.color.{r,g,b}``
     - ``[1, 1, 1]``
     - ``[0, 1]``
   * - ``light.intensity``
     - ``1``
     - ``[0, 1]``
   * - ``solid.color.{r,g,b}``, ``surface.tint.{r,g,b}``
     - ``[1, 1, 1]``
     - ``[0, 1]``
   * - ``surface.uvScale.{x,y}``, ``surface.uvOffset.{x,y}``
     - ``[1, 1]``, ``[0, 0]``
     - ``[0.01, 16]``, ``[-16, 16]``
   * - ``pbr.metallic``, ``pbr.roughness``
     - ``0``, ``1``
     - ``[0, 1]``
   * - ``emit.strength``
     - ``1``
     - ``[0, 16]``
   * - ``environment.intensity``
     - ``1``
     - ``[0, 8]``
   * - ``volume.threshold``
     - ``0.5``
     - ``[0, 1]``
   * - ``scene.ambient``, ``exposure``, ``reflections``
     - ``0.1``, ``1``, ``1``
     - ``[0, 4]``, ``[0, 8]``, ``[0, 1]``
   * - ``scene.background/sky/ground.{r,g,b}``
     - ``[0, 0, 0]`` / inherits ambient
     - ``[0, 1]``
   * - ``scene.ssao``, ``scene.ssaoRadius``
     - ``1``, ``0.75``
     - ``[0, 1]``, ``[0.01, 10]``
   * - ``fog.color.{r,g,b}``
     - ``[0, 0, 0]``
     - ``[0, 1]``
   * - ``fog.near``, ``fog.far``, ``fog.density``
     - ``0``, ``100``, ``0.01``
     - ``[0, 10000]``, ``[0.001, 10000]``, ``[0, 10]``
   * - ``gi.intensity``, ``gi.radius``
     - ``1``, ``10``
     - ``[0, 4]``, ``[0.01, 100]``

Each call means what it means in an effect uniform — same arguments, same
enums, same defaults. Descriptors are hoisted out of the tree at compile time
and advanced in place each frame: ``osc()`` against the same normalized loop
time that drives effect automation, so scene motion and effect automation stay
locked to one clock, and ``midi()``/``audio()`` against the same live
``MidiState`` and ``AudioState`` the pipeline resolves effect uniforms from.

**Ranges.** A descriptor produces a value in ``0..1``, and its ``min`` and
``max`` (each in ``0..1``, defaulting to the whole range) narrow that. Where
the value lands depends on the channel:

- ``rot`` maps ``0..1`` onto ``0..360`` degrees, so
  ``rot: [0, osc(type: saw), 0]`` is one full turn per loop and
  ``osc(type: saw, min: 0.25, max: 0.5)`` sweeps 90–180 degrees.
- ``pos``, ``scale`` and a light's ``intensity`` receive the ``0..1`` value as
  it is. To place that motion elsewhere, nest: a child with
  ``pos: [0, osc(type: sine), 0]`` inside ``group(pos: [0, 1, 0])``
  bobs between ``y = 1`` and ``y = 2``. A descriptor on ``scale`` runs from
  zero to one, so a mesh scaled by ``audio()`` collapses on silence; other
  ranges need host code.
- A camera keyword selects within its binding range by the rule of an effect
  parameter, so ``fov: osc(type: saw)`` sweeps ``1`` to ``179``
  degrees (see :ref:`shader-language-camera`).

A ``min`` or ``max`` outside ``0..1`` — ``osc(min: 0, max: 360)`` written by
someone reading "degrees" — is a compile error in a scene, naming the line.
(An effect uniform silently clamps the same mistake.)

Use a bare name for the oscillator type, MIDI mode or zone, and audio band.
For example, ``osc(saw)`` and ``osc(type: saw)`` animate the same way.
The first positional argument selects the value oscillator when it names
an oscillator kind. Use ``osc(type: 2)`` for a numeric type. A scene also
accepts ``midi(1, velocity)``, ``midi(zone: lower, mode: pressure)`` and
``audio(high)``. Older qualified names still work. An unknown name produces
an error with the parameter and its valid choices.

Where no MIDI or audio input has been connected, a ``midi()`` or ``audio()``
component holds at its ``min`` rather than going undefined.

Only these three calls are accepted here; a descriptor-shaped object literal
is rejected in favour of the call that builds it.

Composition
-----------

Because a scene terminates in ``.write(oN)``, its output is an ordinary surface.
That makes the whole 2D library available as post-processing, and lets 2D
programs feed back into the scene through ``surface()`` and ``environment()``.

.. code-block:: none

   noise(scaleX: 5, scaleY: 5, octaves: 4, colorMode: 1).write(o2)

   scene(
     mesh("sphere").material(surface(o2).pbr(roughness: 0.65))
   ).write(o0)

   read(o0).bloom(threshold: 0.75, radius: 15, taps: 45).write(o1)

   render(o1)

.. _shader-scene-program-order:

The scene renders at its chain's place in the program, as any other chain's
first step does. The chains before it render first, so ``surface(oN)``,
``environment(oN)`` and ``volume(volN)`` read this frame of a surface that one
of them writes, as ``noise`` and ``gradient`` are read above. A surface that
only the scene's own chain or a later chain writes is read from the previous
frame, the rule 2D chains follow (:ref:`shader-language`), and the compiler
names it with an S015 info diagnostic. A part's ``use()`` stands where it is
used. A surface that a chain reads before the program writes it, such as
``read(o2).tint().write(o2)``, is simulation state: every render steps it
before the scene, so the scene reads this render's state of it, and S015
does not name it. So a single-frame render and an export read each surface
as playback does at the same time. The live loop does not wait for a scene
render still in flight: a frame that starts while one is drawing renders
whole and composites the last completed scene image, and so does the frame
that waits for that render once it lands.

Controlling a scene from host code
----------------------------------

After ``await renderer.compile(program)`` a scene program exposes its live
tree, and writes to it take effect on the next frame with no recompile:

.. code-block:: javascript

   renderer.isScene            // true for a scene() program
   renderer.sceneTree          // the live tree, or null for a 2D program
   renderer.sceneRenderer      // the deferred renderer, or null
   renderer.clock              // { elapsed, delta, frame }, seconds; null for 2D

   const tree = renderer.sceneTree
   const rig = tree.getById('spinner')   // any mesh, volume or group with an id
   rig.rotation = [0, 45, 0]             // assign a new array, or ...
   rig.position[1] += 0.1                // ... write a component in place
   rig.rotateY(1)                        // translate(x, y, z), rotateX/Y/Z(deg)
   rig.lookAt([0, 0, 0])                 // aims the node's local +Z at a point

   tree.camera.position = [6, 3, 6]      // position, target, fov, near, far
   tree.camera.target = [0, 1, 0]
   tree.lights[0].intensity = 4          // declaration order; color, direction,
                                         // position, falloff, angle, penumbra,
                                         // shadow
   tree.settings.ambient = 0.3           // every scene() setting, by name
   tree.materials.mat_0.baseColor = [1, 0.2, 0.2]   // materials, in declaration
                                         // order: baseColor, pbr.metallic,
                                         // pbr.roughness, emission

``tree.getById()`` searches the node hierarchy: meshes, volumes and groups.
The camera and the lights are not in it — reach them through ``tree.camera``
and ``tree.lights``. ``tree.getMeshNodes()`` and ``tree.getVolumeNodes()``
return every node of a kind.

Three rules:

- A component driven by ``osc()``, ``midi()`` or ``audio()`` is rewritten by its
  descriptor every frame; host writes to that component are overwritten on
  the next frame. Unbound components of the same vector are left alone. To
  own a channel from host code, do not bind it in the DSL.
- Shape parameters (``radius``, ``segments``, ``size`` and the rest) and the
  set of nodes, lights and materials are compiled into the render passes;
  changing those means recompiling the program.
- ``shadow`` on a directional light is a switch, ``true`` or ``false``. The
  next frame after a write waits while the renderer exchanges its shaders, so
  do not animate it. When more than two lights have it, the first two in
  declaration order cast shadows, and the others shine unblocked. Each light
  that casts shadows is one more view in the vertex budget of
  :ref:`instancing <shader-scene-instancing>`, and a frame over that budget
  reports its error through ``onError``.

A scene render is asynchronous. ``renderer.render(t)`` for a single frame must
be awaited before readback for a scene program and for paced WebGPU simulations
(other 2D renders submit before returning). Errors thrown while drawing a scene
reach the ``onError`` callback, not the returned promise.

.. _shader-scene-instancing:

Instancing
----------

.. stability:begin scene.instancing

.. stability:end scene.instancing

``MeshRenderer`` supports an explicit per-scene instance stream so repeated
copies of a mesh geometry render in one instanced geometry draw call per batch
key on both WebGL2 (``drawArraysInstanced``) and WebGPU (``draw`` with
``instanceCount``). An instance count of one matches the non-instanced mesh
path pixel-for-pixel.

Each instance record carries a composed world matrix, an inverse-transpose
normal matrix, base colour, emission, PBR metallic and roughness values, UV
scale and offset, and four scalar slots. Instance data lives in one
backend-owned growable ``rgba32f`` texture per compiled scene, reused across
frames and released by scene disposal.

Batches key on geometry, material shader, albedo texture, effective face cull
mode, and reflector or clip mode; instance-varying transforms, colours, and
material scalars live in the instance stream and do not split a batch. When an
instance's composed linear transform has a negative determinant, front and back
culling swap for that instance while ``none`` stays unchanged, and the
effective cull mode joins the batch key without changing either backend's
winding convention.

Limits:

- Maximum instances per scene: ``65535``.
- Maximum nested instancing scopes: ``4``.
- Maximum distinct instanced batch keys per scene: ``256``.
- Maximum instances per draw call: ``16384`` (larger valid batches split into
  consecutive draws over the shared instance texture).
- Exceeding a scene, nesting, or batch-key limit, or supplying a singular or
  non-finite transform, raises a ``SceneInstancingError`` before GPU allocation
  or upload, leaving prior scene resources intact.

.. _shader-scene-replicate:

Repeating a mesh or group
^^^^^^^^^^^^^^^^^^^^^^^^^

The experimental ``replicate()`` node uses the scene instance stream. Set
``copies`` to a compile-time integer from 1 to 65535. A mesh, group or
nested ``replicate()`` can supply the template. Its ``id`` still identifies
the authored node. Each copy has a path of indices, outermost first.
The scene limits above apply to the total after multiplying nested copy
counts and adding sibling meshes. A volume anywhere in a template is an
error.

.. code-block:: none

   scene(
     replicate(copies: 4, origin: [1, 0, 0], rotation: [0, 0, 90], mode: "step",
       mesh("box", size: [0.5, 0.25, 0.25]))
   ).write(o0)

The first copy uses the constant ``origin``, even when it is the only
copy. Each copy applies its child's local transform, then scale, local
``orientation``, the ``origin`` offset, orbital ``rotation``, final
``translation`` and the parent transform. Both rotations use degrees.
Vector components accept the scene automation descriptors. Defaults are
one copy, unit scale and zero on all other axes.

In the default ``"lerp"`` mode the curve maps the normalized index to
``u``, from zero to one. Translation and angles are multiplied by ``u``.
Each scale component interpolates from 1 to its target ``s`` as
``(1-u) + u*s``. The default curve is ``"linear"``. Other choices are
``"quadIn"``, ``"quadOut"``, ``"quadInOut"``, ``"cubicInOut"``,
``"expIn"``, ``"expOut"`` and ``"sineInOut"``.

In ``"step"`` mode copy index ``k`` multiplies the translation and angles
directly, without easing. Its scale is ``s ** k`` on each axis. Negative
step factors alternate reflections. Zero scale, interpolation through
zero, non-finite transforms and inverses outside the float32 range are
errors. The compiler checks static transforms. Live values are checked
before the renderer uploads any copy.

.. _shader-scene-iterate:

``iterate()`` and named binders
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

``iterate(i: N, ...children)`` declares an immutable lexical binder as its first
keyword argument and expands its mesh-only subtree into instanced copies:

.. code-block:: none

   iterate(outer: 6,
     group(
       rot: [0, 360 * outer.index / outer.count, 0],
       group(
         pos: [1.35 + outer.pos * 0.85, 0, 0],
         iterate(inner: 5,
           group(
             rot: [0, 360 * inner.index / inner.count, 0],
             mesh("box", size: [0.24, 0.24, 0.24], pos: [0.38, 0, 0])
               .material(solid(color: [0.2 + outer.pos * 0.75, 0.3 + inner.pos * 0.6, 0.85]))
           )
         )
       )
     )
   )

The binder keyword value is a compile-time integer count from ``1`` to
``65535``. Inside ``iterate()`` children only, three read-only fields are in
scope:

- ``i.index`` — zero-based integer index ``0 .. count - 1``.
- ``i.pos`` — normalized open ramp ``index / max(count - 1, 1)`` (``0`` at
  ``count = 1``, and both endpoints ``0`` and ``1`` for ``count >= 2``).
- ``i.count`` — the integer count.

Use ``i.pos`` for an open ramp that includes both endpoints, and
``i.index / i.count`` turns (or ``360 * i.index / i.count`` degrees) for a
closed circle with equal spacing across the wrap. In a nested ring of rings,
driving outer transforms from the outer binder alone guarantees that changing
the inner count leaves every outer transform unchanged.

Rules and diagnostics:

- Nested ``iterate()`` blocks may read outer binders and may not shadow a
  visible binder name.
- Binders are immutable and lexical: unknown binder names or properties,
  binders referenced outside their ``iterate()`` scope (including through outer
  ``let`` bindings), shadowed binders, and assignment attempts are compile
  diagnostics at their source positions.
- ``iterate()`` accepts only mesh-only subtrees (``mesh()``, ``group()``,
  ``replicate()``, and nested ``iterate()``). ``volume()``, ``camera()``,
  ``light()``, ``environment()``, ``fog()``, ``gi()``, and ``.reflector()`` are rejected
  anywhere inside ``iterate()``, including through nested groups or parts.
- ``iterate()`` and ``replicate()`` share the scene instancing pipeline and
  limits (65,535 instances per scene, 4 nested instancing scopes, 256 batch
  keys, and 268,435,456 submitted vertices across views).
- ``group()`` material inheritance and child ``.material()`` overrides apply
  per copy and flow into the instanced stream.
- The unparser preserves the authored binder name and expressions
  (``iterate(i: 12, ...)``).
- Every copy's composed world transform is validated before GPU upload; zero
  scale, non-finite values, or a world matrix that is singular in float32 raise
  a diagnostic naming the field and nested index path.

.. _shader-scene-tiled-export:

Tiled export
------------

.. stability:begin scene.tiledExport

.. note::

   Experimental. Complete and supported in Noisemaker 1.x, outside the 1.x stability guarantee. It seeds the Noisemaker 2.x feature set. See :ref:`shader-experimental`.

.. stability:end scene.tiledExport

``setTileRegion`` tiles a scene by restricting the camera to the tile's
sub-frustum, not by shifting a fragment coordinate; offsets are bottom-left,
matching the 2D path. Geometry, volume marching, deferred lighting and the
tonemap are tile-exact — a stitched render matches the untiled one to a single
least-significant bit. Two passes are not: SSAO can seam within its kernel's
projected reach (occluders outside the tile are not in its G-buffer; its dither
phase is tile-corrected, so the seam band is the whole residual), and local
screen-space reflections cannot be tiled at all
— rays leaving the tile find nothing. For tiled exports prefer a planar
``reflector()``, whose mirrored camera inherits the same sub-frustum and is
tile-exact, or set ``reflections: 0``. The reflection probe is never tiled: it
is a world-space cubemap and captures all six full faces regardless of the
region.

The region has the fields :doc:`tile-rendering` gives. A scene render is
awaited before the next region is set:

.. code-block:: javascript

   // Two tiles side by side make an image twice the width of one tile.
   for (const tileX of [0, tileWidth]) {
       renderer.setTileRegion({
           offset: [tileX, 0],
           fullResolution: [2 * tileWidth, tileHeight],
       })
       await renderer.render(time)
       // save this tile before the next one renders
   }
   renderer.clearTileRegion()

.. _shader-scene-cubemap-export:

Cubemap export
--------------

.. stability:begin scene.cubemapExport

.. note::

   Experimental. Complete and supported in Noisemaker 1.x, outside the 1.x stability guarantee. It seeds the Noisemaker 2.x feature set. See :ref:`shader-experimental`.

.. stability:end scene.cubemapExport

A ``scene()`` program exports a cubemap through the same ``renderCubemap()``
API as a cubemap-renderer program (see :doc:`cubemaps`): the scene
renders six times through cube-face cameras — fov 90, square, at the scene
camera's position, the full pass stack including the tonemap per face — and
the faces come back in GL order (+X, -X, +Y, -Y, +Z, -Z), each with its top
row first on both backends, as a cubemap-renderer program returns them. All
six faces are one instant: scene
animation state advances once per export, not per face. Faces are never tiled,
and a configured reflection probe is captured once for the first face and
frozen for the rest — it is a world-space cubemap and does not change between
export faces; the live amortization state is restored afterwards. Do not write to
the scene from host code while an export runs: the faces that are still to be drawn
would take the new values, and one that exceeds the vertex budget with them rejects
the export. A second
export started before the first settles is rejected. So is one whose first face
exceeds the vertex budget of :ref:`instancing <shader-scene-instancing>`: while
``gi()`` is active, a face counts six views for it where a frame counts one. With
``mode: "world"`` it counts one as well.

.. code-block:: javascript

   await renderer.compile(`
       search synth
       scene(
         camera(pos: [0, 1, 0], target: [0, 1, -4]),
         light(type: "directional", dir: [-1, -1, -1], intensity: 2),
         mesh("sphere", radius: 1, pos: [0, 1, -4]),
         mesh("plane", width: 20, height: 20)
       ).write(o0)
       render(o0)
   `)
   renderer.stop()
   const faces = await renderer.renderCubemap({ size: 512, outputSurface: 'o0' })
   // faces: 6 × { width, height, data: Uint8Array } (RGBA8), in +X, -X, +Y, -Y, +Z, -Z order
   renderer.start()

Hosting
-------

A scene program is hosted like any other program — see
:ref:`shader-integration` — with two things to know.

**Effects.** The 2D effects after the scene load lazily by name, so they must
be loaded before ``compile()``; the scene nodes themselves need nothing. With
the bundled core, ``extractEffectNamesFromDsl`` builds the list from the
program text:

.. code-block:: javascript

   const renderer = new CanvasRenderer({ canvas, width: 800, height: 600,
                                         basePath: SHADER_CDN, useBundles: true,
                                         bundlePath: `${SHADER_CDN}/effects`,
                                         onError: (err) => console.error(err) })
   await renderer.loadManifest()
   const ids = extractEffectNamesFromDsl(program, renderer.manifest).map(e => e.effectId)
   await renderer.loadEffects(ids)          // e.g. ['filter/bloom', 'filter/vignette']
   await renderer.compile(program)
   renderer.start()

A compile failure rejects with a plain object carrying ``diagnostics`` (each
with ``code``, ``message``, ``severity`` and ``location``), or with a
``SyntaxError`` whose message ends ``at line N col M`` for a scene error; the
canvas stays blank until a later compile succeeds.

Limits
------

- One ``scene()`` per program, one ``reflector()`` per scene, one
  ``environment()``.
- Resolving an outermost array or object literal may read at most 4096
  syntax nodes from ``let`` values, including stored call arguments. Every
  number, name, call and list counts, including repeated occurrences and
  both written and resolved array elements. Nested literals share the count;
  separate outer literals start their own count. Above the limit the literal
  stays as written and is never resolved again. Other calls still compile;
  a ``scene()`` that consumes it raises ``SyntaxError`` at the consuming
  argument: ``Array too large for scene(): the lets it names hold more than
  4096 nodes at line N col M``.
- Loaded models must fit in a mesh slot and be available at scene compilation.
- Only directional lights cast shadows, at most two in a scene.
- Descriptors on a node's ``pos`` and ``scale`` and a light's ``intensity``
  produce ``0..1``.
- ``volume()`` samples a fixed 64-cube atlas.
- A program re-emitted from its parsed form (as the demo does on a parameter
  change) keeps its meaning and its comments, but not its layout. It keeps
  every comment between statements and between chain links, and every comment
  inside ``scene()``, including inside ``osc()``, ``midi()`` and ``audio()``,
  and in a scene written in a ``part`` or a block. Inside a scene, ``scene()``
  and ``group()`` are written one argument per line, settings before children,
  and any other call, array or object with a comment inside it is written the
  same way. A comment stays with the argument written after it; one after a
  call's last argument stays at its end. ``osc()``, ``midi()`` and ``audio()``
  are written with their defaults. Outside a scene, a call is written on one
  line, so a comment inside its parentheses is not kept. Re-emitting the result
  changes nothing.
- The two backends agree to within float noise; what remains is listed under
  :ref:`shader-deferred-rendering`.

Sources
-------

``shaders/src/rendering/scene-compiler.js`` — DSL to scene IR;
``shaders/src/rendering/mesh-instancing.js`` — instanced batch validation,
negative-determinant cull resolution, and RGBA32F stream packing;
``shaders/src/scene/`` — tree, nodes (including ``volume-node.js``), camera,
lights, transform math, clock and animation bindings;
``shaders/src/geometry/primitives.js`` — primitive builders;
``shaders/src/lang/validator.js`` — ``SCENE_FUNCTIONS`` passthrough;
``shaders/src/renderer/canvas.js`` — the host API above.
