search synth
migration 12

scene(
  scatter(count: 2, mesh("sphere").deform(mode: "noise", strength: 0.1, frequency: 2, seed: 17))
).write(o0)

render(o0)
