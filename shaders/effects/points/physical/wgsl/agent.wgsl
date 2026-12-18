struct Uniforms {
    particleDepth: f32,
    particleAdvanced: i32,
    diffuseActive: f32,
    resolution: vec2f,
    time: f32,
    gravity: f32,
    wind: f32,
    energy: f32,
    drag: f32,
    deviation: f32,
    wander: f32,
}

struct Outputs {
    @location(0) xyz: vec4f,
    @location(1) vel: vec4f,
    @location(2) rgba: vec4f,
    @location(3) baseColor: vec4f,
}

// Bindings: uniforms at 0, then state textures consecutively (textureLoad, no samplers)
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var xyzTex: texture_2d<f32>;
@group(0) @binding(2) var velTex: texture_2d<f32>;
@group(0) @binding(3) var rgbaTex: texture_2d<f32>;
@group(0) @binding(4) var diffuseTex: texture_2d<f32>;
@group(0) @binding(5) var baseColorTex: texture_2d<f32>;

fn selectedDiffuse(uv: vec2f) -> vec4f {
    let size = textureDimensions(diffuseTex, 0);
    let pixel = clamp(vec2i(clamp(uv, vec2f(0.0), vec2f(0.999999)) * vec2f(size)), vec2i(0), vec2i(size) - vec2i(1));
    return textureLoad(diffuseTex, pixel, 0);
}

// The agent's color without a diffuse map. baseColorTex keeps it (alpha > 0)
// while a diffuse map is active and is cleared otherwise. pointsEmit marks a
// freshly spawned agent with xyz.w > 1.5 so respawns take the new birth color
// without comparing rgba against inputTex.
fn baseColor(coord: vec2i, rgba: vec4f, alive: f32) -> vec4f {
    if (alive > 1.5) { return rgba; }
    let kept = textureLoad(baseColorTex, coord, 0);
    return select(kept, rgba, kept.a == 0.0);
}

fn keptBaseColor(base: vec4f) -> vec4f {
    return select(vec4f(0.0), vec4f(base.rgb, max(base.a, 1.0 / 255.0)), u.diffuseActive > 0.5);
}


fn hash_uint(seed: u32) -> u32 {
    var state = seed * 747796405u + 2891336453u;
    let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

fn hash(seed: u32) -> f32 {
    return f32(hash_uint(seed)) / 4294967295.0;
}

// Smooth noise for wander perturbation
fn noise2D(p: vec2f) -> f32 {
    let i = floor(p);
    var f = fract(p);
    f = f * f * (3.0 - 2.0 * f);  // Smoothstep
    
    let n = u32(i.x) + u32(i.y) * 57u;
    let a = hash(n);
    let b = hash(n + 1u);
    let c = hash(n + 57u);
    let d = hash(n + 58u);
    
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// Fractal noise for smoother motion
fn fbm(p_in: vec2f) -> f32 {
    var v = 0.0;
    var a = 0.5;
    var p = p_in;
    for (var i = 0; i < 3; i++) {
        v += a * noise2D(p);
        p *= 2.0;
        a *= 0.5;
    }
    return v;
}

@fragment
fn main(@builtin(position) fragCoord: vec4f) -> Outputs {
    let coord = vec2i(fragCoord.xy);
    
    // Read input state from pipeline
    let xyz = textureLoad(xyzTex, coord, 0);
    let vel = textureLoad(velTex, coord, 0);
    let rgba = textureLoad(rgbaTex, coord, 0);
    let base = baseColor(coord, rgba, xyz.w);
    
    if (xyz.w < 0.5) { return Outputs(xyz, vel, rgba, keptBaseColor(base)); }

    // A direct writer may have placed a point outside the emitter box.
    // Preserve its frame and lifecycle when this modifier adds no motion.
    if (u.particleAdvanced != 0 && u.drag == 0.0 &&
        (u.energy == 0.0 || (u.wind == 0.0 && u.gravity == 0.0 && u.wander == 0.0))) {
        return Outputs(xyz, vel, select(base, selectedDiffuse(xyz.xy), u.diffuseActive > 0.5), keptBaseColor(base));
    }

    // Integrate one fixed tick. Shared velocity is in normalized units per
    // second.
    // Keep the established planar deviation curve. In a volume use the
    // centered seed so grains can fan out without reversing gravity.
    let variation = 1.0 + select(vel.w - 0.5, vel.w, u.particleDepth > 0.0) * u.deviation * 2.0;
    let phase = u.time * 6.28318530718;
    var drift: vec3f;
    if (u.particleDepth > 0.0) {
        // Two periodic ABC flows. Each component depends only on the
        // other coordinates, so the spatial divergence is zero.
        let q = xyz.xyz * 6.28318530718;
        let p = q + vec3f(phase, -phase, phase);
        let fine = q * 3.0 - vec3f(phase, phase, -phase);
        drift = (sin(p.zxy) + cos(p.yzx)) * 0.64
              + (cos(fine.zxy) - sin(fine.yzx)) * 0.22;
    } else {
        let angle = fbm(xyz.xy * 2.0 + vec2f(cos(phase) - 1.0, sin(phase)) * 0.5) * 12.56637;
        drift = vec3f(cos(angle), sin(angle), 0.0);
    }
    let impulse = (vec3f(u.wind, -u.gravity, 0.0) * 0.01 + drift * (u.wander * 0.002)) * (u.energy * variation);
    var stepVelocity = (vel.xyz / 60.0 + impulse) * (1.0 - u.drag);
    if (u.particleDepth <= 0.0) { stepVelocity.z = 0.0; }
    // An upstream integrator has already displaced the particle. Apply
    // only the difference so a force-free modifier preserves its path.
    let consumed = select(vec3f(0.0), vel.xyz / 60.0, u.particleAdvanced != 0);
    let nextPos = xyz.xyz + (stepVelocity - consumed);
    let outside = nextPos.x < 0.0 || nextPos.x > 1.0 || nextPos.y < 0.0 || nextPos.y > 1.0
        || (u.particleDepth > 0.0 && abs(nextPos.z) > u.particleDepth * 0.5);
    return Outputs(vec4f(nextPos, select(xyz.w, 0.0, outside)), vec4f(stepVelocity * 60.0, vel.w),
        select(base, selectedDiffuse(nextPos.xy), u.diffuseActive > 0.5), keptBaseColor(base));
}
