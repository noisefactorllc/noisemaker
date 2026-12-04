search synth, render, points
noise().write(o1)
solid(color: #ff0000).write(o2)
solid(color: #ffffff).pointsEmit()
  .flow(heightTex: read(o1), diffuseTex: read(o2))
  .pointsRender()
  .write(o0)
render(o0)
