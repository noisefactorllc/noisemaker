search synth
migration 12

scene(
  mesh("grid", segX: 8, segY: 8).deform(phase: 0.5, frequency: 4, strength: 0.25, mode: "wave")
).write(o0)

render(o0)
