# dla

Diffusion-limited aggregation

## Description

Walkers start on a lattice at positions supplied by pointsEmit. Each iteration fixes walkers that touch the cluster, extends the neighborhood, then moves the survivors. A cell accepts a single particle even if several walkers arrive at once. Far from growth, walkers take larger steps. Near a branch, they move at most one cell along each axis.

Set depth on pointsEmit for a volume. Walkers can then attach across layers. Spare emitter slots trace the bonds between attached particles. A larger pool gives the renderer finer connections without adding walkers. Both renderers see the same stationary branches and faint moving grains. The renderer controls projection, focus and blending. With decay and both emitter and walker attrition at zero, a finite population can finish growing. Emitter attrition replaces attached particles as well as walkers. Raise attrition to recycle walkers or decay to shed older contacts.

## Parameters

| Parameter | Type | Default | Range | Description |
|-----------|------|---------|-------|-------------|
| heightTex | surface | none | - | Bias field, defaulting to the chained input |
| diffuseTex | surface | none | - | Color sampled at the current position. None keeps the birth color |
| stateSize | int | 256 | - | Inherited from pointsEmit |
| anchorDensity | float | 0.01 | 0.01-5 | Seed density relative to lattice height |
| stride | int | 8 | 1-50 | Maximum displacement per axis outside the expanded neighborhood |
| inputWeight | int | 0 | 0-100 | Field influence on the walk. Zero gives unbiased diffusion |
| decay | float | 0 | 0-0.5 | Rate at which attached particles return to the emitter. Zero keeps the cluster |
| deposit | float | 17.5 | 0.5-20 | Brightness of attached grains, increasing with contact age |
| attrition | float | 0 | 0-10 | Percentage of free walkers recycled each iteration |
| matteOpacity | float | 1 | 0-1 | Background opacity |
| iterations | int | 2 | 1-4 | Complete growth and movement iterations per simulation tick |
| padding | int | 2 | 2-8 | Planar spacing in pixels. Larger values also coarsen the volume |
| density | float | 0.125 | 0.001-1 | Walkers per unit of projected lattice area, limited by the emitter pool. Volumes sum the areas of the XY, XZ and YZ planes |
| alpha | float | 0 | 0-1 | Multiply the input, including its alpha, by the blurred planar mask. Volumes use the particle renderer |
