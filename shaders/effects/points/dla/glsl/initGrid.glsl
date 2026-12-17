#version 300 es
precision highp float;
precision highp int;

// DLA - Initialize and decay anchor grid

uniform sampler2D gridTex;
uniform vec2 resolution;
uniform int frame;
uniform float particleDepth;
uniform float decay;
uniform float anchorDensity;
uniform bool resetState;

out vec4 fragColor;

// Keep the legacy half-cell lattice in Q24. Split the scale product
// before finding its rounding mask so large coordinates cannot wrap it.
uint latticePhase(uint cell) {
    uint scale = 1729731u;
    uint raw = cell * scale;
    uint mask = (cell * (scale >> 6u) + ((cell * (scale & 63u)) >> 6u)) >> 18u;
    mask |= mask >> 1u;
    mask |= mask >> 2u;
    mask |= mask >> 4u;
    mask |= mask >> 8u;
    // An odd half-cell product can be exactly halfway only at this spacing.
    if (mask == 1u) {
        mask = 3u;
    }
    uint halfStep = (mask + 1u) >> 1u;
    uint rounded = (raw + halfStep) & ~mask;
    return (rounded >> 1u) & 0x00ffffffu;
}

// Split each Q24 factor into high and low limbs. Carry the discarded
// fractions before rounding and retain the low word of the product.
uint mulQ24(uint a, uint b) {
    uint ah = a >> 12u;
    uint al = a & 4095u;
    uint bh = b >> 12u;
    uint bl = b & 4095u;
    uint ab = ah * bl;
    uint ba = bh * al;
    uint carry = ((ab & 4095u) + (ba & 4095u) + ((al * bl) >> 12u) + 2048u) >> 12u;
    return ah * bh + (ab >> 12u) + (ba >> 12u) + carry;
}

uint hash21(uvec2 cell) {
    uint x = latticePhase(cell.x);
    uint y = latticePhase(cell.y);
    uint bias = 525462400u;
    uint mixTerm = 2u * mulQ24(x, x + bias) + mulQ24(y, y + bias);
    return mulQ24(2u * mixTerm + x + y, mixTerm + x) & 0x00ffffffu;
}

void main() {
    vec2 uv = gl_FragCoord.xy / resolution;
    
    // If resetState is true, clear the grid
    if (resetState) {
        fragColor = vec4(0.0);
        return;
    }
    
    // Sample previous grid value
    vec4 prevGrid = texture(gridTex, uv);
    float prev = prevGrid.a;
    vec3 prevColor = prevGrid.rgb;
    
    // Apply decay (0 = full persistence, higher = faster fade)
    // decay range [0, 0.5] maps to persistence [1.0, 0.5]
    float persistence = 1.0 - decay;
    float energy = prev * persistence;
    vec3 color = prevColor * persistence;
    
    // Cap energy to prevent runaway accumulation
    energy = min(energy, 3.0);
    
    // Seed initial structure - always try, but only where grid is empty
    float rng = float(hash21(uvec2(gl_FragCoord.xy * 2.0))) / 16777216.0;
    
    // Radial falloff from center - larger area for seeding
    float radial = 1.0 - smoothstep(0.0, 0.25, length(uv - 0.5));
    if (particleDepth > 0.0 && min(resolution.x, resolution.y) >= 4.0) {
        vec2 address = gl_FragCoord.xy / floor(resolution * 0.25);
        vec2 tile = floor(address);
        float z = (tile.y * 4.0 + tile.x + 0.5) / 16.0;
        vec3 p = vec3(fract(address), z) - vec3(0.5);
        radial = all(lessThan(tile, vec2(4.0))) ? 1.0 - smoothstep(0.0, 0.25, length(p)) : 0.0;
    }
    
    // Seed density controls threshold (higher = more seeds)
    // anchorDensity=1.0 → threshold=0.9 → 10% of radial pixels
    float seedThreshold = 1.0 - anchorDensity * 0.1;
    float seedWeight = step(seedThreshold, rng) * radial;
    
    // Only seed where there's no existing structure
    if (seedWeight > 0.0 && prev < 0.1) {
        float strength = mix(0.5, 1.0, rng);
        energy = max(energy, strength);
        color = vec3(strength);
    }
    
    fragColor = vec4(color, energy);
}
