// WGSL version – WebGPU
// OCTAVES, COLOR_MODE, RIDGES are compile-time defines injected by the
// expander (see definition.js). They drove a ~1.7s background compile in
// Dawn before being promoted; baking them lets the optimizer fully unroll
// the fbm4D octave loop, dead-code-eliminate the unused color/ridges
// branches, and drop the overall compile cost dramatically.
@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> scale: f32;
@group(0) @binding(2) var<uniform> seed: i32;
@group(0) @binding(3) var<uniform> volumeSize: i32;
@group(0) @binding(4) var<uniform> speed: f32;

// MRT output structure
struct FragmentOutput {
    @location(0) fragColor: vec4<f32>,
    @location(1) geoOut: vec4<f32>,
}

// Volume dimensions - stored as 2D atlas
// Atlas layout: volumeSize x (volumeSize * volumeSize)

const TAU: f32 = 6.283185307179586;
const W_PERIOD: f32 = 4.0;  // Period length in w-axis lattice units for seamless time loop

// Prevent FMA contraction and algebraic reassociation so WGSL produces
// WebGL2's exact float32 coordinates before integer truncation in hash4.
fn pin(x: f32) -> f32 {
    let bound = 1e30 * f32(volumeSize);
    return min(max(x, -bound), bound);
}

fn pin4(v: vec4<f32>) -> vec4<f32> {
    let bound = vec4<f32>(1e30 * f32(volumeSize));
    return min(max(v, -bound), bound);
}

// Improved hash using multiple rounds of mixing (4D version)
fn hash4(base: vec4<f32>, delta: vec4<f32>, offset: f32) -> f32 {
    let s = pin(f32(seed) * 0.1);
    let cornerOffset = pin4(pin4(delta + vec4<f32>(offset)) + vec4<f32>(s));
    let ps = pin4(base + cornerOffset);
    var q = vec4<u32>(vec4<i32>(pin4(ps * 1000.0)) + 65536);
    q = q * 1664525u + 1013904223u;
    q.x = q.x + q.y * q.z;
    q.y = q.y + q.z * q.w;
    q.z = q.z + q.w * q.x;
    q.w = q.w + q.x * q.y;
    q = q ^ (q >> vec4<u32>(16u));
    q.x = q.x + q.y * q.z;
    q.y = q.y + q.z * q.w;
    q.z = q.z + q.w * q.x;
    q.w = q.w + q.x * q.y;
    return f32(q.x ^ q.y ^ q.z ^ q.w) / 4294967295.0;
}

// Gradient from hash - returns normalized 4D vector
fn grad4(base: vec4<f32>, delta: vec4<f32>) -> vec4<f32> {
    let h1 = hash4(base, delta, 0.0);
    let h2 = hash4(base, delta, 127.1);
    let h3 = hash4(base, delta, 269.5);
    let h4 = hash4(base, delta, 419.2);
    let g = vec4<f32>(
        h1 * 2.0 - 1.0,
        h2 * 2.0 - 1.0,
        h3 * 2.0 - 1.0,
        h4 * 2.0 - 1.0
    );
    return normalize(g);
}

// Quintic interpolation for smooth transitions
fn quintic(t: f32) -> f32 {
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

// Wrap w index for periodicity at lattice level
fn wrapW(w: f32) -> f32 {
    return (w % W_PERIOD + W_PERIOD) % W_PERIOD;
}

// 4D gradient noise - Perlin-style with quintic interpolation
// w-axis is periodic with period W_PERIOD for seamless time looping
fn noise4D(p: vec4<f32>) -> f32 {
    let i = floor(p);
    let f = fract(p);
    
    let u = vec4<f32>(quintic(f.x), quintic(f.y), quintic(f.z), quintic(f.w));
    
    // Wrap w indices for periodicity
    let iw0 = wrapW(i.w);
    let iw1 = wrapW(i.w + 1.0);
    
    // 16 corners of 4D hypercube with wrapped w
    let base0 = vec4<f32>(i.xyz, iw0);
    let base1 = vec4<f32>(i.xyz, iw1);
    // w=0 corners
    let n0000 = dot(grad4(base0, vec4<f32>(0.0, 0.0, 0.0, 0.0)), f - vec4<f32>(0.0, 0.0, 0.0, 0.0));
    let n1000 = dot(grad4(base0, vec4<f32>(1.0, 0.0, 0.0, 0.0)), f - vec4<f32>(1.0, 0.0, 0.0, 0.0));
    let n0100 = dot(grad4(base0, vec4<f32>(0.0, 1.0, 0.0, 0.0)), f - vec4<f32>(0.0, 1.0, 0.0, 0.0));
    let n1100 = dot(grad4(base0, vec4<f32>(1.0, 1.0, 0.0, 0.0)), f - vec4<f32>(1.0, 1.0, 0.0, 0.0));
    let n0010 = dot(grad4(base0, vec4<f32>(0.0, 0.0, 1.0, 0.0)), f - vec4<f32>(0.0, 0.0, 1.0, 0.0));
    let n1010 = dot(grad4(base0, vec4<f32>(1.0, 0.0, 1.0, 0.0)), f - vec4<f32>(1.0, 0.0, 1.0, 0.0));
    let n0110 = dot(grad4(base0, vec4<f32>(0.0, 1.0, 1.0, 0.0)), f - vec4<f32>(0.0, 1.0, 1.0, 0.0));
    let n1110 = dot(grad4(base0, vec4<f32>(1.0, 1.0, 1.0, 0.0)), f - vec4<f32>(1.0, 1.0, 1.0, 0.0));
    // w=1 corners
    let n0001 = dot(grad4(base1, vec4<f32>(0.0, 0.0, 0.0, 0.0)), f - vec4<f32>(0.0, 0.0, 0.0, 1.0));
    let n1001 = dot(grad4(base1, vec4<f32>(1.0, 0.0, 0.0, 0.0)), f - vec4<f32>(1.0, 0.0, 0.0, 1.0));
    let n0101 = dot(grad4(base1, vec4<f32>(0.0, 1.0, 0.0, 0.0)), f - vec4<f32>(0.0, 1.0, 0.0, 1.0));
    let n1101 = dot(grad4(base1, vec4<f32>(1.0, 1.0, 0.0, 0.0)), f - vec4<f32>(1.0, 1.0, 0.0, 1.0));
    let n0011 = dot(grad4(base1, vec4<f32>(0.0, 0.0, 1.0, 0.0)), f - vec4<f32>(0.0, 0.0, 1.0, 1.0));
    let n1011 = dot(grad4(base1, vec4<f32>(1.0, 0.0, 1.0, 0.0)), f - vec4<f32>(1.0, 0.0, 1.0, 1.0));
    let n0111 = dot(grad4(base1, vec4<f32>(0.0, 1.0, 1.0, 0.0)), f - vec4<f32>(0.0, 1.0, 1.0, 1.0));
    let n1111 = dot(grad4(base1, vec4<f32>(1.0, 1.0, 1.0, 0.0)), f - vec4<f32>(1.0, 1.0, 1.0, 1.0));
    
    // Quadrilinear interpolation
    // First along x
    let nx000 = mix(n0000, n1000, u.x);
    let nx100 = mix(n0100, n1100, u.x);
    let nx010 = mix(n0010, n1010, u.x);
    let nx110 = mix(n0110, n1110, u.x);
    let nx001 = mix(n0001, n1001, u.x);
    let nx101 = mix(n0101, n1101, u.x);
    let nx011 = mix(n0011, n1011, u.x);
    let nx111 = mix(n0111, n1111, u.x);
    
    // Then along y
    let nxy00 = mix(nx000, nx100, u.y);
    let nxy10 = mix(nx010, nx110, u.y);
    let nxy01 = mix(nx001, nx101, u.y);
    let nxy11 = mix(nx011, nx111, u.y);
    
    // Then along z
    let nxyz0 = mix(nxy00, nxy10, u.z);
    let nxyz1 = mix(nxy01, nxy11, u.z);
    
    // Finally along w
    return mix(nxyz0, nxyz1, u.w);
}

// FBM using 4D noise with periodic w for time.
// OCTAVES is a compile-time const so the loop bound is static and the
// optimizer fully unrolls it. RIDGES is a compile-time bool so the per-octave
// branch is dead-code-eliminated.
fn fbm4D(p: vec4<f32>) -> f32 {
    var amplitude: f32 = 0.5;
    var frequency: f32 = 1.0;
    var sum: f32 = 0.0;
    var maxVal: f32 = 0.0;

    for (var i: i32 = 0; i < OCTAVES; i = i + 1) {
        let pos = vec4<f32>(p.xyz * frequency, p.w);
        var n = noise4D(pos);
        n = clamp(n * 1.5, -1.0, 1.0);
        if (RIDGES) {
            n = 1.0 - abs(n);
        } else {
            n = (n + 1.0) * 0.5;
        }
        sum = sum + n * amplitude;
        maxVal = maxVal + amplitude;
        frequency = frequency * 2.0;
        amplitude = amplitude * 0.5;
    }
    return sum / maxVal;
}

@fragment
fn main(@builtin(position) position: vec4<f32>) -> FragmentOutput {
    // Use uniform for volume size
    let volSize = volumeSize;
    let volSizeF = f32(volSize);
    
    // Atlas is volSize x (volSize * volSize)
    // Pixel (x, y) maps to 3D coordinate (x, y % volSize, y / volSize)
    
    let pixelCoord = vec2<i32>(position.xy);
    
    let x = pixelCoord.x;
    let y = pixelCoord.y % volSize;
    let z = pixelCoord.y / volSize;
    
    // Bounds check
    if (x >= volSize || y >= volSize || z >= volSize) {
        return FragmentOutput(vec4<f32>(0.0), vec4<f32>(0.5, 0.5, 0.5, 0.0));
    }
    
    // Convert to normalized 3D coordinates in [-1, 1] world space (bounding box)
    let p = vec3<f32>(f32(x), f32(y), f32(z)) / (volSizeF - 1.0) * 2.0 - 1.0;
    
    // Scale for noise density
    let scaledP = p * scale;
    
    // Linear time traversal with periodic w-axis
    // time goes 0->1, map to 0->W_PERIOD for one complete loop
    // speed multiplies time to control animation speed
    let w = time * speed * W_PERIOD;
    
    // Compute 4D FBM noise at this point with time as w
    let p4d = vec4<f32>(scaledP, w);
    let noiseVal = fbm4D(p4d);

    // Compute analytical gradient using finite differences in noise space
    let eps = 0.01 / scale;
    let nx = fbm4D(vec4<f32>(scaledP + vec3<f32>(eps, 0.0, 0.0), w));
    let ny = fbm4D(vec4<f32>(scaledP + vec3<f32>(0.0, eps, 0.0), w));
    let nz = fbm4D(vec4<f32>(scaledP + vec3<f32>(0.0, 0.0, eps), w));

    // Gradient points from low to high density
    let gradient = vec3<f32>(nx - noiseVal, ny - noiseVal, nz - noiseVal) / eps;

    // Normal points outward (from high to low density), encode in [0,1] range
    let normal = normalize(-gradient + vec3<f32>(1e-6));

    // Output volume data based on colorMode (compile-time const).
    var fragColor: vec4<f32>;
    if (COLOR_MODE == 0) {
        fragColor = vec4<f32>(noiseVal, noiseVal, noiseVal, 1.0);
    } else {
        // For RGB color mode, compute 3 different noise channels with offsets
        let g = fbm4D(vec4<f32>(scaledP, w) + vec4<f32>(0.0, 0.0, 0.0, 1.33));
        let b = fbm4D(vec4<f32>(scaledP, w) + vec4<f32>(0.0, 0.0, 0.0, 2.67));
        fragColor = vec4<f32>(noiseVal, g, b, 1.0);
    }
    
    // Output analytical geometry: normal.xyz encoded [0,1], density in w
    let geoOut = vec4<f32>(normal * 0.5 + 0.5, noiseVal);
    
    return FragmentOutput(fragColor, geoOut);
}