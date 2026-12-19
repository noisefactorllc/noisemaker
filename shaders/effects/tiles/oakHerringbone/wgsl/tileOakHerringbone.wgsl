const nmExtendedColor: bool = false;

// Linear Display P3 to linear sRGB (D65).
fn nmP3Linear(c: vec3f) -> vec3f {
    return vec3f(dot(c.rg, vec2f(1.22493995, -0.224940095)),
                dot(c.rg, vec2f(-0.042056822, 1.04205693)),
                dot(c, vec3f(-0.019637657, -0.078635984, 1.09827363)));
}

// Keep the authored primaries through the optics, then return signed, encoded sRGB.
fn nmP3ToWorking(c: vec3f) -> vec3f {
    var m: vec3f = abs(c);
    var decoded: vec3f = sign(c) * select(pow((m + vec3f(0.055)) / 1.055, vec3f(2.4)), m / 12.92, m <= vec3f(0.04045));
    var rgb: vec3f = nmP3Linear(decoded);
    m = abs(rgb);
    return sign(rgb) * select(1.055 * pow(m, vec3f(1.0 / 2.4)) - vec3f(0.055), m * 12.92, m <= vec3f(0.0031308));
}

@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> shape: f32;
@group(0) @binding(6) var<uniform> relief: f32;
@group(0) @binding(7) var<uniform> motion: f32;
@group(0) @binding(8) var<uniform> hueRotation: f32;
@group(0) @binding(9) var<uniform> tileOffset: vec2f;

const TAU: f32 = 6.28318530718;

const PI: f32 = 3.14159265359;
fn rot(p: vec2f, a: f32) -> vec2f {
    return cos(a) * p + sin(a) * vec2f(-p.y, p.x);
}

fn hash21(id: vec2i) -> f32 {
    var x: u32 = u32(id.x) * 1597334677u + u32(id.y) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

fn noise2(p: vec2f) -> f32 {
    let a = vec2i(floor(p));
    var f: vec2f = fract(p);
    var u: vec2f = f * f * (vec2f(3.0) - 2.0 * f);
    var b: f32 = mix(hash21(a), hash21(a + vec2i(1, 0)), u.x);
    var c: f32 = mix(hash21(a + vec2i(0, 1)), hash21(a + vec2i(1)), u.x);
    return mix(b, c, u.y);
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(a: f32) -> f32 {
    return 0.5 + 0.5 * cos(a);
}

// A zero motion setting holds the default animation at the selected phase.
fn travelAmount() -> f32 {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var q: vec2f = rot(p, PI * 0.25) * 5.16 + travelAmount() * vec2f(0.0, 0.33);
    var u: vec2f = fract(q);
    var stepId: f32 = floor(fract((floor(q.x) + floor(q.y)) / 8.0) * 8.0);
    var crossways: f32 = step(4.0, stepId);
    var v: vec2f = mix(u, u.yx, crossways) + vec2f(stepId - 4.0 * crossways, 0.0);
    var id: vec2f = floor(q) - mix(vec2f(stepId, 0.0), vec2f(0.0, stepId - 4.0), crossways);
    var seed: f32 = hash21(vec2i(floor(id)));
    var f: vec2f = abs(v - vec2f(2.0, 0.5)) - vec2f(2.0, 0.5);
    var d: f32 = -max(f.x, f.y);
    var planeTilt: f32 = sin(2.0 * t - dot(id, vec2f(0.81, -0.47)) + 1.18 * seed);
    var w: f32 = 0.013 + 0.12 * shape + 0.029 * travelAmount() * (1.0 + planeTilt);
    var wood: vec2f = v * vec2f(0.46, 4.0) + vec2f(64.0 * seed);
    var knot: f32 = length((v - vec2f(0.36 + seed * 2.92, 0.39)) * vec2f(0.49, 1.71));
    var swirl: f32 = noise2(wood) + 0.34 * noise2(wood * 3.4) + 0.63 * bell(3.8 * knot);
    var grain: f32 = pulse(11.0 * wood.y + 15.0 * swirl);
    var col: vec3f = mix(vec3f(0.34, 0.142, 0.073), vec3f(0.91, 0.65, 0.34), seed);
    col *= (0.67 + 0.15 * grain + 0.17 * swirl) * (1.0 - 0.16 * crossways);
    col *= 1.0 - 0.61 * bell(knot * 9.0) * smoothstep(0.41, 0.65, seed);
    col += vec3f(0.71, 0.44, 0.20) * 0.16 * bell((knot - 0.237) * 38.0) * seed;
    var reflection: f32 = pulse(0.54 * q.x - 0.33 * q.y + travelAmount() * (1.94 * sin(t + crossways * 1.31) + 1.42 * planeTilt) + crossways);
    col += vec3f(0.98, 0.84, 0.67) * relief * 0.34 * reflection * reflection * (0.75 + 0.35 * pulse(2.42 * q.x + q.y));
    var lift: f32 = mix(sign(v.y - 0.5), sign(v.x - 2.0), step(f.y, f.x));
    col *= 0.22 + 0.78 * smoothstep(0.0, 0.034, d) + relief * lift * (0.58 + 0.31 * planeTilt) * bell((d - w * 0.5) / w * 2.3);
    return col;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * (position.xy + tileOffset) - fullResolution) / (fullResolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    if (motion == 0.0) { t = TAU * fract(phase); }
    var color: vec3f = pattern(rot(p, -rotation * PI / 180.0), t);
    // Rotate chroma around the neutral axis without changing the grays.
    var axis: vec3f = vec3f(0.57735026919);
    var a: f32 = TAU * (hueRotation / 360.0);
    var shifted: vec3f = color * cos(a) + cross(axis, color) * sin(a) + axis * dot(axis, color) * (1.0 - cos(a));
    if (nmExtendedColor) { return vec4f(nmP3ToWorking(shifted), 1.0); }
    return vec4f(clamp(shifted, vec3f(0.0), vec3f(1.0)), 1.0);
}
