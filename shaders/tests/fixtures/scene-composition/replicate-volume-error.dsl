search synth, synth3d
migration 12

noise3d().write3d(vol0, geo0)
scene(
  replicate(copies: 2, group(volume(vol0)))
).write(o0)

render(o0)
