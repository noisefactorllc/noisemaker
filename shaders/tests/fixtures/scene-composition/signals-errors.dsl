search synth
migration 11

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.03, 0.04, 0.06],
  camera(projection: "orthographic", height: 4, pos: [0, 0, 5], target: [0, 0, 0]),
  mesh("box", pos: [map(time, from: [1, 1]), 0, 0])
).write(o0)

render(o0)
