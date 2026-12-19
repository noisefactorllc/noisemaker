search synth
migration 12

gradient().write(o1)

scene(
  ambient: 0.25,
  background: [0.05, 0.06, 0.1],
  ssao: 0,
  reflections: 0,
  camera(fov: 50, pos: [0, 0.2, 6.8], target: [0, -0.35, 0]),
  light(type: "directional", dir: [-0.35, -0.75, -0.55], color: [1, 0.98, 0.94], intensity: 2),
  light(type: "point", pos: [3, 2.5, 4.5], color: [0.8, 0.9, 1], intensity: 16, falloff: 1),
  iterate(i: 5,
    group(
      pos: [-2.4 + i.pos * 4.8, 0, 0],
      mesh("box", id: "inherited_box", size: [0.62, 0.62, 0.62], pos: [0, 0.85, 0]),
      mesh("sphere", id: "override_sphere", radius: 0.34, pos: [0, -0.25, 0])
        .material(
          solid(color: [0.95 - i.pos * 0.6, 0.25 + i.pos * 0.65, 0.2])
            .pbr(metallic: 0.1, roughness: 0.35)
            .emit(strength: i.pos * 0.6)
        ),
      mesh("plane", id: "textured_tile", width: 0.65, height: 0.65, pos: [0, -1.35, 0])
        .material(
          surface(o1, tint: [0.4 + i.pos * 0.6, 0.8, 1], uvScale: [1, 1], uvOffset: [i.pos * 0.5, 0])
        )
    ).material(
      solid(color: [0.15 + i.pos * 0.8, 0.35, 0.9 - i.pos * 0.7])
        .pbr(metallic: i.pos, roughness: 0.15 + (1 - i.pos) * 0.75)
    )
  )
).write(o0)

render(o0)
