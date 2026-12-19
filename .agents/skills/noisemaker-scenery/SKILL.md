---
name: noisemaker-scenery
description: Build, art-direct, tune or review a looping place in Noisemaker. Use for cinematic landscapes, living environments, layered parallax, sky, particle wakes and lens finishing in a Portable effect, Foundry session, Noisedeck composition or embedded canvas. For an ordinary filter or a scene graph API question, use the engine contract directly.
---

# Building a place with Noisemaker

Deliver a working view of a world. The strongest test is to pause almost anywhere, then start moving. The still should have a clear silhouette and a sense of scale. Motion should reveal something about the space that the still could only suggest.

## Choose the path

Read the target's pinned engine, the relevant parts of [Portable effect authoring, DSL program, passes and rendered output](https://noisemaker.graphics/llms-full.txt), and the host contract ([Foundry](https://foundry.noisedeck.app/llms-full.txt) or [Noisedeck](https://noisedeck.app/llms-full.txt)). Inspect the actual files and discover the available commands. In shade-mcp, search shader-craft for the specific problem, such as terrain production, water optics, procedural buildings or composition and debugging. Check library signatures and both shader languages before borrowing a helper. Preserve its credits.

Choose a [Portable](https://github.com/noisefactorllc/portable) starter when the place itself is an instrument people should be able to drop into a composition. The following technique works in Noisemaker 1.5 with ordinary render passes. If the brief calls for a native scene graph, inspect that host's scene support separately.

- For a live session, inspect the current effect, DSL, controls and revision first. In Foundry, `setProgram({ dsl, effect })` takes a complete definition plus `shaders[program] = { glsl, wgsl }` and help. Use the host's revision checks. Inspect the compile result and a rendered frame. Preserve edits on the other end. Transfer the effect with the program when moving to Noisedeck and verify the destination.
- For a local project, keep the effect self-contained. Supply `definition.json`, matching `glsl/<program>.glsl` and `wgsl/<program>.wgsl` files, and any referenced resources. Include help where required by the host. Keep labels, license and attribution with the source. Test the actual ZIP through the importing app.

Before writing a pass, check what the engine can already do. Use a built-in when its coordinate system, inputs, time model and precision fit. Use private passes for relationships that need shared geometry, depth or a predictable state after a seek. Keep the host finish in a named DSL subchain so an artist can bypass it without disturbing the world.

## Direct the loop

1. Choose the extraordinary thing happening here and one quiet area against it. Decide what blocks the light, what catches it and what transmits it. Give the world a scale witness such as a line of distant windows, a flock or one tiny floating lamp. Check the silhouette at thumbnail size and in grayscale.
2. Sketch views at both travel extremes, the crossing and the return. Give each a different reveal, such as a sun slipping between shelves of rock. Frame with nearby forms that pass the camera. Leave breathing room around the subject. Budget a safe focal area if text will cover the image. Recompose for portrait and wide views using the same camera.
3. Define a camera ray and a common distance convention. Translate the eye through a wide area, vary height and dolly out of phase. A near object should uncover a slower middle distance, another ridge and finally sky. For layered art, intersect rays with planes at different depths or scroll world coordinates by inverse distance. Anchor texture to the surface. Check contact points at the edges of the tallest crop. Keep tree roots, a tower base or the reflection waterline attached to the same world surface as the camera moves. A single pan of the final image makes a flat postcard.
4. Build families of related objects with stable IDs, shared proportions and variation in silhouette, size, tilt, grouping, missing parts and animation phase. Use sparse landmarks and clusters separated by voids. Let mechanisms articulate around pivots, terrain heave or a current bend everything growing in it. Coordinate wind, light or tide across layers. Keep a few masses still enough to judge motion.
5. Stage the far distance deliberately. Layer ridge profiles, small structures, mist banks and atmospheric extinction. Reduce contrast and fine detail with distance. Give the sky its own event and time scale. Occlude a disc behind cloud bands and stone, link selected stars into faint constellations with travelling pulses, or reflect moving aurora on water. Use the same light direction for the visible source, cast shadow, rim light, dust and reflection. Put detail where light changes direction.
6. Add near motion last. Use a focused plane and a few off-axis defocused elements to make depth legible. Keep foreground silhouettes and bokeh from repeatedly wiping out the focal point.

## Make the program playable

Expose a few independent artistic controls per system through typed globals with meaningful ranges, neutral defaults and matching shader uniforms. An oscillator's min and max are fractions of the target range. Offset is in cycles. Prefer literal whole-number speeds for a fixed loop. Keep timing controls as named top-level `let` oscillators so Noisedeck can expose them in the UI. Use succinct names for what a performer sees. The following complete program targets the [Shiny Black Forest](https://github.com/noisefactorllc/noisemaker-scenery/tree/main/effects/shiny-black-forest) starter. Use its full default program for the original choreography.

```text
search user

let cameraDrift = osc(type: oscKind.sine, min: 0.045, max: 0.955)
let cameraDolly = osc(type: oscKind.sine, min: 0.08, max: 0.92, offset: 0.75)
let petalSpread = osc(type: oscKind.sine, min: 0.18, max: 0.94, speed: 2, offset: 0.38)

shinyBlackForest(travel: cameraDrift, approach: cameraDolly, bloom: petalSpread, trailIntensity: 88)
  .write(o0)
render(o0)
```

Give `defaultProgram` the whole program, including `search`, output and render. Keep user surfaces in the DSL. Use private intermediate textures in the definition. Reserve engine uniform names. Match WGSL alignment, explicit uniform layout and input binding order to the definition.

Start with a fixed camera. Decide what moves, what stays anchored and how the action travels. A breeze bends stalks from root to tip. Light reaches the folds behind a ridge in succession. A whole scene moving around an ellipse gives none of those cues. Use an orbit only when it explains the subject.

For a stateless loop evaluate a periodic function at `time - delay`. Measure delay in cycles along the branch, across neighbouring tiles, through the volume or by iteration depth. Choose an actual response such as opening, compression, growth or erosion. Let the moving geometry drive contact, shadows, normals and reflections. Give a wake or secondary response its own lag. Compare related effects side by side. Change the underlying action when camera motion, speed or palette accounts for the differences.

Use integer harmonics of normalized time. For evolving noise, keep the spatial sample anchored and put `cos(a), sin(a)` in the extra noise coordinates, with `a = 2π * (time - delay)`. Translating every UV by that vector makes the field slide in a circle. A periodically changing lattice can stretch along one axis and contract along the other. Verify the pattern, decoration and cell identities agree at the seam. See [spatial delay](https://bleuje.com/tutorial2/), [noise propagation](https://bleuje.com/tutorial3/) and [modular flow](https://archive.bridgesmathart.org/2026/bridges2026-533.pdf).

For one-way drift, travel a whole spatial period and wrap the integer IDs used in the hash as well as the coordinate. Match pose, velocity, lighting, focus, random identities and wakes through the seam. Compare frames just either side of it. A reset to the first frame alone can hide a jump. Trace phase through nested expressions. If `a = spatial + phase`, then `sin(2.6*a)` has a fractional time multiplier. Keep the spatial frequency and write `sin(2.6*(a-phase) + 3.0*phase)` to close the temporal cycle.

## Spend work where it shows

- Start with a cheap silhouette pass. Inspect coverage, depth, normals, masks, direct light and particle coverage separately. Favor analytic intersections, shared lookup fields and bounds before marching expensive detail. Precompute repeated work once per object, ray column or light-space texel. Measure the cost of each addition.
- When an expensive term depends on fewer coordinates than the final image, cache those coordinates directly. For an aurora, store the fold heights, emission and depth along the curtain in a narrow floating-point texture indexed by screen column and ray step. Integrate that field at each pixel height. Keep stars and ridge silhouettes in a separate sharp pass. For layers of opaque mountains, march from near to far and stop at full coverage. Carry the remaining transmittance through antialiased edges.
- Keep the important edges at output resolution. A useful graph is shared fields or geometry → visible surfaces → atmosphere and particles → reduced glow and diffraction → edge reconstruction and display transform. Fuse cheap stages when useful. Store unclipped radiance in floating-point RGB and nearest scene distance in alpha if the pass needs depth. Keep that distance discrete through reconstruction and return the intended final opacity.
- Read the actual size of every input using `textureSize` or `textureDimensions`. Map pixel centers into each target separately. Clamp integer fetches, including all neighbours and the far edge of odd-sized buffers. Check Y orientation on both backends. Use the same integer hash and bounded arithmetic. Guard rays near parallel, zero length normals, negative bases of fractional powers and divisions near zero. A bright rectangle or axis-aligned seam warrants inspecting the raw intermediate, coordinates and invalid values before adjusting bloom.
- WGSL parameters are immutable. Copy one to a local before modifying it. Check vector and scalar types, reserved names and rounding explicitly. Compare integer seeds on both backends.
- At silhouettes, filter along the edge and respect depth jumps. A compressed brightness difference keeps one luminous pixel from blurring across a dark face. Reconstruct small low-resolution highlights with normalized weights so they do not pulse at texel boundaries.

## Particles, focus and wakes

For engine point data, check `pointsBillboardRender` first. Its soft shape, size variation, projection and blend modes cover many spark treatments. Check the installed parameter names. The billboard renderer uses `intensity` for trail persistence in this version. A Portable starter may expose its own `trailIntensity`. Use an integrated pass when a wake must wind behind geometry or a sprite needs the same depth, light and focus as the scene.

Use independent persistent identities. Hash separate channels for position, lifetime, phase, size, curl, emission and depth. Scatter within and between cells, vary spacing by layer and use a flow field or density mask. If rows remain visible during a pan, spend the budget on fewer independent particles. Check that the spatial lookup includes the full displaced sprite and wake, or evaluate an overlapping neighbourhood.

Project in world space with the current camera. For luminous sparks use a square billboard in pixel units with a radial core and soft alpha falloff. Apply aspect correction once. Keep motion streaks separate from the head. Composite back to front with consistent premultiplied coverage, or accumulate emitted light separately. Reject fragments behind the nearest surface. Fade through shallow intersections. Modulate lit flakes by shadow visibility. Defocus grows with aperture and distance from the focal plane. Widen the footprint and scale its peak by the ratio of focused to blurred area. Keep the smallest heads antialiased. Keep identity and material independent of blur, screen size and brightness. Draw the background before a translucent bell or veil. A binary depth cutoff used to add background later can shear fine tentacles.

For a trail resembling accumulation under a moving camera, sample the same particle at earlier loop phases, project all samples with **the current camera**, join consecutive positions and taper intensity with age. Cache positions when many pixels reuse them. Break the path across a respawn or spatial wrap. Depth-test along the path. A zero trail control must leave the heads intact. Feedback of old screen pixels smears the camera motion too. Test with the camera moving, paused, reversed and after seeking.

## Choose a motion model

Start with the physical relationship that should survive a camera change. For a luminous jellyfish, compress the bell first, let the tentacles follow with progressively more delay down their lengths and use a shared current to move suspended plankton. For an ink landscape, pin the gate to its steps, the steps to the waterline and the reflected gate to that same horizon. Keep paper grain distinct from pigment motion. In a fjord, integrate the luminous curtain along the viewing ray, then sample the mountains and sky through the disturbed lake reflection. Keep the ice cracks in world coordinates.

For accumulation over continuous playback, try the engine’s `navierStokes` synth first. Feed a spatially varying surface into the force or dye input. Its solver retains state and exposes the dye. Check whether the shot needs access to the projected velocity itself, deterministic seeking or an exact loop.

For a gas giant, drive the cloud pigment with alternating zonal winds and smaller vortices. Compare analytic curl noise with a fluid solve when the motion of the bands matters. For a scrubbable version of 2D Navier–Stokes, initialize a periodic grid from the requested phase. Run a bounded sequence of semi-Lagrangian velocity advection, viscosity, divergence, pressure relaxation and gradient subtraction, rebuilding from the phase on every frame. Wrap every stencil and bilinear neighbour. Backtrace cloud coordinates in the projected wind and add fine pigment at display resolution. Leave the light, atmosphere rim, rings and cast shadows in their own coordinate systems.

Check that pressure projection reduces mean absolute divergence with a matched discrete divergence and gradient. A few Jacobi iterations are approximate. This technique produces a seekable slice of evolution. For continuously accumulating feedback use the host's simulation support and test its reset, warmup and seam behavior separately.

## Light, material and display

Separate direct light and blurred spill. Derive local isolation from source luminance divided by source plus a small floor and weighted surrounding light. Boost compact glints more than broad lit surfaces. Diffuse only bright regions with a soft knee. Keep glossy faces dark enough to reflect something. Vary roughness, grazing reflections, absorption and internal transmission with facet orientation. For dusty air, shadow the scattering and preserve bands crossing the brightest source.

Use a gentle shadow toe and a highlight shoulder. Blend per-channel film compression with a gain shared across RGB to preserve bright hues. Ease only the hottest highlights toward neutral. Apply display encoding once, then subtle stable dithering if needed. An HDR look on a standard canvas comes from separation, selective bloom and controlled rolloff. Check near-black detail and individual saturated channels as well as fully white pixels. For ink or a high-key paper sky, choose the tonal endpoints deliberately.

Study the actual passes in [Dystopia](https://github.com/noisefactorllc/noisemaker-scenery/tree/main/effects/dystopia) for the salt plain, moving stone, sunlight depth, atmospheric veil, heat distortion and focused ash. In [Shiny Black Forest](https://github.com/noisefactorllc/noisemaker-scenery/tree/main/effects/shiny-black-forest) study the fractured bed, gloss, distant graphs, paired orbit samples, trails, diffraction and final curve. Borrow a relationship, then invent a new silhouette, rhythm and material vocabulary.

## Finish in the host

Keep the standalone scene satisfying before adding filters. The Noisemaker site uses a separate host program. To try its lens treatment with the example above, change the search line to `search user, filter, render` and insert this subchain between the starter and `.write(o0)`. Keep the host's existing subchain ID when editing.

```text
  .subchain(name: "lens effects", id: "hy3g") {
    .chromaticAberration(aberration: 2.7)
    .bloom(threshold: 0.43, softKnee: 0.17, radius: 22, intensity: 0.32, taps: 15)
    .lens(displacement: -0.48, aspectLens: false)
    .vignette(brightness: 0.014, alpha: 0.23)
  }
```

Match filter availability to the installed manifest. Back off internal glow and reserve headroom for additive bloom. Check edge fringing, lens crop and shadow lift on the actual canvas. Compare with the chain bypassed. The website can afford a different frame budget from a full-resolution Portable.

Check the bright areas **between** filters. In `chromaticAberration`, the original image gain is `passthru / 50`. Leave it at unity unless the gain change is intentional. A later grade can pull a flat white patch below the clipping threshold while the lost cloud texture stays gone. Compare local detail in a sunlit region with the raw frame as well as counting clipped channels. Use `grade` for exposure, vibrance and highlight-protected vignetting. For the ink treatment, try a light `fxaa` pass before `texture` in paper mode and grade the print. Resolve detail before adding the fixed paper grain. For underwater light, compare the bell rim and fine tentacles before and after `lens`. Preserve the dark water between light sources.

For a canvas integration load the manifest, register the Portable definition with sources through `CanvasRenderer.registerPortableEffect`, resolve built-ins from the final DSL, load their bundles and compile. Preserve the CSS aspect ratio when capping the backing pixel area and longest edge. Measure physical pixels, not CSS width alone. Keep the canvas sharp and the overlay inside its bounds on small screens. Pause when hidden or offscreen. Use representative landscape and portrait stills for reduced motion or failure. Version the definition, shaders, posters and loader together to prevent mixed revisions.

## Prove the result

Render the actual package in both backends. Inspect motion at full speed and matched stills at several phases, including the seam and worst occlusion. Seek to the same phase from two different times and compare. A difference can expose frame-dependent state. Foundry’s `renderAt` pauses and advances simulation by zero. Its capture is capped at 1024 pixels on the long edge. Resume prior playback as appropriate and measure native cadence separately. Compare portrait, wide and odd dimensions. Sweep control limits, disable particles, then disable only trails. Review the raw scene and final composite for repetition, flashes, clipping, seams, focal jumps and trails attached to the screen. Check console errors, changing pixels and backend differences. Compare before and after under like load.

For a 720p60 brief test at 1280 × 720 after warmup. Separate GPU-completed frame cost from displayed cadence and slow frames. Record device, backend, resolution, filters and sample duration. A fast batch alone does not establish 60 fps. If over budget, profile the expensive stage first, shrink broad light buffers, cache shared work or bound the search. Keep the silhouette, independent particles and temporal continuity. Retest in the actual host when available.

Show the user matched renders and a usable project. Identify untested targets. For an authorized publication, verify the downloaded archive against the tested files. For an authorized website rollout, verify the served definition, shaders, fallbacks and animated pixels on each destination. Separate approval for a public project from a site deployment.
