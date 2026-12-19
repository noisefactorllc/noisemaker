search synth
migration 11

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.03, 0.04, 0.06],
  camera(projection: "orthographic", height: 4, pos: [0, 0, 5], target: [0, 0, 0]),
  mesh("box", id: "wave", size: [0.7, 0.3, 0.1],
    pos: [1.2 * cos(-2 * Math.PI * time), 1.2 * sin(-2 * Math.PI * time), 0],
    rot: [0, 0, -360 * time],
    scale: [1 + 0.4 * sin(2 * Math.PI * time), 1, 1])
    .material(solid(color: [1, 0.4, 0.05]).emit(strength: 1)),
  mesh("sphere", id: "orbit", radius: 0.3,
    pos: [0, 0.4 * snoise(0.25 + cos(2 * Math.PI * time), y: 0.5 + sin(2 * Math.PI * time), seed: 17), 0])
    .material(solid(color: [0.2, 0.8, 1]).emit(strength: 1))
).write(o0)

render(o0)
