search synth, synth3d
migration 12

noise3d().write3d(vol0, geo0)
gradient().write(o2)

scene(
  ambient: osc(type: sine, min: 0.02, max: 0.15, speed: 1),
  exposure: osc(type: sine, min: 0.1, max: 0.25, speed: 1),
  reflections: osc(type: sine, min: 0.0, max: 0.5, speed: 1),
  ssao: osc(type: sine, min: 0.0, max: 0.6, speed: 1),
  ssaoRadius: osc(type: sine, min: 0.05, max: 0.15, speed: 1),
  background: [osc(type: sine, min: 0.05, max: 0.25, speed: 1), 0.08, 0.16],
  sky: [0.2, osc(type: sine, min: 0.2, max: 0.7, speed: 1), 0.9],
  ground: [0.15, 0.12, osc(type: sine, min: 0.1, max: 0.4, speed: 1)],
  camera(fov: 55, near: 0.1, far: 100, pos: [0, 0.4, 4.2], target: [0, 0, 0]),
  environment(o2, intensity: osc(type: sine, min: 0.05, max: 0.2, speed: 1)),
  light(type: "directional", dir: [0.4, -0.8, -0.5], color: [1, 0.95, 0.9], intensity: 1.1),
  volume(vol0, id: "bound-vol", threshold: osc(type: sine, min: 0.35, max: 0.65, speed: 1), mode: "smooth", pos: [-0.9, 0, 0], scale: [1.5, 1.5, 1.5])
    .material(solid(color: [0.9, 0.35, 0.15]).pbr(metallic: 0, roughness: 0.65)),
  mesh("sphere", id: "ref-sphere", radius: 0.75, pos: [1.2, 0, 0])
    .material(solid(color: [0.25, 0.55, 0.9]).pbr(metallic: 0.2, roughness: 0.4))
).write(o0)

render(o0)
