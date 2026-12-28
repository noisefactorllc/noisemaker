search synth
migration 12

scene(echo(copies: 2, span: 0.25,
  mesh("box", pos: [integrate(time, _id: "drift"), 0, 0])
)).write(o0)

render(o0)
