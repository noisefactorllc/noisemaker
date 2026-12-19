search synth
migration 11

scene(
  ambient: 0.25,
  background: [0.06, 0.08, 0.14],
  ssao: 0,
  reflections: 0,
  camera(fov: 50, pos: [0, 2.2, 6.5], target: [0, 0, 0]),
  light(type: "directional", dir: [-0.45, -0.85, -0.5], color: [1, 0.98, 0.94], intensity: 2),
  light(type: "point", pos: [3.5, 3, 4], color: [0.75, 0.85, 1], intensity: 18, falloff: 1),
  mesh("box", size: [0.75, 0.75, 0.75], id: "instanced_template")
    .material(solid(color: [0.85, 0.42, 0.22]).pbr(metallic: 0.2, roughness: 0.45))
).write(o0)

render(o0)
