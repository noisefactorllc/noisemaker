// Hflow agent pass - Common Agent Architecture middleware
// Reads from global_xyz/vel/rgba, applies gradient descent, writes back
// State format: xyz=[x, y, z, alive] vel=[vx, vy, vz, seed] rgba=[r, g, b, a]
// Velocity is in normalized position units per simulation second.

struct Uniforms {
    particleDepth: f32,
    particleAdvanced: i32,
    diffuseActive: f32,
    resolution: vec2f,
    time: f32,
    stride: f32,
    quantize: f32,
    inverse: f32,
    inputWeight: f32,
    fieldActive: f32,
}

struct Outputs {
    @location(0) xyz: vec4f,
    @location(1) vel: vec4f,
    @location(2) rgba: vec4f,
    @location(3) baseColor: vec4f,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var inputTex: texture_2d<f32>;
@group(0) @binding(7) var heightTex: texture_2d<f32>;
@group(0) @binding(3) var xyzTex: texture_2d<f32>;
@group(0) @binding(4) var velTex: texture_2d<f32>;
@group(0) @binding(5) var rgbaTex: texture_2d<f32>;
@group(0) @binding(6) var diffuseTex: texture_2d<f32>;
@group(0) @binding(8) var baseColorTex: texture_2d<f32>;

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


// Height sampling helpers

fn hash2(seed: u32) -> vec2f {
    var state = seed * 747796405u + 2891336453u;
    var word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    let x_bits = (word >> 22u) ^ word;
    state = x_bits * 747796405u + 2891336453u;
    word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    let y_bits = (word >> 22u) ^ word;
    return vec2f(f32(x_bits) / 4294967295.0, f32(y_bits) / 4294967295.0);
}

fn wrap_float(value: f32, size: f32) -> f32 {
    if (size <= 0.0) { return 0.0; }
    let scaled = floor(value / size);
    var wrapped = value - scaled * size;
    if (wrapped < 0.0) { wrapped += size; }
    return wrapped;
}

fn wrap_int(value: i32, size: i32) -> i32 {
    if (size <= 0) { return 0; }
    var result = value - (value / size) * size;
    if (result < 0) { result += size; }
    return result;
}

fn srgb_to_linear(value: f32) -> f32 {
    if (value <= 0.04045) { return value / 12.92; }
    return pow((value + 0.055) / 1.055, 2.4);
}

fn cube_root(value: f32) -> f32 {
    if (value == 0.0) { return 0.0; }
    let sign_value = select(-1.0, 1.0, value >= 0.0);
    return sign_value * pow(abs(value), 1.0 / 3.0);
}

fn oklab_l(rgb: vec3f) -> f32 {
    let r_lin = srgb_to_linear(clamp(rgb.x, 0.0, 1.0));
    let g_lin = srgb_to_linear(clamp(rgb.y, 0.0, 1.0));
    let b_lin = srgb_to_linear(clamp(rgb.z, 0.0, 1.0));
    let l = 0.4121656120 * r_lin + 0.5362752080 * g_lin + 0.0514575653 * b_lin;
    let m = 0.2118591070 * r_lin + 0.6807189584 * g_lin + 0.1074065790 * b_lin;
    let s = 0.0883097947 * r_lin + 0.2818474174 * g_lin + 0.6302613616 * b_lin;
    return 0.2104542553 * cube_root(l) + 0.7936177850 * cube_root(m) - 0.0040720468 * cube_root(s);
}

fn fetch_texel(x: i32, y: i32, width: i32, height: i32) -> vec4f {
    let wrapped_x = wrap_int(x, width);
    let wrapped_y = wrap_int(y, height);
    return select(textureLoad(inputTex, vec2i(wrapped_x, wrapped_y), 0), textureLoad(heightTex, vec2i(wrapped_x, wrapped_y), 0), u.fieldActive > 0.5);
}

fn luminance_at(x: i32, y: i32, width: i32, height: i32) -> f32 {
    let texel = fetch_texel(x, y, width, height);
    return oklab_l(texel.xyz);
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

    // Preserve a neutral modifier exactly, including wrapped positions.
    if (u.particleAdvanced != 0 && u.inputWeight <= 0.0) {
        return Outputs(xyz, vel, select(base, selectedDiffuse(xyz.xy), u.diffuseActive > 0.5), keptBaseColor(base));
    }

    let dims = vec2i(select(textureDimensions(inputTex), textureDimensions(heightTex), u.fieldActive > 0.5));
    // Differentiate bilinear height at texel centers in the source's
    // coordinates. The downhill step itself is measured in output pixels.
    let p = xyz.xy * vec2f(dims) - vec2f(0.5);
    let q = vec2i(floor(p));
    let f = fract(p);
    let c00 = luminance_at(q.x, q.y, dims.x, dims.y);
    let c10 = luminance_at(q.x + 1, q.y, dims.x, dims.y);
    let c01 = luminance_at(q.x, q.y + 1, dims.x, dims.y);
    let c11 = luminance_at(q.x + 1, q.y + 1, dims.x, dims.y);

    var slope = vec2f(mix(c00 - c10, c01 - c11, f.y), mix(c00 - c01, c10 - c11, f.x));
    slope *= vec2f(dims) / u.resolution;
    if (u.inverse > 0.5) { slope = -slope; }
    var dir = slope / max(length(slope), 0.000001);
    if (u.quantize > 0.5) {
        dir = floor(dir + vec2f(0.5));
        dir = dir / max(1.0, length(dir));
    }

    let response = (0.7 + vel.w * 0.3) * clamp(u.inputWeight * 0.01, 0.0, 1.0);
    // Publish the blended velocity but apply only the displacement
    // that the upstream solver has not already integrated this tick.
    let incoming = vel.xyz / 60.0;
    let consumed = select(vec3f(0.0), incoming, u.particleAdvanced != 0);
    let travel = mix(incoming.xy, dir * (0.1 * u.stride) / u.resolution, response);
    var dz = 0.0f;
    var nextZ = xyz.z;
    if (u.particleDepth > 0.0) {
        // Approach the sampled relief with inertia, keeping a thin
        // distribution around the surface instead of snapping to it.
        let relief = mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
        let level = (0.86 * (relief - 0.5) + 0.12 * vel.w) * u.particleDepth;
        let speed = u.stride * 0.1 / max(u.resolution.x, u.resolution.y);
        dz = mix(incoming.z, clamp((level - xyz.z) * 0.15, -speed, speed), response);
        let startZ = xyz.z - consumed.z;
        dz = clamp(dz, -u.particleDepth * 0.5 - startZ, u.particleDepth * 0.5 - startZ);
        nextZ = startZ + dz;
    }
    let nextPos = vec3f(fract(xyz.xy + (travel - consumed.xy)), nextZ);
    return Outputs(vec4f(nextPos, xyz.w), vec4f(vec3f(travel, dz) * 60.0, vel.w),
        select(base, selectedDiffuse(nextPos.xy), u.diffuseActive > 0.5), keptBaseColor(base));
}
