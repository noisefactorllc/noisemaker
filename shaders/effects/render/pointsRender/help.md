# pointsRender

Accumulate agent trails and blend with input for particle systems

## Description

Renders each agent as a single point with trail accumulation over time.

## Parameters

| Parameter | Type | Default | Range | Description |
|-----------|------|---------|-------|-------------|
| density | float | 50 | 0-100 | Density |
| intensity | float | 75 | 0-100 | Trail intensity |
| inputIntensity | float | 10.15 | 0-100 | Input intensity |
| viewMode | int | flat | flat/ortho/perspective | View |
| rotation | vec3 | 17.1887, 0, 0 | 0-360 per component | Turns the content about its centre, in degrees, X then Y then Z |
| translation | vec3 | 0, 0, 0 | -100-100 per component | Moves the turned content, in world units |
| zoom | float | 0.8 | 0.01-100 | Scales the projected image about its centre |
| matteOpacity | float | 1 | 0-1 | Background opacity |
| stateSize | int | 256 | - | Particle state texture size, inherited from upstream pointsEmit (no UI control) |

The orthographic and perspective modes show the content through the program's camera, which `camera(…)` declares (or the scene's `camera()` node), and which `pointsBillboardRender` and the other 3D renderers share. For positive `pointsEmit` depth, the emitter spans two world units across, centered on the origin. With zero depth, legacy 3D paths use 40 agent units per world unit. `rotation` and `translation` place the content in the world; the camera's `fov` sets the perspective view and its `height` the orthographic one. Perspective clips points at or behind a view depth of 0.0025 world units, with no far plane; orthographic is aspect-correct and has no near or far plane. A 2D system (agent positions in 0..1) in orthographic mode projects at 140 times its view position. Each agent remains one pixel. Flat mode ignores `rotation`, `translation`, `zoom` and the camera, and in a tiled export it takes the tile as an image offset.
