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

fn box2(p: vec2f, b: vec2f) -> f32 {
    var q: vec2f = abs(p) - b;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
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
    var s: f32 = 0.31 + 0.405 * shape + 0.083 * travelAmount() * sin(t - 0.54 * p.x + 0.61 * sin(2.0 * t + 0.71 * p.y));
    var v: vec2f = 3.24 * p + travelAmount() * vec2f(0.27, 0.0);
    var uv: vec2f = vec2f(v.x + v.y * s, v.y - v.x * s) / (1.0 + s * s);
    var q: vec2f = wrap2(uv);
    var large: vec2f = vec2f(q.x - s * q.y, q.x * s + q.y);
    var b: vec2f = wrap2(uv - vec2f(0.5));
    var small: vec2f = vec2f(b.x - s * b.y, b.x * s + b.y);
    var a: f32 = box2(large, vec2f(0.5));
    if (a > 0.0) {
        for (var i: i32 = 0; i < 4; i++) {
            var u: vec2f = q - vec2f(cos(f32(i) * PI * 0.5), sin(f32(i) * PI * 0.5));
            var alt: vec2f = vec2f(u.x - s * u.y, u.y + s * u.x);
            var test: f32 = box2(alt, vec2f(0.5));
            if (test < a) { a = test; large = alt; }
        }
    }
    var d: f32 = box2(small, vec2f(0.5 * s));
    var local: vec2f = large;
    var side: f32 = 1.0;
    var dye: vec3f = vec3f(0.09, 0.48, 0.4);
    if (d < a) {
        local = small / s;
        side = s;
        dye = vec3f(0.94, 0.29, 0.07);
    }
    var rim: f32 = min(a, d);
    var w: f32 = px() * 3.24;
    var localWidth: f32 = w / side;
    var resolved: f32 = 1.0 - smoothstep(0.009, 0.054, localWidth);
    var fall: f32 = pulse(3.0 * t + dot(v - local * side, vec2f(1.17, 1.93)));
    var u: f32 = 0.205 + 0.098 * travelAmount() * fall;
    var disc: f32 = length(local) - u;
    var ray: f32 = angleOf(local);
    var bead: f32 = abs(length(local) - 0.385) - 0.031 * cos(12.0 * ray + t);
    var col: vec3f = dye * (0.84 + 0.13 * sin(7.4 * local.y + t)) + vec3f(0.12, 0.114, 0.105) * mix(0.5, noise2(v * 59.0), resolved);
    col *= 1.0 - relief * 0.62 * bell(35.0 * (rim + 0.031)) - 0.38 * aa(disc, localWidth) + 0.27 * bell(29.0 * (disc + 0.043));
    col += vec3f(1.0, 0.86, 0.56) * (0.77 * bell(disc / max(0.01351, localWidth)) * min(1.0, 0.01351 / localWidth) + 0.69 * resolved * bell(93.0 * bead) + 0.43 * bell(76.0 * (rim + 0.052)));
    return mix(vec3f(0.067, 0.039, 0.027), col, aa(rim + 0.013, w));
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
