// The orthographic companion of shared-camera.dsl.
//
// The scene renders in perspective only, so this program keeps the landscape
// and the particles of shared-camera.dsl, at the same world point
// (0.3, 0.2, -0.25), in ortho mode. The program camera comes from the
// top-level camera statement, and its height is the orthographic view's
// vertical extent. test_shared_camera.mjs moves it along the same path.
//
// - o2: the landscape block, as in shared-camera.dsl.
// - o3: the particles, as in shared-camera.dsl. Their grid is at -10 agent
//   units in Y, outside the 0 to 1 range that ortho mode treats as 2D.
search synth, synth3d, points, render
migration 11

camera(pos: [0, 0, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)

polygon(sides: 4, radius: 0.053, smooth: 0, rotation: 0, fgColor: #ffffff, bgColor: #000000).write(o4)

heightmap3d(heightTex: read(o4), colorTex: read(o4), volumeSize: x64, heightScale: 0.03125, baseHeight: 0)
  .renderLandscape3d(viewMode: ortho, filtering: voxel, rotation: vec3(0, 0, 0), translation: vec3(0.3, 1.16875, -0.25), zoom: 1, panX: 0, panY: 0, ambient: 1, diffuseIntensity: 0, specularIntensity: 0, bgColor: #000000, bgAlpha: 1)
  .write(o2)

read(o4)
  .pointsEmit(stateSize: x64, layout: grid, resetState: true)
  .heightGrid(gridScale: 26, heightScale: 0, heightOffset: -10)
  .pointsRender(viewMode: ortho, density: 100, intensity: 0, inputIntensity: 0, matteOpacity: 0, rotation: vec3(0, 0, 0), translation: vec3(0.3, 0.45, -0.25), zoom: 1)
  .write(o3)

render(o2)
