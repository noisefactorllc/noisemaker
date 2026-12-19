@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> phase: f32;
@group(0) @binding(2) var<uniform> motion: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> width: f32;
@group(0) @binding(5) var<uniform> swirl: f32;
@group(0) @binding(6) var<uniform> dyeDecay: f32;
@group(0) @binding(7) var<uniform> inputDye: f32;
@group(0) @binding(8) var<uniform> resetState: u32;
@group(0) @binding(9) var<uniform> seed: i32;
@group(0) @binding(10) var velocityTex: texture_2d<f32>;
@group(0) @binding(11) var dyeTex: texture_2d<f32>;
@group(0) @binding(12) var predictionTex: texture_2d<f32>;
@group(0) @binding(13) var forceSampler: sampler;
@group(0) @binding(14) var forceTex: texture_2d<f32>;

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

// Reconstruct the collocated transport velocity from the staggered faces.
// The implicit west and south faces have zero normal velocity.
fn displacement(uv: vec2f) -> vec2f {
    var size: vec2f = vec2f(vec2i(textureDimensions(velocityTex, 0)));
    var p: vec2f = uv * size;
    var x: f32 = flowAt(p - vec2f(0.5, 0.0), size).x;
    var y: f32 = flowAt(p - vec2f(0.0, 0.5), size).y;
    return vec2f(x, y) * min(p, vec2f(1.0)) * motion / size;
}

fn predictedInk(p: vec2f, size: vec2f) -> vec3f {
    var q: vec2f = clamp(p - vec2f(0.5), vec2f(0.0), size - vec2f(1.0));
    var a: vec2i = vec2i(floor(q));
    var b: vec2i = min(a + vec2i(1), vec2i(size) - vec2i(1));
    var f: vec2f = fract(q);
    var first: vec3f = mix(textureLoad(predictionTex, a, 0).rgb, textureLoad(predictionTex, vec2i(b.x, a.y), 0).rgb, f.x);
    var last: vec3f = mix(textureLoad(predictionTex, vec2i(a.x, b.y), 0).rgb, textureLoad(predictionTex, b, 0).rgb, f.x);
    return mix(first, last, f.y);
}

fn roll(q: vec2f, pivot: vec2f, radius: f32, spin: f32) -> vec2f {
    var arm: vec2f = q - pivot;
    var turn: f32 = spin * exp(-dot(arm, arm) / (radius * radius));
    return pivot + rotateFrame(arm, turn);
}

// Start with folded membranes of cobalt, amber and suspended pearl.
// Only the initial concentration is prescribed. Later motion is advection.
fn initialInk(q: vec2f, t: f32) -> vec3f {
    var turn: f32 = 0.42 + 0.91 * swirl;
    var p: vec2f = roll(q, vec2f(-0.338, -0.112), 0.091, 3.7 * turn);
    p = roll(p, vec2f(0.328, 0.132), 0.128, -4.9 * turn);
    p = roll(p, vec2f(-0.157, 0.063 + 0.025 * cos(t)), 0.203, -6.2 * turn);
    p = roll(p, vec2f(0.151, -0.043 + 0.031 * sin(t)), 0.168, 5.7 * turn);
    p = roll(p, vec2f(0.052, 0.125), 0.076, -3.8 * turn);
    p = roll(p, vec2f(-0.034, -0.186), 0.097, 4.3 * turn);
    var ripple: f32 = 0.038 * sin(13.0 * p.x + t) + 0.014 * sin(34.0 * p.x + 16.0 * p.y - t);
    ripple += 0.0036 * sin(89.0 * p.x - 54.0 * p.y + 3.0 * t);
    var r: f32 = (p.y - 0.29 * p.x + ripple) / (0.046 + 0.127 * width);
    var w: f32 = 1.0 - smoothstep(0.308, 0.574, abs(p.x));
    var folds: f32 = 0.47 + 0.53 * cos(15.3 * r + 3.0 * sin(26.0 * p.x + t));
    var curtain: f32 = exp(-0.73 * r * r);
    var thread: f32 = exp(-182.0 * (abs(r) - 1.12) * (abs(r) - 1.12));
    var pigment: f32 = smoothstep(-0.136, 0.148, p.x + 0.132 * r + 0.038 * cos(9.0 * r));
    var fill: f32 = curtain * (0.59 + 0.28 * folds) + 0.28 * thread;
    var pearl: f32 = 0.49 * thread + 0.17 * curtain * folds * folds;
    return w * vec3f(fill * (1.0 - pigment), fill * pigment, pearl);
}

// Bounded MacCormack correction restores thin tendrils lost in the
// bilinear predictor. The donor cell bounds forbid new extrema.
fn transportInk(coord: vec2f, size: vec2f, here: vec3f) -> vec3f {
    var uv: vec2f = coord / size;
    var delta: vec2f = displacement(uv);
    var predicted: vec3f = textureLoad(predictionTex, vec2i(coord), 0).rgb;
    var reversed: vec3f = predictedInk(coord + delta * size, size);
    var corrected: vec3f = predicted + 0.47 * (here - reversed);
    var hi: vec2i = vec2i(size) - vec2i(1);
    var p: vec2i = vec2i(floor(coord - delta * size - vec2f(0.5)));
    var a: vec3f = textureLoad(dyeTex, clamp(p, vec2i(0), hi), 0).rgb;
    var b: vec3f = textureLoad(dyeTex, clamp(p + vec2i(1, 0), vec2i(0), hi), 0).rgb;
    var c: vec3f = textureLoad(dyeTex, clamp(p + vec2i(0, 1), vec2i(0), hi), 0).rgb;
    var d: vec3f = textureLoad(dyeTex, clamp(p + vec2i(1), vec2i(0), hi), 0).rgb;
    return clamp(corrected, min(min(a, b), min(c, d)), max(max(a, b), max(c, d)));
}

fn injection(q: vec2f, t: f32, side: f32) -> vec3f {
    var axis: vec2f = jetAxis(side, t);
    var p: vec2f = nozzleCoord(q - nozzle(side, t), axis);
    var distanceAlong: f32 = p.x / 0.041;
    var r: f32 = p.y / (0.009 + 0.069 * width);
    var r2: f32 = distanceAlong * distanceAlong + r * r;
    if (r2 > 8.0) { return vec3f(0.0); }
    var flow: f32 = exp(-r2) * (0.716 + 0.284 * sin(9.0 * t + 1.8 * side));
    var fine: f32 = 0.5 + 0.5 * sin(7.3 * r + 2.7 * sin(13.0 * t + distanceAlong + side));
    var index: f32 = 0.5 + 0.5 * side;
    var intensity: f32 = (0.038 + 0.196 * fine * fine) * flow;
    return vec3f((1.0 - index) * intensity, index * intensity, 0.115 * flow * fine * fine * fine);
}

fn renderAt(coord: vec2f) -> vec4f {
    var size: vec2f = vec2f(vec2i(textureDimensions(dyeTex, 0)));
    var here: vec4f = textureLoad(dyeTex, vec2i(coord), 0);
    var t: f32 = cycle();
    var q: vec2f = rotateFrame((coord - 0.5 * size) / min(size.x, size.y), -rotation * PI / 180.0);
    var dye: vec3f = vec3f(0.0);
    if ((resetState != 0u) || here.a < 0.5) {
        dye = initialInk(q, t);
    } else {
        if (motion <= 0.0) { return here; }
        dye = transportInk(coord, size, here.rgb) * mix(1.0, dyeDecay * 0.01, motion);
    }
    var source: vec3f = injection(q, t, -1.0) + injection(q, t, 1.0);
    if (inputDye > 0.0) {
        var feed: vec3f = textureSampleLevel(forceTex, forceSampler, coord / size, 0.0).rgb;
        source += inputDye * 0.031 * feed.brg;
    }
    dye += source * motion * (vec3f(1.0) - dye);
    return vec4f(clamp(dye, vec3f(0.0), vec3f(1.0)), 1.0);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
