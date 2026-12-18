search synth
migration 10

gradient().write(o1)

scene(
  ambient: 0.15,
  ssao: 0,
  reflections: 0,
  exposure: 1,
  background: [0.04, 0.04, 0.08],
  camera(fov: 60, near: 0.1, far: 100, pos: [0, 0, 5], target: [0, 0, 0]),
  light(type: "directional", dir: [0.3, -0.7, -0.6], color: [1, 1, 1], intensity: 1.2),
  mesh("sphere", id: "solid-orb", radius: 1.0, pos: [-1.4, 0, 0])
    .material(
      solid(color: [osc(type: sine, min: 0.2, max: 0.9, speed: 1), 0.35, 0.7])
        .pbr(
          metallic: osc(type: sine, min: 0.1, max: 0.85, speed: 1),
          roughness: osc(type: sine, min: 0.15, max: 0.9, speed: 1)
        )
        .emit(strength: osc(type: sine, min: 0.01, max: 0.08, speed: 1))
    ),
  mesh("plane", id: "textured-card", width: 2.2, height: 2.2, pos: [1.4, 0, 0], rot: [90, 0, 0])
    .material(
      surface(
        o1,
        tint: [0.9, osc(type: sine, min: 0.3, max: 1.0, speed: 1), 0.8],
        uvScale: vec2(osc(type: sine, min: 0.06, max: 0.18, speed: 1), 1.0),
        uvOffset: [osc(type: sine, min: 0.48, max: 0.54, speed: 1), 0.0]
      ).pbr(metallic: 0.05, roughness: 0.6)
    )
).write(o0)

render(o0)
