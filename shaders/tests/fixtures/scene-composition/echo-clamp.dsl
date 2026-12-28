search synth
migration 12

scene(
  echo(span: 0.5, copies: 3, boundary: "clamp", order: "newestFirst", curve: "quadIn",
    iterate(i: 2, sprite(pos: [time + i.index, i.pos, 0]))
  )
).write(o0)

render(o0)
