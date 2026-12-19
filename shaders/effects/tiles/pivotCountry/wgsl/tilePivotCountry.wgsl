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

fn noise2(p: vec2f) -> f32 {
    let a = vec2i(floor(p));
    var f: vec2f = fract(p);
    var u: vec2f = f * f * (vec2f(3.0) - 2.0 * f);
    var b: f32 = mix(hash21(a), hash21(a + vec2i(1, 0)), u.x);
    var c: f32 = mix(hash21(a + vec2i(0, 1)), hash21(a + vec2i(1)), u.x);
    return mix(b, c, u.y);
}

fn fbm(p: vec2f) -> f32 {
    var q: vec2f = p;
    var value: f32 = 0.0;
    var scale: f32 = 0.5333333;
    for (var i: i32 = 0; i < 4; i++) {
        value += scale * noise2(q);
        q = vec2f(q.x * 1.72 - q.y * 1.13, q.x * 1.13 + q.y * 1.72) + vec2f(8.4, 4.6);
        scale *= 0.5;
    }
    return value;
}

fn seg(p: vec2f, a: vec2f, b: vec2f) -> f32 {
    var d: vec2f = b - a;
    return length(p - a - d * clamp(dot(p - a, d) / max(0.0000001, dot(d, d)), 0.0, 1.0));
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(a: f32) -> f32 {
    return 0.5 + 0.5 * cos(a);
}

fn angleOf(p: vec2f) -> f32 {
    return atan2(p.y, p.x + 0.0000001);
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
    var fieldGrid: vec2f = rot(p, 0.17) * 2.21 + travelAmount() * vec2f(0.39, 0.0);
    var block: vec2f = floor(fieldGrid);
    var n: f32 = 1.0 + step(0.38, hash21(vec2i(floor(block))));
    var q: vec2f = fract(fieldGrid) * n;
    var id: vec2f = block * 2.0 + floor(q);
    var u: vec2f = fract(q) - vec2f(0.5);
    var seed: f32 = hash21(vec2i(floor(id)));
    var key: f32 = hash21(vec2i(floor(id + vec2f(9.0))));
    var r: f32 = length(u);
    var radius: f32 = (0.269 + 0.191 * shape + 0.066 * (key - 0.5)) * (1.0 - 0.63 * travelAmount() * pulse(t - 1.2 * block.x - 1.1 * id.y + seed));
    var a: f32 = angleOf(u) + TAU * seed + travelAmount() * 2.23 * sin(2.0 * t + key * TAU - 4.57 * length(u) + 0.92 * sin(t + 1.6 * block.x));
    var rows: f32 = pulse(92.0 * r - 6.1 * radius);
    var w: f32 = px() * 2.21 * n;
    var dirt: f32 = 0.5 - max(abs(u.x), abs(u.y));
    var crop: f32 = hash21(vec2i(floor((q + block * 2.0) * vec2f(1.0, 2.0))));
    var field: vec3f = mix(vec3f(0.28, 0.24, 0.136), vec3f(0.96, 0.86, 0.56), crop);
    field *= 0.78 + 0.08 * pulse(u.y * 92.0) + 0.099 * noise2(q * 41.0);
    var green: vec3f = mix(vec3f(0.031, 0.191, 0.087), vec3f(0.51, 0.71, 0.21), seed);
    green *= 0.68 + 0.13 * rows + 0.32 * noise2(fieldGrid * 31.0) + 0.21 * fract(a / TAU);
    green = mix(green, field * 0.94, 0.67 * aa(abs(cell(a / TAU - 0.162)) - 0.147 * seed, w * 0.61));
    green = mix(green, field, aa(r - radius * 0.47, w) * smoothstep(0.84, 0.93, key));
    green *= 1.0 - 0.41 * relief * bell((radius - r - 0.023) * 83.0);
    var arm: f32 = seg(u, vec2f(0.0), rot(vec2f(radius, 0.0), angleOf(u) - a));
    green += vec3f(0.84, 0.93, 0.68) * relief * bell(arm * 123.0) * 0.63;
    var col: vec3f = mix(field, green, aa(r - radius, w) * smoothstep(0.13, 0.17, key));
    col = mix(col, vec3f(0.74, 0.59, 0.37), aa(dirt - 0.009, w));
    var cloud: f32 = fbm(fieldGrid * 0.69 + travelAmount() * vec2f(0.41 * sin(t - 1.2 * fieldGrid.y), 0.23 * cos(2.0 * t - 0.72 * fieldGrid.x)));
    return col * (1.0 - 0.41 * relief * smoothstep(0.47, 0.68, cloud));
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
