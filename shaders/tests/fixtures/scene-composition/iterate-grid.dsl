search synth
migration 12

scene(
  ambient: 0.25,
  background: [0.05, 0.07, 0.12],
  ssao: 0,
  reflections: 0,
  camera(fov: 50, pos: [0, 1.4, 6.8], target: [0, 0, 0]),
  light(type: "directional", dir: [-0.4, -0.8, -0.5], color: [1, 0.98, 0.94], intensity: 2),
  light(type: "point", pos: [3, 2.5, 4], color: [0.7, 0.85, 1], intensity: 16, falloff: 1),
  iterate(row: 4,
    iterate(col: 5,
      mesh(
        "box",
        id: "grid_cell",
        size: [0.55, 0.55, 0.55],
        pos: [-2.4 + col.pos * 4.8, -1.5 + row.pos * 3, 0],
        rot: [0, 360 * col.index / col.count, 0],
        scale: [1, 0.6 + row.pos * 0.8, 1]
      ).material(
        solid(color: [0.2 + col.pos * 0.7, 0.25 + row.pos * 0.65, 0.85 - col.pos * 0.45])
          .pbr(metallic: 0.2, roughness: 0.45)
      )
    )
  )
).write(o0)

render(o0)
