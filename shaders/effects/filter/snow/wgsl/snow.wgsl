// Snow effect: blends animated static noise into the source image.

#include "shared/hash.wgsl"

const CHANNEL_COUNT : u32 = 4u;
const TAU : f32 = 6.283185307179586;
const TIME_SEED_OFFSETS : vec3<f32> = vec3<f32>(97.0, 57.0, 131.0);
const STATIC_SEED : vec3<f32> = vec3<f32>(37.0, 17.0, 53.0);
const LIMITER_SEED : vec3<f32> = vec3<f32>(113.0, 71.0, 193.0);

struct SnowParams {
    width : f32,
    height : f32,
    channels : f32,
    alpha : f32,
    time : f32,
    pause : f32,
    density : f32,
    _pad0 : f32,
    tileOffset : vec2<f32>,
};

@group(0) @binding(0) var inputTex : texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> output_buffer : array<f32>;
@group(0) @binding(2) var<uniform> params : SnowParams;

fn as_u32(value : f32) -> u32 {
    return u32(max(round(value), 0.0));
}

fn clamp_01(value : f32) -> f32 {
    return clamp(value, 0.0, 1.0);
}

fn write_pixel(base_index : u32, rgb : vec3<f32>, alpha : f32) {
    output_buffer[base_index + 0u] = rgb.x;
    output_buffer[base_index + 1u] = rgb.y;
    output_buffer[base_index + 2u] = rgb.z;
    output_buffer[base_index + 3u] = alpha;
}

fn normalized_sine(value : f32) -> f32 {
    return (sin(value) + 1.0) * 0.5;
}

fn periodic_value(time : f32, value : f32) -> f32 {
    return normalized_sine((time - value) * TAU);
}

// Static-noise hash: PCG3D over the integer global pixel cell with the
// float phase (the z coordinate) folded in as exact f32 bits, so WebGL2
// and WebGPU agree bit-for-bit; the fold keeps negative cells unique.
fn snow_hash(cell : vec2<i32>, phase_bits : u32) -> f32 {
    let folded : vec3<u32> = vec3<u32>(
        select(u32(-cell.x) * 2u + 1u, u32(cell.x) * 2u, cell.x >= 0),
        select(u32(-cell.y) * 2u + 1u, u32(cell.y) * 2u, cell.y >= 0),
        phase_bits
    );
    return nm_hash_to_unorm(nm_pcg3d(folded).x);
}

fn snow_noise(coord : vec2<f32>, time : f32, speed : f32, seed : vec3<f32>) -> f32 {
    let phase : f32 = fract(time);
    let angle : f32 = phase * TAU;
    let z_base : f32 = cos(angle) * speed;
    let base_cell : vec2<i32> = vec2<i32>(coord + seed.xy);
    let base_value : f32 = snow_hash(base_cell, bitcast<u32>(z_base + seed.z));

    if (speed == 0.0 || phase == 0.0) {
        return base_value;
    }

    let time_seed : vec3<f32> = seed + TIME_SEED_OFFSETS;
    let time_cell : vec2<i32> = vec2<i32>(coord + time_seed.xy);
    let time_value : f32 = snow_hash(time_cell, bitcast<u32>(1.0 + time_seed.z));
    let scaled_time : f32 = periodic_value(phase, time_value) * speed;
    let periodic : f32 = periodic_value(scaled_time, base_value);
    return clamp(periodic, 0.0, 1.0);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
    let width : u32 = max(as_u32(params.width), 1u);
    let height : u32 = max(as_u32(params.height), 1u);
    if (gid.x >= width || gid.y >= height) {
        return;
    }

    let alpha : f32 = clamp(params.alpha, 0.0, 1.0);
    let base_index : u32 = (gid.y * width + gid.x) * CHANNEL_COUNT;
    let coords : vec2<i32> = vec2<i32>(i32(gid.x), i32(gid.y));
    let texel : vec4<f32> = textureLoad(inputTex, coords, 0);

    if (alpha == 0.0) {
        write_pixel(base_index, texel.xyz, texel.w);
        return;
    }

    let coord : vec2<f32> = vec2<f32>(f32(gid.x) + 0.5 + params.tileOffset.x, f32(gid.y) + 0.5 + params.tileOffset.y);
    let time : f32 = select(params.time, 0.0, params.pause > 0.5);
    let speed : f32 = 100.0;

    let static_value : f32 = snow_noise(coord, time, speed, STATIC_SEED);
    let limiter_value : f32 = snow_noise(coord, time, speed, LIMITER_SEED);
    let d : f32 = max(params.density * 0.01, 0.0001);
    let exponent : f32 = (1.0 - d) / d;
    let limiter_mask : f32 = pow(min(limiter_value, 0.99), exponent) * alpha;

    let static_color : vec3<f32> = vec3<f32>(static_value);
    let mixed_rgb : vec3<f32> = mix(texel.xyz, static_color, vec3<f32>(limiter_mask));

    write_pixel(base_index, mixed_rgb, texel.w);
}
