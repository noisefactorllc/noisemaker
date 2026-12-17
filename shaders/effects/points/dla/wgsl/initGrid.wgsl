// DLA - Initialize and decay anchor grid

struct Uniforms {
    resolution: vec2<f32>,
    particleDepth: f32,
    decay: f32,
    anchorDensity: f32,
    resetState: i32,
}

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
}

@group(0) @binding(0) var gridTex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> u: Uniforms;

// Keep the legacy half-cell lattice in Q24. Split the scale product
// before finding its rounding mask so large coordinates cannot wrap it.
fn latticePhase(cell: u32) -> u32 {
    let scale = 1729731u;
    let raw = cell * scale;
    var mask = (cell * (scale >> 6u) + ((cell * (scale & 63u)) >> 6u)) >> 18u;
    mask |= mask >> 1u;
    mask |= mask >> 2u;
    mask |= mask >> 4u;
    mask |= mask >> 8u;
    // An odd half-cell product can be exactly halfway only at this spacing.
    if (mask == 1u) {
        mask = 3u;
    }
    let halfStep = (mask + 1u) >> 1u;
    let rounded = (raw + halfStep) & ~mask;
    return (rounded >> 1u) & 0x00ffffffu;
}

// Split each Q24 factor into high and low limbs. Carry the discarded
// fractions before rounding and retain the low word of the product.
fn mulQ24(a: u32, b: u32) -> u32 {
    let ah = a >> 12u;
    let al = a & 4095u;
    let bh = b >> 12u;
    let bl = b & 4095u;
    let ab = ah * bl;
    let ba = bh * al;
    let carry = ((ab & 4095u) + (ba & 4095u) + ((al * bl) >> 12u) + 2048u) >> 12u;
    return ah * bh + (ab >> 12u) + (ba >> 12u) + carry;
}

fn hash21(cell: vec2<u32>) -> u32 {
    let x = latticePhase(cell.x);
    let y = latticePhase(cell.y);
    let bias = 525462400u;
    let mixTerm = 2u * mulQ24(x, x + bias) + mulQ24(y, y + bias);
    return mulQ24(2u * mixTerm + x + y, mixTerm + x) & 0x00ffffffu;
}

@fragment
fn main(in: VertexOutput) -> @location(0) vec4<f32> {
    // If resetState is true, clear the grid
    if (u.resetState != 0) {
        return vec4<f32>(0.0);
    }
    
    let coord = vec2<i32>(in.position.xy);
    let uv = in.position.xy / u.resolution;
    
    // Sample previous grid value
    let prevSample = textureLoad(gridTex, coord, 0);
    let prev = prevSample.a;
    let prevColor = prevSample.rgb;
    
    // Apply decay (0 = full persistence, higher = faster fade)
    // decay range [0, 0.5] maps to persistence [1.0, 0.5]
    let persistence = 1.0 - u.decay;
    var energy = prev * persistence;
    var color = prevColor * persistence;
    
    // Cap energy to prevent runaway accumulation
    energy = min(energy, 3.0);
    
    // Seed initial structure - always try, but only where grid is empty
    let rng = f32(hash21(vec2<u32>(in.position.xy * 2.0))) / 16777216.0;
    
    // Radial falloff from center - larger area for seeding
    var radial = 1.0 - smoothstep(0.0, 0.25, length(uv - 0.5));
    if (u.particleDepth > 0.0 && min(u.resolution.x, u.resolution.y) >= 4.0) {
        let address = in.position.xy / floor(u.resolution * 0.25);
        let tile = floor(address);
        let z = (tile.y * 4.0 + tile.x + 0.5) / 16.0;
        let p = vec3f(fract(address), z) - vec3f(0.5);
        radial = select(0.0, 1.0 - smoothstep(0.0, 0.25, length(p)), all(tile < vec2f(4.0)));
    }
    
    // Seed density controls threshold (higher = more seeds)
    // anchorDensity=1.0 → threshold=0.9 → 10% of radial pixels
    let seedThreshold = 1.0 - u.anchorDensity * 0.1;
    let seedWeight = step(seedThreshold, rng) * radial;
    
    // Only seed where there's no existing structure
    if (seedWeight > 0.0 && prev < 0.1) {
        let strength = mix(0.5, 1.0, rng);
        energy = max(energy, strength);
        color = vec3<f32>(strength);
    }
    
    return vec4<f32>(color, energy);
}
