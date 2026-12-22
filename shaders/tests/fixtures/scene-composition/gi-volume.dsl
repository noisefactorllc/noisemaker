search synth, synth3d
migration 12

noise3d(seed: 1).write3d(vol0, geo0)

scene(
  ambient: 0.08,
  exposure: 1,
  reflections: 0,
  ssao: 0,
  background: [0.02, 0.03, 0.05],
  camera(fov: 55, near: 0.1, far: 100, pos: [0, 0.4, 4.2], target: [0, 0, 0]),
  light(type: "directional", dir: [0.4, -0.8, -0.5], color: [1, 0.95, 0.9], intensity: 1.1),
  gi(radius: 6),
  volume(vol0, id: "cloud", threshold: 0.45, mode: "smooth", pos: [-0.7, 0, 0], scale: [1.1, 1.1, 1.1])
    .material(solid(color: [0.9, 0.35, 0.15]).pbr(metallic: 0, roughness: 0.65)),
  mesh("box", id: "block", size: [0.9, 1.6, 0.9], pos: [1.5, -0.2, -0.9], rot: [0, 20, 0])
    .material(solid(color: [0.8, 0.8, 0.8])),
  mesh("sphere", id: "lamp", radius: 0.35, pos: [0.7, 0.3, 0.5])
    .material(solid(color: [0.3, 0.6, 1]).emit(strength: 3))
).write(o0)

render(o0)
