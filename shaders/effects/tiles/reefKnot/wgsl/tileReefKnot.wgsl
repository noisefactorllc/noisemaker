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

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

fn px() -> f32 {
    return 2.0 / (fullResolution.y * zoom);
}

fn rot(p: vec2f, a: f32) -> vec2f {
    return cos(a) * p + sin(a) * vec2f(-p.y, p.x);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(a: f32) -> f32 {
    return 0.5 + 0.5 * cos(a);
}

fn aa(dist: f32, width: f32) -> f32 {
    var w: f32 = max(0.000001, width);
    return 1.0 - smoothstep(-w, w, dist);
}

// A zero motion setting holds the default animation at the selected phase.
fn travelAmount() -> f32 {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

fn braidCord(tint: vec3f, s: f32, w: f32, v: f32, t: f32) -> vec3f {
    var ply: f32 = pulse(9.1 * s + 9.0 * TAU * v - 4.0 * t);
    var cord: vec3f = mix(tint, vec3f(0.061, 0.119, 0.161), aa(abs(abs(s) - 0.68) - 0.079, w));
    cord *= 1.0 - relief * (0.53 * min(1.0, s * s) + 0.274 * ply);
    return cord + relief * vec3f(0.42, 0.456, 0.331) * bell(5.4 * (s + 0.36));
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var w: f32 = px() * 1.298;
    var g: vec2f = rot(p, 0.78539816) * 1.298;
    var stretch: f32 = 0.207 + 0.109 * travelAmount() * sin(2.0 * t + 1.81 * g.x + 0.69 * g.y);
    var reach: f32 = 0.118 * travelAmount() * sin(t - 0.87 * g.x + 1.33 * g.y + 1.03);
    var x: f32 = g.x + reach * cos(TAU * g.y);
    var y: f32 = g.y + reach * sin(TAU * x);
    var warp: f32 = cell(x - stretch * sin(TAU * y));
    var weft: f32 = cell(y + stretch * sin(TAU * x));
    var vx: f32 = TAU * stretch * cos(TAU * y);
    var vy: f32 = TAU * stretch * cos(TAU * x);
    var dx: f32 = warp * inverseSqrt(1.0 + vx * vx);
    var dy: f32 = weft * inverseSqrt(1.0 + vy * vy);
    var radius: f32 = 0.058 + 0.079 * shape;
    var ix: f32 = floor(x - stretch * sin(TAU * y) + 0.5);
    var iy: f32 = floor(y + stretch * sin(TAU * x) + 0.5);
    var over: f32 = 2.0 * fract(0.5 * (ix + iy));
    var dark: vec3f = vec3f(0.061, 0.119, 0.161);
    var cream: vec3f = vec3f(0.989, 0.851, 0.61);
    var first: vec3f = braidCord(vec3f(0.04, 0.589, 0.531), dx / radius, w / radius, y, t);
    var second: vec3f = braidCord(cream, dy / radius, w / radius, x, t);
    var a: f32 = aa(abs(dx) - radius, w);
    var b: f32 = aa(abs(dy) - radius, w);
    var shadowA: f32 = relief * 0.871 * bell(29.0 * (abs(dx) - radius)) * aa(abs(dx) - radius - 0.078, 0.017);
    var shadowB: f32 = relief * 0.871 * bell(29.0 * (abs(dy) - radius)) * aa(abs(dy) - radius - 0.078, 0.017);
    var back: vec3f = mix(dark, vec3f(0.478, 0.151, 0.073), pulse(TAU * x) * pulse(TAU * y));
    // Both cords shade the ground. Only their mutual shadow changes order.
    var ground: vec3f = back * (1.0 - shadowA) * (1.0 - shadowB);
    var above: vec3f = mix(mix(ground, first * (1.0 - shadowB), a), second, b);
    var below: vec3f = mix(mix(ground, second * (1.0 - shadowA), b), first, a);
    return mix(above, below, over);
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
