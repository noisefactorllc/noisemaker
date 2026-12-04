# renderLandscape3d

Raymarch a voxel volume (from `heightmap3d`, or any other volume/geometry generator) as a lit landscape, seen through the program camera in an orthographic or a perspective view. Voxel mode shades flat faces; isosurface mode interpolates geometry density and diffuse color, refines threshold crossings, and shades smooth normals. The background shows through where the ray never hits geometry.

The landscape's volume is the world cube from -1 to 1 on each axis: atlas x is X, the row within a slice is Y and the slice index is Z, with +Y up. `rotation` turns it about its centre and `translation` then moves it; both act in either view. The camera itself is the program's camera, which every renderer in the program shares.

| Parameter | Type | Default | Range | Description |
|-----------|------|---------|-------|-------------|
| volumeSize | int | 64 | - | Voxel grid resolution; inherited from the upstream 3D generator |
| threshold | float | 0.5 | 0-1 | Density cutoff below which a voxel is treated as empty |
| densitySource | int | geometry | geometry | Reserved; occupancy always comes from the volume's geometry buffer |
| zoom | float | 0.567012 | 0.01-100 | Scales the projected image about its centre; the default fits the isometric view |
| panX | float | 0 | -1-1 | Horizontal pan, applied before the zoom |
| panY | float | 0 | -1-1 | Vertical pan, applied before the zoom |
| lightDirection | vec3 | -0.634361, 0.549373, 0.543852 | -1-1 | Direction toward the light source, in world space |
| ambient | float | 0.35 | 0-1 | Ambient light applied to every voxel regardless of orientation |
| diffuseIntensity | float | 0.85 | 0-2 | Lambertian shading strength from the face normal and light direction |
| specularIntensity | float | 0.12 | 0-1 | Specular highlight strength |
| bgColor | color | 0.025, 0.045, 0.075 | - | Color shown where the ray misses all geometry |
| bgAlpha | float | 1 | 0-1 | Background opacity |
| viewMode | int | ortho | ortho/perspective | The camera's orthographic view, with its height, or its perspective view, with its field of view |
| rotation | vec3 | 45, 324.73561, 330 | 0-360 | Rotates the content about its centre, in degrees, about X, then Y, then Z; the default is the isometric view |
| translation | vec3 | 0, 0, 0 | -100-100 | Moves the rotated content, in world units |
| filtering | int | voxel | isosurface/voxel | Smooth interpolated surface or flat voxel faces; changing modes compiles a shader variant that prunes the inactive path |

The geometry output holds the normal in world space and the view depth over 8 world units. Rays start 0.0025 world units in front of the camera and have no far plane. `threshold` and `volumeSize` normally come from the upstream generator (e.g. `heightmap3d`) and rarely need overriding by hand.
