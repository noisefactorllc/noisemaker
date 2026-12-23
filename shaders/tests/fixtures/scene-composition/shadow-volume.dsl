search synth, synth3d
migration 12

noise3d(seed: 1).write3d(vol0, geo0)

scene(
  ambient: 0.1,
  exposure: 1,
  reflections: 0,
  ssao: 0,
  background: [0.02, 0.03, 0.05],
  camera(fov: 45, near: 0.1, far: 100, pos: [4, 3.6, 6.5], target: [0, 0.8, 0]),
  light(type: "directional", dir: [-0.6, -1, -0.35], intensity: 2.5, shadow: true),
  mesh("plane", id: "floor", width: 30, height: 30)
    .material(solid(color: [0.8, 0.8, 0.8])),
  volume(vol0, id: "cloud", threshold: 0.45, mode: "smooth", pos: [-1.2, 1.4, 0], scale: [1.1, 1.1, 1.1])
    .material(solid(color: [0.9, 0.35, 0.15])),
  volume(vol0, id: "bricks", threshold: 0.45, mode: "voxel", pos: [1.6, 1.4, -0.4], scale: [1.1, 1.1, 1.1])
    .material(solid(color: [0.4, 0.7, 0.5]))
).write(o0)

render(o0)
