search synth
migration 12

scene(
  scatter(layout: "ring", count: 4, radius: 2, phase: 90, sweep: 360, seed: 12,
    billboard(width: 0.5, height: 0.5)
  ).material(solid(color: [0, 1, 0]).blend(mode: "add", opacity: 0.5))
).write(o0)

render(o0)
