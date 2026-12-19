search synth
migration 11

scene(
  ambient: 0.05,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.03, 0.05, 0.09],
  camera(fov: 60, near: 0.1, far: 100, pos: [0, 1.5, 5], target: [0, 0, 0]),
  light(
    type: "directional",
    dir: [osc(type: sine, min: 0.6, max: 0.9, speed: 1), -0.8, 0.4],
    color: [osc(type: sine, min: 0.4, max: 1.0, speed: 1), 0.75, 0.6],
    intensity: osc(type: sine, min: 0.4, max: 0.9, speed: 1)
  ),
  light(
    type: "point",
    pos: [osc(type: sine, min: 0.48, max: 0.52, speed: 1), 2.2, 2.5],
    color: [0.3, osc(type: sine, min: 0.3, max: 0.9, speed: 1), 1.0],
    intensity: 0.8,
    falloff: 1
  ),
  light(
    type: "spot",
    pos: [-2.0, 2.5, 2.5],
    dir: [0.5, osc(type: sine, min: 0.1, max: 0.3, speed: 1), -0.6],
    color: [0.9, 0.5, osc(type: sine, min: 0.2, max: 0.8, speed: 1)],
    intensity: 0.7,
    falloff: 1,
    angle: 45,
    penumbra: 0.2
  ),
  mesh("sphere", id: "hero", radius: 1.2, pos: [0, 0, 0])
    .material(solid(color: [0.85, 0.85, 0.85]).pbr(metallic: 0.1, roughness: 0.45)),
  mesh("plane", id: "floor", width: 8, height: 8, pos: [0, -1.3, 0])
    .material(solid(color: [0.5, 0.5, 0.55]).pbr(metallic: 0, roughness: 0.85))
).write(o0)

render(o0)
