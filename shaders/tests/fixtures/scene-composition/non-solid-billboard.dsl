search synth
migration 12

scene(
  camera(pos: [4, 0, 0], target: [0, 0, 0]),
  billboard(width: 2, height: 1, pos: [0, 0, 1]).material(surface(o1).blend(opacity: 0.6)),
  sprite(width: 1, height: 2, rot: [0, 1, 0]).material(solid(color: [1, 0, 0]))
).write(o0)

render(o0)
