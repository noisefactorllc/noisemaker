search synth
migration 10

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.03, 0.04, 0.06],
  camera(projection: "orthographic", height: 4, pos: [0, 0, 5], target: [0, 0, 0]),
  mesh("plane", width: 2, height: 2, rot: [90, 0, 0])
    .material(solid(color: colorMix(#000, #ffffff, amount: time, space: "srgb")).emit(strength: 1)),
  mesh("plane", id: "red-fold", width: 0.4, height: 1, pos: [-1.75, 0, 0], rot: [90, 0, 0])
    .material(solid(color: colorMix([2, 1, 1], #000, amount: 0.5, space: "hsl")).emit(strength: 1)),
  mesh("plane", id: "red-live", width: 0.4, height: 1, pos: [-1.25, 0, 0], rot: [90, 0, 0])
    .material(solid(color: colorMix([2, 1, 1], #000, amount: time, space: "hsl")).emit(strength: 1)),
  mesh("plane", id: "bright-fold", width: 0.4, height: 1, pos: [1.25, 0, 0], rot: [90, 0, 0])
    .material(solid(color: colorMix([2.537155239391517, 0.21404114048223255, 0.21404114048223255], #fff, amount: 0.5, space: "hsl")).emit(strength: 1)),
  mesh("plane", id: "bright-live", width: 0.4, height: 1, pos: [1.75, 0, 0], rot: [90, 0, 0])
    .material(solid(color: colorMix([2.537155239391517, 0.21404114048223255, 0.21404114048223255], #fff, amount: time, space: "hsl")).emit(strength: 1))
).write(o0)

render(o0)
