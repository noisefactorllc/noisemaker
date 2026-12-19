// One camera, three techniques, one world point.
//
// A scene sphere, a landscape block and a particle cluster are all centred on
// the world point (0.3, 0.2, -0.25), and the scene's camera is the program
// camera that the landscape and the particle renderer read.
// test_shared_camera.mjs moves that camera and checks that the three markers
// project to the same pixel.
//
// The square in o4 covers the 2 x 2 texels around the image centre that both
// the landscape and the particle grid sample, at 1024 x 1024 and at
// 1920 x 1080.
// - o1: the scene sphere, radius 0.0625, centred on the point.
// - o2: the landscape. Its 64-cell volume holds one block, 2 x 2 columns of
//   2 cells, from the square. The block's centre is (0, -0.96875, 0) in the
//   content's frame, so its translation puts it on the point.
// - o3: the particles. The square colours only the 2 x 2 agents around the
//   centre of a 26-unit grid, so their centre is (0, -10, 0) agent units,
//   (0, -0.25, 0) in the world, whatever the frame's shape. Its translation
//   puts it on the point.
search synth, synth3d, points, render
migration 11

polygon(sides: 4, radius: 0.053, smooth: 0, rotation: 0, fgColor: #ffffff, bgColor: #000000).write(o4)

scene(
  ambient: 1,
  background: [0, 0, 0],

  camera(pos: [0, 0, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2),

  mesh("sphere", radius: 0.0625, segments: 64, pos: [0.3, 0.2, -0.25])
    .material(solid(color: [1, 1, 1]))
).write(o1)

heightmap3d(heightTex: read(o4), colorTex: read(o4), volumeSize: x64, heightScale: 0.03125, baseHeight: 0)
  .renderLandscape3d(viewMode: perspective, filtering: voxel, rotation: vec3(0, 0, 0), translation: vec3(0.3, 1.16875, -0.25), zoom: 1, panX: 0, panY: 0, ambient: 1, diffuseIntensity: 0, specularIntensity: 0, bgColor: #000000, bgAlpha: 1)
  .write(o2)

read(o4)
  .pointsEmit(stateSize: x64, layout: grid, resetState: true)
  .heightGrid(gridScale: 26, heightScale: 0, heightOffset: -10)
  .pointsRender(viewMode: perspective, density: 100, intensity: 0, inputIntensity: 0, matteOpacity: 0, rotation: vec3(0, 0, 0), translation: vec3(0.3, 0.45, -0.25), zoom: 1)
  .write(o3)

render(o1)
