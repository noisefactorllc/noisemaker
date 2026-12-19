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
    var q: vec2f = rot(p, 0.24) * 2.16 + travelAmount() * vec2f(0.0, 0.28);
    var h: vec4f = honey(q);
    var seed: f32 = hash21(vec2i(floor(h.zw)));
    var wave: f32 = sin(t * 2.0 + h.z * 0.78 + h.w * 1.2 + 1.09 * cos(t - 1.35 * h.w + seed * 4.0));
    var u: vec2f = rot(h.xy, seed * 2.4 + travelAmount() * (wave * 0.24 + sin(t + seed * 4.0) * 0.46));
    var w: f32 = px() * 1.8;
    var r: f32 = length(u);
    var a: f32 = angleOf(u);
    var spokes: f32 = 6.0 + floor(seed * 4.0);
    var rib: f32 = a * spokes;
    var lens: f32 = 0.056 + shape * 0.164 + 0.033 * travelAmount() * wave;
    var poreRing: f32 = floor((r - lens) * 25.0);
    var theta: f32 = a * spokes * (3.0 + max(0.0, poreRing)) / TAU;
    var pore: vec2f = vec2f(cell(theta + 0.5 * poreRing), cell((r - lens) * 25.0 - 0.5));
    var hole: f32 = aa(length(pore) - 0.314 - 0.117 * travelAmount() * sin(t - 0.96 * poreRing + wave), w * 24.0);
    var spoke: f32 = bell(sin(rib) * 13.0);
    var halo: f32 = bell((r - 0.46) * 80.0);
    var shore: f32 = aa(r - 0.457, w);
    var shell: f32 = (0.24 + 0.44 * pulse(rib) + 0.18 * spoke) * (1.0 - 0.73 * hole);
    var seal: f32 = 0.18 + 0.28 * pulse(rib) * smoothstep(0.0, lens, r) + 0.5 * bell(95.0 * (r - lens));
    var light: f32 = 0.5 + travelAmount() * 0.39 * sin(q.y * 2.2 + q.x - 3.0 * t);
    var inner: f32 = r / lens;
    var jewel: f32 = 0.52 * bell((inner - 0.57) * 19.0) * pulse(2.0 * rib) + 0.61 * bell(17.0 * inner);
    var star: f32 = smoothstep(0.24, 0.33, inner - 0.39 * pow(pulse(rib), 6.0));
    var s: f32 = mix((seal + jewel) * star, shell, smoothstep(lens, lens + 0.014, r));
    s += 0.48 * bell((r - 0.424) * 160.0) + halo * (0.59 + 0.45 * pulse(10.0 * rib)) + 0.6 * bell((r - lens) * 155.0);
    var dye: vec3f = mix(vec3f(0.39, 0.72, 0.97), vec3f(1.0, 0.69, 0.36), smoothstep(0.16, 1.1, seed + 0.22 * cos(rib)));
    var col: vec3f = vec3f(0.009, 0.047, 0.078) + dye * (0.05 * halo + 0.03 * noise2(q * 41.0));
    dye = mix(dye, vec3f(0.74, 0.83, 1.0), 0.37 * pulse(rib + 0.71) * pulse(q.y * 0.53 + q.x));
    col += dye * s * shore * (0.57 + light * 0.73);
    col += relief * vec3f(0.74, 0.93, 1.0) * shore * (0.33 * pulse(2.0 * a + travelAmount() * wave * 2.0) * s * s + 0.37 * spoke * halo);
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
