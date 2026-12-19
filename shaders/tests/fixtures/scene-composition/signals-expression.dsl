search synth
migration 12

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.03, 0.04, 0.06],
  camera(projection: "orthographic", height: 4, pos: [0, 0, 5], target: [0, 0, 0]),
  mesh("box", id: "beacon", size: [1, 0.4, 0.2],
    pos: [sin(2 * Math.PI * time), (-5 % 3) / 4, 0],
    rot: [0, 0, 360 * ((time + 0.125) % 1)])
    .material(solid(color: [1, 0.4, 0.1]).emit(strength: 0.75 + time / 2))
).write(o0)

render(o0)
