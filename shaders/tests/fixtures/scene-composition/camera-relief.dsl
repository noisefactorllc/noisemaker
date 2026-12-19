search synth, synth3d
migration 12

noise3d(speed: 0, seed: 4, scale: 3).write3d(vol0, geo0)
gradient().write(o1)

scene(
  ambient: 0.08, ssao: 0, reflections: 0,
  background: [0.035, 0.05, 0.09], exposure: 1,
  camera(pos: [0, 0, 5], target: [0, 0, 0], projection: "orthographic", height: 4, near: 0.5, far: 10),
  group(rot: [0, 40 * sin(2 * Math.PI * time), 0],
    light(type: "directional", dir: [0.3, -0.4, -1], intensity: 1.8)),
  fog(mode: "exp", distance: "plane", color: [0.26, 0.42, 0.68],
    density: 0.06 + 0.04 * sin(2 * Math.PI * time)),
  // The foreground covers part of the relief.
  mesh("plane", width: 1.95, height: 2.45, id: "stripes", pos: [-0.77, 0, 0.65], rot: [90, 0, 0])
    .material(surface(o1, uvScale: [5, 5]).pbr(metallic: 0, roughness: 0.375)),
  volume(vol0, id: "relief", mode: "smooth", threshold: 0.5,
    pos: [0.75, 0.125, -0.25], scale: [1, 1, 0.75])
    .material(solid(color: [0.9, 0.45, 0.12]).pbr(metallic: 0.5, roughness: 0.625))
).write(o0)

render(o0)
