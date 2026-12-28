search synth
migration 12

scene(
  echo(copies: 3, step: 0.125, opacity: [1, 0.25], scale: [1, 0.5], id: "trail",
    mesh("box", pos: [time, 0, 0]).material(solid(color: [time, 0, 1]).blend(opacity: 0.5))
  )
).write(o0)

render(o0)
