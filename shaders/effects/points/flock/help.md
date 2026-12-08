# flock

2D "Boids" flocking agent simulation

## Description

Agents follow classic flocking rules:
- **Separation**: Steer to avoid crowding neighbors
- **Alignment**: Steer towards average heading of neighbors
- **Cohesion**: Steer towards average position of neighbors

## Parameters

| Parameter | Type | Default | Range | Description |
|-----------|------|---------|-------|-------------|
| diffuseTex | surface | none | - | Particle color map; none preserves the existing particle color |
| separation | float | 2 | 0-5 | Separation |
| alignment | float | 1 | 0-5 | Alignment |
| cohesion | float | 1 | 0-5 | Cohesion |
| perceptionRadius | int | 50 | 10-200 | Perception |
| separationRadius | int | 25 | 5-100 | Separation radius |
| maxSpeed | float | 4 | 0.5-10 | Max speed |
| maxForce | float | 0.3 | 0.01-1 | Max force |
| boundaryMode | int | wrap | wrap/softWall | Boundary |
| wallMargin | int | 50 | 10-200 | Wall margin |
| noiseWeight | float | 0.1 | 0-1 | Noise |
| stateSize | int | 256 | - | Particle state texture size, inherited from upstream pointsEmit (no UI control) |
