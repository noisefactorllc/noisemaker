# Mesh Render

**Note:** Mesh rendering is a proof of concept. The mesh loader currently only supports OBJ format.

Renders the triangle mesh that the host uploaded to the `mesh0` mesh surface textures, using the triangles draw mode, viewed orthographically through the program camera.

## Usage

```
meshLoader().meshRender(scale: 1.5, offset: vec3(0, -0.5, 0)).write(o0)
```

## Parameters

### Mesh Transform
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| scale | float | 1.0 | Mesh scale factor |
| offset | vec3 | 0, 0, 0 | Pre-rotation mesh offset in model space |

### View
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| rotation | vec3 | 0, 0, 0 | Right-handed object rotation about X, then Y, then Z (degrees) |
| translation | vec3 | 0, 0, 0 | Post-rotation world translation |
| zoom | float | 1.0 | Orthographic image scale about its centre |

### Lighting
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| lightDirection | vec3 | 0.5, 0.7, 0.5 | Light direction in world space |
| diffuseColor | color | [1.0, 1.0, 1.0] | Diffuse color |
| diffuseIntensity | float | 0.7 | Diffuse intensity (0.0-2.0) |
| specularColor | color | [1.0, 1.0, 1.0] | Specular color |
| specularIntensity | float | 0.3 | Specular intensity (0.0-2.0) |
| shininess | int | 32 | Specular exponent (1.0-256.0) |
| ambientColor | color | [0.1, 0.1, 0.1] | Ambient color |
| rimIntensity | float | 0.15 | Rim light intensity (0.0-1.0) |
| rimPower | float | 3.0 | Rim light falloff exponent (0.5-8.0) |

### Appearance
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| meshColor | color | [0.8, 0.8, 0.8] | Mesh surface color |
| bgColor | color | [0.1, 0.1, 0.15] | Background color |
| bgAlpha | float | 1.0 | Background opacity (0.0-1.0) |
| wireframe | int | solid | Render mode: solid or wireframe |

## Draw Mode

Uses `drawMode: "triangles"` - vertices are read from mesh textures via `texelFetch`
in the vertex shader, similar to how `drawMode: "points"` works for particle systems.
Projection reads the program camera (`viewMatrix`, `projectionMatrix`, `viewOrthoHeight`,
`viewNear`, `viewFar`, `viewTanHalfFov`, `aspect`) and fragment lighting tracks the
program camera's view direction.

## Pipeline Integration

meshRender draws the mesh in `mesh0`, which the host uploads with `loadOBJFromURL()` or `loadOBJFromString()`, or which the demo UI uploads from its mesh picker. It first fills the frame with the background color, so the image from earlier stages does not show.

`meshLoader()` before it is optional. It marks the pipeline for the demo UI mesh picker, and meshRender does not read its output:

```
// Load and render with transform
meshLoader().meshRender(scale: 0.5, rotation: vec3(0, 30, 0)).write(o0)
```

Can also be chained with filters:

```
meshLoader().meshRender().bloom(radius: 0.02).write(o0)
```
