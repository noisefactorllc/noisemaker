# pointsBillboardRender

Render agent particles as billboard sprites with built-in shapes or texture sampling

## Description

Each particle is rendered as a quad with a procedural SDF shape or external texture. Shapes include circle, ring, square, diamond, triangle, star, and a soft gaussian glow. Particles can be sized, rotated, and varied per-particle using deterministic noise.

## Parameters

| Parameter | Type | Default | Range | Description |
|-----------|------|---------|-------|-------------|
| shapeMode | int | circle | texture/circle/ring/square/diamond/triangle/star/soft | Particle shape |
| spriteTex | surface | none | - | Sprite texture (only used when shape is "texture") |
| blendMode | int | additive | additive/alpha | Blend mode |
| depositOpacity | float | 20 | 1-100 | Deposit opacity — scales particle contribution to reduce additive blowout |
| pointSize | float | 8 | 1-64 | Point size |
| sizeVariation | float | 0 | 0-100 | Size variation |
| rotationVar | float | 0 | 0-100 | Rotation variation |
| seed | int | 42 | 0-1000 | Seed |
| density | float | 50 | 0-100 | Density |
| intensity | float | 75 | 0-100 | Trail intensity |
| inputIntensity | float | 10.15 | 0-100 | Input mix |
| viewMode | int | flat | flat/ortho/perspective | View |
| rotation | vec3 | 17.1887, 0, 0 | 0-360 per component | Turns the content about its centre, in degrees, X then Y then Z |
| translation | vec3 | 0, 0, 0 | -100-100 per component | Moves the turned content, in world units |
| zoom | float | 0.8 | 0.01-100 | Scales the projected image about its centre |
| sizeDistance | float | 0 | 0-12.5 | Distance from the camera, in world units, at which particle size reaches zero; 0 disables the fade |
| brightnessDistance | float | 0 | 0-12.5 | Distance from the camera, in world units, at which brightness and alpha reach zero; 0 disables the fade |
| aperture | float | 0 | 0-20 | Defocus strength in pixels; 0 keeps particles sharp |
| focalDistance | float | 2 | 0-12.5 | Depth along the camera's view, in world units, where particles stay sharp |
| stateSize | int | 256 | - | Particle state texture size, inherited from upstream pointsEmit (no UI control) |

The orthographic and perspective modes show the content through the program's camera, which `camera(…)` declares (or the scene's `camera()` node), and which `pointsRender` and the other 3D renderers share. For positive `pointsEmit` depth, the emitter spans two world units across, centered on the origin. With zero depth, legacy 3D paths use 40 agent units per world unit. `rotation` and `translation` place the content in the world; the camera's `fov` sets the perspective view and its `height` the orthographic one. Use `heightGrid()` after `pointsEmit()` to create an XZ landscape with Y elevation. The distance fades use the distance from the camera; focus uses the depth along its view; both run in the orthographic mode too. Perspective clips particles at or behind a view depth of 0.0025 world units, with no far plane, and sizes each one by its depth, at its own size 2 world units from a 60 degree camera. Set trail intensity to 0 for clean camera movement. Flat mode ignores `rotation`, `translation`, `zoom`, the camera and the distance controls, and in a tiled export it takes the tile as an image offset.
