search synth
migration 12

scene(
  ambient: 0.05,
  ssao: 0,
  reflections: 0,
  background: [0.02, 0.02, 0.03],
  camera(fov: 45, near: 0.1, far: 100, pos: [3, 4, 6], target: [0, 0.5, 0]),
  light(type: "directional", dir: [-1, -1.2, -0.3], color: [1, 0.2, 0.1], intensity: 2, shadow: true),
  light(type: "directional", dir: [0, -1, -1], color: [0.1, 0.2, 1], intensity: 0.5),
  group(rot: [0, 80, 0],
    light(type: "directional", dir: [-1, -1, 0.2], color: [0.1, 1, 0.3], intensity: 2, shadow: true)
  ),
  mesh("plane", id: "floor", width: 14, height: 14)
    .material(solid(color: [0.8, 0.8, 0.8])),
  replicate(copies: 8, origin: [2, 0.5, 0], rotation: [0, 315, 0],
    mesh("cone", id: "peg", radius: 0.25, height: 1)
      .material(solid(color: [0.9, 0.9, 0.9]))),
  group(scale: [-1, 1, 1], pos: [0, 0.6, 0],
    mesh("box", id: "mirrored", size: [0.4, 1.2, 0.2], pos: [0.3, 0, 0], rot: [0, 30, 15])
      .material(solid(color: [0.9, 0.9, 0.9])))
).write(o0)

render(o0)
