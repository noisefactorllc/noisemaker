.. _shader-deferred-rendering:

Deferred Renderer
=================

.. stability:begin scene.deferred

.. note::

   Experimental. Complete and supported in Noisemaker 1.x, outside the 1.x stability guarantee. It seeds the Noisemaker 2.x feature set. See :ref:`shader-experimental`.

.. stability:end scene.deferred

The renderer that draws :ref:`scene() <shader-scene>` programs. It fills a
G-buffer from the mesh hierarchy, lights it once in screen space with a
Cook-Torrance BRDF, adds ambient occlusion and reflections, tonemaps, and
presents into a texture the 2D pipeline then treats as an ordinary source.

This program draws a lit sphere above a mirror plane:

.. code-block:: none

   search synth

   scene(
     ambient: 0.15,
     camera(fov: 50, pos: [0, 2.5, 7], target: [0, 0.6, 0]),
     light(type: "directional", dir: [-0.6, -1, -0.4], intensity: 2),

     mesh("sphere", radius: 1, pos: [0, 1, 0])
       .material(solid(color: [0.9, 0.2, 0.12]).pbr(metallic: 0.2, roughness: 0.35)),
     mesh("plane", width: 14, height: 14)
       .reflector()
       .material(solid(color: [0.6, 0.62, 0.7]).pbr(metallic: 0.9, roughness: 0.2))
   ).write(o0)

   render(o0)

For the cross-backend test, each pass of this renderer has two versions:
one in GLSL and one in WGSL. The test compares the output of the two versions.

.. note::

   **The two backends are not bit-identical, but the gap is float noise.**
   A cross-backend comparison of ``scene_lit_color`` on a fixed scene measures
   a maximum channel delta of 4 across 0.0004% of channels. That is 16 channels
   out of 4.19 million. The G-buffer itself (albedo/metallic, normal/roughness,
   position/emission) is bit-identical between the backends. What remains is
   a single SSAO sample crossing the hard ``gbufDist < sampleDist - 0.02``
   occlusion test on 13 pixels: the two shader compilers reassociate the
   reprojection arithmetic differently, and that hard threshold quantises the
   result by one twelfth of the kernel. ``test_visual_playwright.js`` gates the
   delta against a tight ceiling so it cannot silently widen. It drives a real
   browser against a real GPU, so it is not part of the headless
   ``npm run test:shaders`` suites; run it with ``npm run test:shaders:visual``
   on a machine with a display and a GPU.

Frame order
-----------

A scene runs in program order. A ``surface(oN)`` material or
``environment(oN)`` reads this frame's content when an earlier chain wrote
that surface. Otherwise it reads the previous frame's content.

Passes run in this order.

.. list-table::
   :header-rows: 1
   :widths: 6 26 30 38

   * - #
     - Pass
     - Writes
     - Runs when
   * - 1
     - Shadow maps, one for each directional light with ``shadow: true``: the
       depth of meshes, then of volumes, seen from the light
     - ``scene_shadow_map_*``
     - a shadowed light with ``intensity > 0`` and something to shade
   * - 2
     - Reflection probe (per cube face: G-buffer fill from meshes then volumes,
       then lighting)
     - ``scene_reflection_probe``
     - ``reflectionProbe`` set and ``reflections > 0``
   * - 3
     - G-buffer fill, one draw per mesh and one raymarch per volume, batched
       onto one target
     - ``scene_gbuf_*`` (MRT ×4)
     - always
   * - 4
     - Mirrored G-buffer fill, meshes and volumes, reflector excluded, clipped
       to the plane
     - ``scene_planar_gbuf_*``
     - a ``reflector()`` exists and ``reflections > 0``
   * - 5
     - SSAO
     - ``scene_ssao``
     - ``ssao > 0``
   * - 6
     - Guide of ``gi()``: G-buffer fill from meshes then volumes, lighting, a
       gather and two filter passes. ``mode: "full"`` adds, before the filters, the
       rays of the probes, their lighting, a pass that joins them to patches, a
       gather and a pass that brings it to the size of the guide. ``"world"`` has
       these in the place of the guide's own lighting and gather, with a copy of its
       depth, and only the second filter
     - ``scene_gi_*``, ``scene_world_*``
     - ``gi()`` with ``intensity > 0``
   * - 7
     - Mirrored deferred lighting
     - ``scene_planar_lit``
     - planar active
   * - 8
     - Deferred lighting
     - ``scene_lit_color``
     - always
   * - 9
     - Screen-space reflections and planar composite
     - ``scene_reflect_color``
     - ``reflections > 0``
   * - 10
     - Forward mesh blending against opaque depth in scene order
     - ``scene_reflect_color`` or ``scene_lit_color``
     - A mesh uses :ref:`blend() <shader-scene-transparency>`
   * - 11
     - Reinhard tonemap, exposure and gamma
     - ``scene_color``
     - always

The final pass reads ``scene_reflect_color`` when reflections are enabled and
``scene_lit_color`` otherwise. ``scene_color`` is the texture a trailing
``.write(oN)`` blits into a pipeline surface.

There is deliberately no ``await`` between the backend's ``beginFrame()`` and
``endFrame()``; probe sizing and shader recompilation happen before the frame
opens, so the pipeline's own frame cannot clobber the shared WebGPU command
encoder.

G-buffer
--------

Four render targets, filled by the mesh fragment shader in a single MRT pass.

.. list-table::
   :header-rows: 1
   :widths: 8 34 12 46

   * - Slot
     - Texture
     - Format
     - Contents
   * - RT0
     - ``scene_gbuf_albedo_metallic``
     - ``rgba16f``
     - ``rgb`` linear albedo, ``a`` metallic
   * - RT1
     - ``scene_gbuf_normal_roughness``
     - ``rgba16f``
     - ``rgb`` world normal encoded ``n * 0.5 + 0.5``, ``a`` roughness
   * - RT2
     - ``scene_gbuf_position_emission``
     - ``rgba16f``
     - ``rgb`` world position, ``a`` emission strength, written below 0 for an
       area light of ``gi()``
   * - RT3
     - ``scene_gbuf_depth``
     - ``r32f``, or ``rg32f`` in a scene with a light that casts shadows
     - ``r`` window-space depth, ``g`` how much of each such light arrives

Albedo is ``solid()``'s colour, multiplied by the ``surface()`` texture sampled
at ``fract(uv * uvScale + uvOffset)`` when one is bound.

The four targets cost 28 bytes per sample, or 32 with shadows. Every device
that offers 28 bytes offers 32. A device whose colour-attachment
budget is smaller (the WebGL2 backend probes it; WebGPU reports its limit)
cannot host the renderer, and ``initialize()`` throws an error naming the
pass, the bytes needed and the device limit rather than leaving an
unsupported framebuffer behind.

RT3 holds *window-space* depth, not linear or view-space depth, and every
downstream pass uses ``depth <= 0`` as the "nothing here" sentinel. Depth
*testing* uses a separate attachment that is never sampled; RT3 is the readable
copy.

Three further target sets exist: ``scene_planar_gbuf_*`` mirrors the layout
above for the reflected view and is allocated at full resolution whether or not
a scene has a reflector; ``PROBE_GBUF_*`` mirrors it again at probe resolution
and is allocated lazily; and the work textures ``scene_lit_color``,
``scene_ssao``, ``scene_planar_lit`` and ``scene_reflect_color`` carry
intermediate results. A fifth, ``scene_albedo_fallback``, exists only so every
declared binding has something bound: it stands in for the SSAO input when
SSAO is off, where the lighting pass reads it at a weight of zero.

A scene with ``gi()`` also holds a G-buffer and two ``rgba32f`` light targets for
its guide, a view a quarter wider and higher than the frame with at most 450
pixels along the frame's short side. A tile of an export reads the guide of the
whole frame. A face of a cubemap export draws a guide in each of the six directions
and gathers from all of them, but with ``mode: "world"`` only its own. The targets are
created with the first frame that needs them.

With ``mode: "world"`` or ``"full"`` the scene also holds a table of its meshes and a
tree of boxes over them, and four targets in the form of a G-buffer for what the rays of
up to 512 probes meet, 1,024 for each. They stay from the frame before while nothing
that the rays read has changed. A camera changes nothing in them.

A shadow map is an ``rg32f`` target of 2048 by 2048 texels with a depth buffer. It
holds the depth, and beside it the plane of the triangle that the light meets. It is
drawn from the light through a parallel camera whose square fits the meshes and
volumes of the frame. So every view of a frame reads the same map: the main view, a
tile, the mirrored view, the faces of the probe and of a cubemap export, and the
guide of ``gi()``. The maps are created with the first frame that needs them.

In a scene with such a light the programs that fill a G-buffer read the maps while
they draw a surface, and the depth target of each G-buffer is ``rg32f``. Its second
channel holds how much of each such light arrives at the surface that a pixel shows:
two shares of 12 bits, as one whole number. The lighting pass multiplies each light
by its share.

Lighting
--------

One fullscreen Cook-Torrance pass over the G-buffer.

.. list-table::
   :header-rows: 1
   :widths: 12 30 58

   * - Term
     - Function
     - Form
   * - D
     - ``distributionGGX``
     - GGX / Trowbridge-Reitz, ``a = roughness²``
   * - G
     - ``geometrySmith``
     - Smith, Schlick-GGX per direction, ``k = (roughness + 1)² / 8``
   * - F
     - ``fresnelSchlick``
     - ``F0 + (1 − F0)(1 − cosθ)⁵`` at ``dot(H, V)``

``F0 = mix(0.04, albedo, metallic)``. Specular is ``D·G·F`` over
``4·(N·V)(N·L)``, and the diffuse lobe is Lambertian scaled by
``(1 − F)(1 − metallic)``. The renderer adds emission (``albedo × strength``)
at the end, without lighting.

Each directional light with ``shadow: true`` is multiplied by the share of it
that arrives, read from the light's shadow map. Nothing blocks any other light
on its way to a surface: there the only occlusion between objects is the
ambient-only SSAO term below.

Light types
^^^^^^^^^^^

**Directional** lights contribute ``intensity`` with no distance term.

**Point** lights attenuate as ``intensity / (1 + falloff · d²)``. Note the
consequence: ``falloff: 0`` removes attenuation entirely, giving a light of
constant intensity at any distance. The DSL default is ``1``.

**Spot** lights take the point attenuation and multiply by
``smoothstep(cos(outer), cos(inner), cosAngle)``, where ``inner`` is ``angle``
and ``outer`` is ``angle · (1 + penumbra)``. ``penumbra`` is therefore a
*fractional widening* of the cone, not an absolute blend width.

Ambient
^^^^^^^

``ambient`` is not itself a shader term. It is the scalar that fills ``sky`` and
``ground`` when those are unset; the shader only ever sees those two colours.

With no environment, ambient is a hemisphere lookup:
``mix(ground, sky, normal.y * 0.5 + 0.5)``.

With an ``environment()``, the environment's diffuse lookup **replaces** the
hemisphere entirely and ``sky`` and ``ground`` are ignored.

Ambient occlusion
-----------------

A 12-sample hemisphere kernel, defined once as a JavaScript array and
stringified into both shader languages so occlusion matches across backends. The
kernel is rotated per pixel by interleaved gradient noise and oriented to the
surface normal.

This is a world-space technique rather than a depth-buffer one: each sample is
placed at ``P + TBN · kernel[i] · ssaoRadius``, reprojected through the
view-projection matrix, and compared against the G-buffer position at that
pixel. Samples that land behind the camera, outside the frame, or on background
are skipped.

``ssao`` both gates the pass and acts as a **mix factor**, not a multiplier:
``ao = mix(1, sampledAO, ssao)``. The result attenuates **only the ambient
terms**. It does not change direct lighting or emission. The planar and probe
lighting passes disable it.

``ssao`` and ``ssaoRadius`` must be finite and non-negative (``ssaoRadius``
greater than zero) but have no upper bound, so an ``ssao`` above ``1``
extrapolates past full occlusion.

Reflections
-----------

One pass with two mutually exclusive branches, both additive on top of the lit
colour.

**Planar.** Taken when the fragment lies on the reflector plane and its normal
agrees with the plane. The mirrored lit buffer is sampled through the reflection
view-projection with a small cross-shaped blur whose radius grows with
``roughness²``, then scaled by Fresnel.

**Screen-space.** A ray march along the reflection vector, but only for
``roughness < 0.3``. Rougher surfaces skip it. Up to 24 steps with the
step size growing by 1.35× each iteration, a sign-flip crossing test, then six
bisection refinement steps. A hit must additionally pass a depth-agreement test,
a distance-scaled world-space thickness test, and a backface rejection. Misses
leave the pixel unchanged. Hits fade out with roughness and toward the frame
edge.

``reflections`` gates the probe, the reflector search and this whole pass, and
scales both branches.

There is **no environment fallback inside this pass**. The handoff is
structural: reflections are added on top of a lit colour that already contains
environment and probe specular, so rough surfaces and SSR misses simply keep
what lighting gave them.

Planar reflections
------------------

``reflector()`` marks one plane as a mirror. The plane's point and normal are
extracted from the node's world matrix. The normal comes from the transformed
basis rows, so it stays correct under non-uniform parent scale. If the camera is on the negative
side, the normal is flipped so it always faces the viewer.

The camera is then mirrored across the plane: position and target reflected as
points, the up vector its view is built from reflected as a direction, with
field of view and clip distances copied unchanged. The mirrored G-buffer pass
excludes the reflector itself,
clips everything behind the plane, and disables face culling so that
single-sided geometry survives the mirrored view (the mirrored look-at keeps
triangle winding intact; culling would have removed the far side of open
shapes, not the near side).

Reflection probe
----------------

``reflectionProbe`` captures a cubemap from a fixed world position, giving
curved surfaces something to reflect that screen-space rays cannot reach.

Each face runs the full deferred path (mesh G-buffer, then lighting) at
``reflectionProbeSize`` resolution, into one face of an ``rgba16f`` cube. The
probe's own lighting pass binds a 1×1 fallback cube and disables probe sampling,
so there is no recursion.

Capture is **amortized**: all six faces render on the first activated frame, then
one face per frame round-robin thereafter. A full refresh therefore takes six
frames, and the probe keeps updating for the lifetime of the scene.

The probe lookup uses GGX importance sampling around the reflection vector.
Each sample selects a mip level from its solid angle and the cubemap's texel
angle. The renderer generates and box-filters a mip chain for the probe.
The renderer captures background pixels with zero alpha. Their alpha blends
the probe against its fallback. Environment specular is the fallback when an
``environment()`` exists. Otherwise, the fallback is ``background``.

The probe is direction-only: there is no parallax correction, so it is accurate
at its capture point and approximate elsewhere. It contributes through ambient
specular only and is never read by the reflection pass.

Environment
-----------

``environment(oN)`` binds a pipeline surface as an equirectangular environment
map, sampled by direction with ``atan2``/``acos``. The top row of the 2D
program is straight up and the bottom row straight down, on both backends.
So a ``gradient()`` whose first colour renders at the top of the frame puts that
colour in the sky.

The renderer samples the environment surface at runtime. The diffuse lookup uses
weighted directional samples, not a cosine-convolved irradiance map. The
specular lookup uses GGX importance sampling. Each sample selects a mip level
from its solid angle and the equirectangular texture's texel angle. The renderer
copies the environment surface to a scene-owned texture and generates a
box-filtered mip chain for that copy.

``intensity`` scales both the diffuse ambient, which replaces the hemisphere, and
the specular ambient.

The environment is **never drawn**. It only lights surfaces; pixels with no
geometry take the flat ``background`` colour, so an environment map is visible
in reflections and shading but not as a backdrop.

Tonemap
-------

The final pass multiplies by ``exposure``, applies simple Reinhard
``c / (c + 1)``, then a fixed ``1/2.2`` gamma. Alpha is forced to ``1``, so the
scene surface is always opaque.

``exposure`` is a pre-tonemap linear multiplier; it must be finite and
non-negative and has no upper bound.

Tiling
------

Scene tiling is sub-frustum projection: the camera's projection is sliced to
the tile's rectangle and everything downstream follows the matrices. The one
tile-aware shader input is SSAO's ``u_tileOffset``, which keeps its dither
phase continuous across tile edges. ``ssaoRadius`` is world-space and needs no
render-scale treatment. SSAO can still seam within its kernel's projected
reach, because occluders outside the tile are not in its G-buffer; local SSR
is not tileable (a planar reflector is); the probe captures all six full faces
per tile.

Backend parity
--------------

Each shader is two independently hand-written sources selected by backend
identity, not one source cross-compiled. Only the SSAO kernel, the light count
and the volume marcher's step constants are genuinely shared, templated into
both. Everything else must be kept in step by hand, which is what the
cross-backend parity gate exists to bound.

The WGSL side carries documented compensations for the API differences: clip
space is fixed up in the vertex stage because WebGPU's Y is down and Z spans
``[0, w]``; several UV reads are flipped for surface row order; sampling uses
explicit-level variants because implicit derivatives are invalid after
non-uniform control flow; uniform structs carry explicit padding; and binding
indices are unique across stages because WebGPU merges them into one layout.

Scene programs set ``perBindingUniforms``, which gives each uniform struct its
own buffer. The default shared-buffer path cannot express a struct that differs
between stages or one containing an array of structs. The lights array needs
it. WebGL2 ignores the flag.

Behaviours shared by construction
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

Two backend differences that earlier drafts of this page listed as open have
been closed and are gated by ``test_scene_renderer.js``:

- **Face culling is per pass on both backends.** The mesh G-buffer fill culls
  back faces and the volume fill culls front faces, on WebGL2 and WebGPU
  alike; WebGPU maps the pass's cull mode onto a clockwise front face, because
  its vertex stage negates clip-space Y.
- **The no-geometry path clears the G-buffer per target.** A scene with no
  renderable mesh or volume clears each of the four targets directly rather
  than drawing a fullscreen program into an MRT attachment set, so nothing
  depends on a fragment stage matching four draw buffers.

No divergence in rendered output is currently recorded beyond the SSAO float
noise described at the top of this page.

Sources
-------

- ``shaders/src/rendering/scene-renderer.js``: pass driver, targets, probe and
  planar setup.
- ``shaders/src/rendering/gbuffer.js``: mesh, lighting, SSAO and SSR shader
  sources for both languages.
- ``shaders/src/rendering/mesh-renderer.js``: draw submission.
- ``shaders/src/rendering/volume-renderer.js`` and
  ``shaders/src/rendering/volume-shaders.js``: the volume raymarch that fills
  the same G-buffer.
- ``shaders/src/rendering/post-shaders.js``: present and tonemap.
