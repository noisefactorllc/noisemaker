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

fn hash21(id: vec2i) -> f32 {
    var x: u32 = u32(id.x) * 1597334677u + u32(id.y) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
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

fn pattern(p: vec2f, t: f32) -> vec3f {
    var q: vec2f = rot(p, 0.16) * vec2f(2.6, 2.04);
    q += vec2f(0.27 * cos(q.y * 1.26) + travelAmount() * 0.31 * sin(q.y + t), travelAmount() * 0.19 * cos(2.0 * t + 0.96 * q.x));
    var w: f32 = px() * 2.6;
    var col: vec3f = vec3f(0.013, 0.054, 0.069);
    for (var i: i32 = 0; i < 2; i++) {
        var row: f32 = floor(q.y) - 1.0 + f32(i);
        var cx: f32 = q.x + row * 0.5;
        var seed: f32 = hash21(vec2i(floor(vec2f(floor(cx), row))));
        var swish: f32 = sin(1.33 * floor(cx) + 0.45 * row + 2.0 * t + seed + 1.26 * sin(t - 0.57 * row));
        var u: vec2f = vec2f(cell(cx - 0.5), q.y - row - 0.69);
        var x: f32 = u.x + 0.11 * travelAmount() * swish * u.y;
        var shaft: f32 = u.y - abs(x) * (0.42 + 0.55 * u.y) - 1.31 * x * x;
        var comb: f32 = pulse(90.0 * shaft + 3.0 * seed + 0.34 * sin(37.0 * x));
        var barbs: f32 = mix(comb, 0.51, smoothstep(0.21, 0.52, abs(x)) * 0.83);
        var d: f32 = max(length(vec2f(1.85 * x, u.y * 1.46)) - 0.965 + 0.062 * barbs, abs(u.x) - 0.49);
        var r: f32 = length(vec2f(1.08 * x * (1.0 + 0.62 * u.y), u.y * 0.86 - 0.06)) / (0.66 + 0.56 * shape);
        var glint: f32 = pulse(6.6 * x + 2.8 * seed + 2.8 * travelAmount() * swish + row);
        var vane: vec3f = mix(vec3f(0.033, 0.22, 0.18), vec3f(0.39, 0.66, 0.19), glint);
        vane *= (0.47 + 0.69 * barbs) * (1.0 - relief * smoothstep(0.4, 1.0, u.y));
        vane += vec3f(0.69, 0.59, 0.37) * bell(x * 113.0);
        var eye: vec3f = mix(vec3f(0.031, 0.075, 0.20), vec3f(0.049, 0.44, 0.76), smoothstep(0.128, 0.142, r + 0.094 * bell(x * 20.0) * smoothstep(-0.06, 0.07, u.y)));
        eye = mix(eye, vec3f(0.71, 0.42, 0.145), smoothstep(0.209, 0.226, r));
        eye = mix(eye, vec3f(0.028, 0.66, 0.52), smoothstep(0.304, 0.325, r));
        eye *= 0.5 + 0.35 * barbs + 0.4 * glint;
        eye += vec3f(0.14, 0.56, 0.43) * bell((r - 0.136) * 88.0) * glint;
        eye += relief * vec3f(0.65, 0.75, 0.43) * glint * (0.51 * bell((r - 0.291) * 95.0) + 0.31 * bell((r - 0.179) * 80.0));
        vane = mix(vane, eye, aa(r - 0.369, w * 2.0));
        col *= 1.0 - relief * 0.83 * bell(11.0 * d);
        col = mix(col, vane, aa(d, w));
    }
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
