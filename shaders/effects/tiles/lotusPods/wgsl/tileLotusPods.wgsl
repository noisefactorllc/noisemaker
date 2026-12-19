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

fn wrap2(p: vec2f) -> vec2f {
    return fract(p + vec2f(0.5)) - vec2f(0.5);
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

fn honey(q: vec2f) -> vec4f {
    var v: vec2f = q * vec2f(1.0, 0.57735027);
    var a: vec2f = wrap2(v) * vec2f(1.0, 1.73205081);
    var b: vec2f = wrap2(v - vec2f(0.5)) * vec2f(1.0, 1.73205081);
    var u: vec2f = a;
    if (dot(b, b) < dot(a, a)) {
        u = b;
    }
    return vec4f(u, floor((q - u) * vec2f(2.0, 1.15470054) + vec2f(0.5)));
}
fn hexRad(v: vec2f) -> f32 {
    return max(abs(v.x), dot(abs(v), vec2f(0.5, 0.8660254)));
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var q: vec2f = rot(p, 0.18) * 1.54 + travelAmount() * vec2f(0.0, 0.26);
    var h: vec4f = honey(q);
    var seed: f32 = hash21(vec2i(floor(h.zw)));
    var bob: f32 = travelAmount() * sin(2.0 * t + 4.0 * seed + h.z + 1.48 * sin(t + h.w - h.z));
    var u: vec2f = rot(h.xy, seed * 5.0 + 0.61 * bob);
    var r: f32 = length(u) * (1.0 + 0.038 * cos(7.0 * angleOf(u)) + 0.041 * bob);
    var f: vec4f = honey(u * (5.41 + 0.15 * bob));
    var bean: f32 = hash21(vec2i(floor(f.zw + 4.0 * h.zw)));
    var hole: f32 = length(f.xy);
    var cap: f32 = 0.096 + 0.184 * shape + 0.054 * bean + 0.025 * travelAmount() * cos(t * 3.0 + bean * 6.0 - 1.66 * bob);
    var spokes: f32 = pulse(12.0 * angleOf(u) + 0.18 * noise2(u * 41.0));
    var raised: f32 = smoothstep(0.29, 0.446, r);
    var col: vec3f = mix(vec3f(0.75, 0.81, 0.26), vec3f(0.14, 0.33, 0.105), raised);
    col *= 0.59 + 0.22 * noise2(q * 58.0) + 0.43 * h.y + 0.20 * seed + 0.082 * spokes;
    var pit: vec3f = vec3f(0.034, 0.067, 0.049) + relief * vec3f(0.55, 0.64, 0.15) * bell((hole - 0.375) * 30.0);
    var fruit: vec3f = mix(vec3f(0.20, 0.29, 0.037), vec3f(0.68, 0.49, 0.19), bean);
    fruit += relief * vec3f(0.94, 0.89, 0.56) * bell(length(f.xy + vec2f(-0.042, 0.092)) * 19.0);
    pit = mix(pit, fruit, aa(hole - cap, px() * 7.0));
    pit *= 0.93 + 0.37 * f.y;
    col = mix(col, pit, aa(hole - 0.36, px() * 8.0) * aa(length(u - f.xy * 0.18) - 0.34, 0.006));
    col += relief * vec3f(0.55, 0.71, 0.33) * bell((r - 0.368) * 81.0) * (h.y + 0.5);
    col += vec3f(0.57, 0.71, 0.11) * relief * bell((r - 0.415) * 88.0) * (0.46 + 0.32 * spokes);
    var water: vec3f = vec3f(0.018, 0.12, 0.13) * (0.61 + noise2(q * 10.0));
    col = mix(col, col * vec3f(0.19, 0.86, 1.07), 0.71 * pulse(q.y * 1.89 + q.x + travelAmount() * cos(t)));
    water += vec3f(0.14, 0.33, 0.26) * bell((r - 0.476) * 115.0);
    return mix(water, col, aa(r - 0.444, px() * 1.5));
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
