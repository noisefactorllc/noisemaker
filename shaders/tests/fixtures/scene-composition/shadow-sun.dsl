search synth
migration 12

scene(
  ambient: 0.1,
  ssao: 0,
  reflections: 0,
  background: [0.2, 0.3, 0.4],
  camera(fov: 45, near: 0.1, far: 100, pos: [3.5, 3, 6], target: [0, 0.7, 0]),
  light(type: "directional", dir: [-0.6, -1, -0.35], intensity: 3, shadow: true),
  mesh("plane", id: "floor", width: 60, height: 60)
    .material(solid(color: [0.8, 0.8, 0.8])),
  mesh("sphere", id: "ball", radius: 0.7, segments: 48, pos: [-1.2, 0.7, 0.4])
    .material(solid(color: [0.9, 0.4, 0.3])),
  mesh("box", id: "crate", size: [1, 1.4, 1], pos: [0.7, 0.7, -0.5], rot: [0, 25, 0])
    .material(solid(color: [0.4, 0.6, 0.9])),
  mesh("box", id: "post", size: [0.06, 1.6, 0.06], pos: [1.6, 0.8, 1])
    .material(solid(color: [0.7, 0.7, 0.7])),
  mesh("torus", id: "ring", radius: 0.5, tube: 0.12, pos: [0, 1.9, 0.9], rot: [60, 0, 20])
    .material(solid(color: [0.8, 0.8, 0.3]))
).write(o0)

render(o0)
