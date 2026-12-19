search synth
migration 12

scene(
  ambient: 0,
  ssao: 0,
  reflections: 0,
  camera(projection: "orthographic", height: 4),
  group(pos: [2, 0, 0], scale: [-2, 1, 1],
    light(type: "point", pos: [1, 2, 3], intensity: 4),
    light(type: "directional", dir: [1, -1, -1], intensity: 2)
  ),
  mesh("sphere", radius: 0.8).material(solid(color: [0.3, 0.5, 0.9]).pbr(roughness: 0.45))
).write(o0)
render(o0)
