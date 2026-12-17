#version 300 es
precision highp float;

// DLA - Initialize and decay anchor grid

uniform sampler2D gridTex;
uniform vec2 resolution;
uniform int frame;
uniform float decay;
uniform float anchorDensity;
uniform bool resetState;

out vec4 fragColor;

uint hash_uint(uint seed) {
    uint state = seed * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

// The lattice key keeps the half-pixel sample center as its low bit.
float hash21(uvec2 cell) {
    return float(hash_uint((cell.x * 1597334677u) ^ (cell.y * 3812015801u))) / 4294967295.0;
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
    float rng = hash21(uvec2(gl_FragCoord.xy * 2.0));
    
    // Radial falloff from center - larger area for seeding
    float radial = smoothstep(0.25, 0.0, length(uv - 0.5));
    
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
