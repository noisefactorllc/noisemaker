@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> shape: f32;
@group(0) @binding(6) var<uniform> motion: f32;

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

fn rot(p: vec2f, angleRad: f32) -> vec2f {
    return cos(angleRad) * p + sin(angleRad) * vec2f(-p.y, p.x);
}

fn px() -> f32 {
    return 2.0 / (fullResolution.y * zoom);
}

fn hash21(id: vec2i) -> f32 {
    var x: u32 = u32(id.x) * 1597334677u + u32(id.y) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

fn latticeCell(p: vec2f) -> vec2i {
    return vec2i(floor(p));
}

fn noise2(p: vec2f) -> f32 {
    var a: vec2f = floor(p);
    var f: vec2f = fract(p);
    var u: vec2f = f * f * (vec2f(3.0) - 2.0 * f);
    var b: f32 = mix(hash21(latticeCell(a)), hash21(latticeCell(a + vec2f(1.0, 0.0))), u.x);
    var c: f32 = mix(hash21(latticeCell(a + vec2f(0.0, 1.0))), hash21(latticeCell(a + vec2f(1.0))), u.x);
    return mix(b, c, u.y);
}

fn fbm(p: vec2f) -> f32 {
    var q: vec2f = p;
    var value: f32 = 0.0;
    var weight: f32 = 0.53333333;
    for (var i: i32 = 0; i < 4; i++) {
        value += weight * noise2(q);
        q = vec2f(q.x * 1.79 - q.y * 1.13, q.x * 1.13 + q.y * 1.79) + vec2f(8.4, 4.6);
        weight *= 0.5;
    }
    return value;
}

fn smin(a: f32, b: f32, k: f32) -> f32 {
    var h: f32 = clamp(0.5 + 0.5 * (b - a) / max(k, 0.00001), 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
}

fn bell(x: f32) -> f32 {
    return exp(-x * x);
}

fn pulse(x: f32) -> f32 {
    return 0.5 + 0.5 * cos(x);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, -0.43);
    var moss: f32 = fbm(7.1 * q);
    var creep: f32 = drive * sin(t);
    var hub: vec2f = vec2f(-0.34 + 0.142 * creep, 0.137 * drive * cos(t));
    var v: vec2f = q - hub;
    var mass: f32 = length(v * vec2f(0.93, 1.13)) - (0.144 + 0.206 * shape);
    var stains: f32 = 0.184;
    var below: f32 = 0.123 + 0.093 * moss;
    for (var i: i32 = 0; i < 8; i++) {
        var j: f32 = f32(i);
        var a: f32 = TAU * j / 8.0 + 0.183 * sin(j * 1.84 + 0.58 * creep);
        var u: vec2f = rot(v, a);
        var sag: f32 = 0.27 * sin(2.82 * j + 0.44 * creep) * sin(u.x * 2.53);
        var s: f32 = u.y + sag;
        var widthF: f32 = 0.023 + 0.027 * pulse(j * 1.24);
        var strand: f32 = length(vec2f(min(0.0, u.x), s)) - widthF;
        var stepX: f32 = 0.436 + 0.269 * pulse(j);
        var off: f32 = u.x / stepX + 0.11 * drive * cos(t + j);
        var randomF: f32 = noise2(vec2f(off, j * 7.29));
        var r: f32 = min(0.056 + 0.087 * randomF + 0.089 * shape, 0.40 * stepX);
        var lateral: f32 = abs(s + 0.164 * sin(4.13 * u.x + j)) + max(0.0, 0.227 - u.x);
        below += 0.111 * bell(28.1 * lateral);
        var bead: f32 = length(vec2f(cell(off) * stepX * 0.92, s)) - r;
        var d: f32 = smin(strand, max(bead, 0.246 - u.x), 0.047 + 0.049 * shape);
        mass = smin(mass, d, 0.106);
        stains += 0.27 * bell(d * 11.0) * randomF;
        below += 0.047 * bell(cell(u.y * 1.65 + 0.33 * u.x) * 9.17);
    }
    var aa: f32 = max(0.005, 1.48 * px());
    var mask: f32 = 1.0 - smoothstep(-aa, aa, mass);
    var height: f32 = 0.404 + 0.683 * sqrt(max(0.0, -mass)) + 0.024 * moss;
    return vec4f(mix(below, height, mask), 0.335 + 0.406 * mask + 0.076 * moss, min(0.86, stains), 0.33);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 5.2245;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.752) * drive;
    var surface: vec4f = specimen(p, t, drive);
    var grain: f32 = noise2(p * 87.0) - 0.5;
    var grain2: f32 = noise2(p * 187.0) - 0.5;
    var rough: f32 = surface.w * (grain + 0.52 * grain2);
    surface.x += 0.007 * rough;
    surface.y *= 1.0 + 0.27 * rough;
    return clamp(surface, vec4f(0.0), vec4f(1.0));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
