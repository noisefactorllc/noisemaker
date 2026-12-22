search synth

scene(
  gi(radius: 5),
  mesh("box").material(solid(color: [1, 1, 1])),
  gi(intensity: 2)
).write(o0)

render(o0)
