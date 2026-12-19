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
    var q: vec2f = rot(p, 0.75) * vec2f(2.85, 1.65);
    q += 0.086 * sin(q.yx * 4.6 + vec2f(0.3, 0.1)) + travelAmount() * vec2f(0.0, 0.34);
    var h: vec4f = honey(q);
    var seed: f32 = hash21(vec2i(floor(h.zw)));
    var flow: f32 = sin(1.12 * h.w - 0.52 * h.z + 2.0 * t + 1.45 * sin(t - 1.17 * length(h.zw)));
    var u: vec2f = rot(h.xy, 0.44 * (seed - 0.5) + travelAmount() * 0.094 * flow);
    var w: f32 = 2.4 * px();
    var vein: f32 = 0.5 - hexRad(h.xy);
    var halo: f32 = 0.42 + 0.24 * noise2(q * 17.0);
    var col: vec3f = vec3f(0.24, 0.45, 0.18) * (halo + 0.14 * seed) * (0.27 + 0.73 * smoothstep(0.01, 0.045, vein));
    col += vec3f(0.51, 0.74, 0.35) * 0.28 * bell((vein - 0.021) * 130.0);
    var gap: f32 = 0.028 + 0.103 * shape + travelAmount() * 0.068 * flow;
    var bow: f32 = gap * max(0.0, 1.0 - u.y * u.y * 8.4);
    var x: f32 = abs(u.x) - bow - 0.086;
    var g: vec2f = vec2f(x * 6.2, u.y * 2.42);
    var d: f32 = length(g);
    var pore: f32 = length(u * vec2f(1.0 / max(gap, 0.018), 2.75));
    var z: f32 = sqrt(max(0.0, 1.0 - d * d));
    var nx: f32 = g.x * sign(u.x);
    var spec: f32 = max(0.0, 0.50 * g.y + 0.80 * z - 0.32 * nx);
    var dna: f32 = noise2(vec2f(x, u.y) * 24.0);
    var grain: f32 = bell((dna - 0.74) * 10.0);
    var shade: f32 = clamp(0.69 + 0.5 * z + 0.26 * g.y - 0.48 * nx, 0.24, 1.36);
    var bean: vec3f = mix(vec3f(0.023, 0.31, 0.214), vec3f(0.67, 0.84, 0.30), dna);
    bean *= 0.67 + 0.16 * grain + relief * (shade - 0.68);
    bean += relief * (vec3f(0.62, 0.94, 0.75) * pow(spec, 19.0) + vec3f(0.4, 0.45, 0.18) * bell((d - 0.94) * 36.0));
    col *= 1.0 - relief * 0.84 * bell((d - 1.0) * 6.0);
    col = mix(col, bean, aa(d - 1.0, w * 5.0));
    col = mix(col, vec3f(0.009, 0.049, 0.075), aa(pore - 0.91, w * 7.0));
    col += vec3f(0.38, 0.84, 0.61) * relief * bell((pore - 1.04) * 17.0) * 0.49;
    var tint: vec3f = mix(vec3f(0.62, 0.87, 1.21), vec3f(1.12, 1.0, 0.76), pulse(q.x * 0.93 + 0.91 * q.y + travelAmount() * 1.86 * sin(t)));
    return tint * col * (0.92 + travelAmount() * 0.18 * sin(q.x * 2.5 + q.y * 1.1 + t * 2.0));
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
