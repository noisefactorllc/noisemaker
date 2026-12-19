@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> phase: f32;
@group(0) @binding(2) var<uniform> motion: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> width: f32;
@group(0) @binding(5) var<uniform> swirl: f32;
@group(0) @binding(6) var<uniform> velocityDecay: f32;
@group(0) @binding(7) var<uniform> inputForce: f32;
@group(0) @binding(8) var<uniform> resetState: u32;
@group(0) @binding(9) var<uniform> seed: i32;
@group(0) @binding(10) var velocityTex: texture_2d<f32>;
@group(0) @binding(11) var forceSampler: sampler;
@group(0) @binding(12) var forceTex: texture_2d<f32>;

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

fn cycle() -> f32 {
    var a: f32 = phase + 0.137 * f32(seed - 1);
    if (motion > 0.0) { a += time; }
    return TAU * fract(a);
}

fn rotateFrame(p: vec2f, a: f32) -> vec2f {
    return p * cos(a) + vec2f(-p.y, p.x) * sin(a);
}

// The two nozzles inject on opposite sides of the shear layer.
fn nozzle(side: f32, t: f32) -> vec2f {
    return side * vec2f(0.305 + 0.071 * sin(t - 0.73 * side), 0.086 + 0.109 * sin(2.0 * t + 0.82 * side));
}

fn jetAxis(side: f32, t: f32) -> vec2f {
    return -side * rotateFrame(vec2f(1.0, 0.0), 0.12 + 0.39 * sin(3.0 * t - 0.9 * side));
}

fn nozzleCoord(q: vec2f, axis: vec2f) -> vec2f {
    return vec2f(dot(q, axis), dot(q, vec2f(-axis.y, axis.x)));
}

fn eddy(d: vec2f, radius: f32, spin: f32) -> vec2f {
    var arm: vec2f = d / radius;
    var falloff: f32 = 1.0 / (1.0 + dot(arm, arm));
    return vec2f(-arm.y, arm.x) * (spin * falloff * falloff);
}

fn current(q: vec2f, t: f32) -> vec2f {
    var left: vec2f = vec2f(-0.154, 0.074 + 0.062 * cos(t));
    var right: vec2f = vec2f(0.157, -0.062 - 0.077 * sin(t));
    var drift: vec2f = eddy(q - left, 0.247, 1.3) + eddy(q - right, 0.227, 1.45);
    drift += eddy(q + vec2f(0.31 + 0.12 * sin(t), 0.19), 0.137, -0.87);
    drift += eddy(q - vec2f(0.27 + 0.09 * cos(2.0 * t), 0.22), 0.127, -1.07);
    var slip: vec2f = q + vec2f(0.082 * sin(t - 9.7 * q.y), 0.061 * cos(2.0 * t + 11.1 * q.x));
    drift += 0.074 * vec2f(sin(27.0 * slip.y + 2.0 * t), cos(22.0 * slip.x - t));
    // Paired vortices shepherd each new ribbon into the older wake.
    drift += eddy(q - vec2f(0.103 * sin(2.0 * t), 0.256 * cos(t)), 0.066, -1.07);
    drift += eddy(q + vec2f(0.159 * cos(3.0 * t), 0.167 * sin(t)), 0.078, 0.897);
    drift += 0.106 * vec2f(sin(51.0 * slip.y + 3.0 * t), cos(61.0 * slip.x - 5.0 * t));
    return drift * swirl;
}

fn luminance(uv: vec2f) -> f32 {
    return dot(textureSampleLevel(forceTex, forceSampler, clamp(uv, vec2f(0.0), vec2f(1.0)), 0.0).rgb, vec3f(0.2126, 0.7152, 0.0722));
}

// Surface textures use nearest sampling. Interpolate explicitly so even
// a displacement smaller than half a cell transports the fluid.
fn flowAt(p: vec2f, size: vec2f) -> vec2f {
    var q: vec2f = clamp(p - vec2f(0.5), vec2f(0.0), size - vec2f(1.0));
    var a: vec2i = vec2i(floor(q));
    var b: vec2i = min(a + vec2i(1), vec2i(size) - vec2i(1));
    var f: vec2f = fract(q);
    var first: vec2f = mix(textureLoad(velocityTex, a, 0).xy, textureLoad(velocityTex, vec2i(b.x, a.y), 0).xy, f.x);
    var last: vec2f = mix(textureLoad(velocityTex, vec2i(a.x, b.y), 0).xy, textureLoad(velocityTex, b, 0).xy, f.x);
    return mix(first, last, f.y);
}

fn renderAt(coord: vec2f) -> vec4f {
    var size: vec2f = vec2f(vec2i(textureDimensions(velocityTex, 0)));
    var pixel: vec2f = 1.0 / size;
    var uv: vec2f = coord * pixel;
    var scale: f32 = min(size.x, size.y);
    var here: vec4f = textureLoad(velocityTex, vec2i(coord), 0);
    var start: bool = (resetState != 0u) || here.w < 0.5;
    var t: f32 = cycle();
    var theta: f32 = rotation * PI / 180.0;
    var q: vec2f = rotateFrame((coord - 0.5 * size) / scale, -theta);
    var drift: vec2f = current(q, t);
    var forcing: vec2f = vec2f(0.0);
    var spread: f32 = 0.008 + 0.065 * width;
    for (var i: i32 = 0; i < 2; i++) {
        var side: f32 = f32(2 * i - 1);
        var axis: vec2f = jetAxis(side, t);
        var local: vec2f = nozzleCoord(q - nozzle(side, t), axis) / vec2f(0.107, spread);
        var pulse: f32 = 0.64 + 0.36 * sin(9.0 * t + 1.8 * side);
        forcing += pulse * axis * exp(-dot(local, local));
    }

    // Store east and north face speeds in texels per fixed tick. Interpolate
    // the transverse component at each face before backtracing it.
    var v: vec2f = vec2f(0.0);
    var pressure: f32 = 0.0;
    if (!start) {
        var crossOffset: vec2f = vec2f(0.5, -0.5);
        var east: vec2f = vec2f(here.x, flowAt(coord + crossOffset, size).y);
        var north: vec2f = vec2f(flowAt(coord - crossOffset, size).x, here.y);
        v = vec2f(flowAt(coord - east * motion, size).x,
                 flowAt(coord - north * motion, size).y);
        v *= mix(1.0, velocityDecay * 0.01, motion);
        pressure = here.z * 0.72;
    }

    var impulse: vec2f = 0.000464 * drift + 0.00142 * forcing;
    if (start) { impulse = 0.012 * drift + 0.006 * forcing; }
    v += scale * rotateFrame(impulse, theta) * motion;
    if (inputForce > 0.0) {
        var dx: vec2f = vec2f(pixel.x, 0.0);
        var dy: vec2f = vec2f(0.0, pixel.y);
        var slope: vec2f = vec2f(luminance(uv + dx) - luminance(uv - dx), luminance(uv + dy) - luminance(uv - dy));
        v += vec2f(-slope.y, slope.x) * (0.008 * scale * motion * inputForce);
    }
    var speedLimit: f32 = 0.023 * scale;
    v *= speedLimit / max(speedLimit, length(v));
    if (coord.x + 0.5 >= size.x) { v.x = 0.0; }
    if (coord.y + 0.5 >= size.y) { v.y = 0.0; }
    return vec4f(v, pressure, 1.0);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
