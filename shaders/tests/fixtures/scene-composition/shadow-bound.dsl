search synth
migration 12

scene(
  ambient: 0.1,
  ssao: 0,
  reflections: 0,
  background: [0.1, 0.1, 0.15],
  camera(fov: 45, near: 0.1, far: 200, pos: [3.5, 3, 6], target: [0, 0.7, 0]),
  light(
    type: "directional",
    dir: [osc(type: sine, min: 0.2, max: 0.8), -1, -0.35],
    intensity: osc(type: sine, min: 0, max: 0.6, speed: 2),
    shadow: true
  ),
  mesh("plane", id: "floor", width: 60, height: 60)
    .material(solid(color: [0.8, 0.8, 0.8])),
  mesh("box", id: "crate", size: [1, 1.4, 1], pos: [0.7, 0.7, -0.5])
    .material(solid(color: [0.4, 0.6, 0.9])),
  mesh("sphere", id: "kite", radius: 0.4, pos: [map(time, to: [-2, 14]), 1.5, 1])
    .material(solid(color: [0.9, 0.5, 0.3]))
).write(o0)

render(o0)
