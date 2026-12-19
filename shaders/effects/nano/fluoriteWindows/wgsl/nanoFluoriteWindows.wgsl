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

fn box2(p: vec2f, b: vec2f) -> f32 {
    var q: vec2f = abs(p) - b;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
}

fn pulse(x: f32) -> f32 {
    return 0.5 + 0.5 * cos(x);
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var r: vec2f = rot(p, 0.376);
    var grit: f32 = fbm(r * 12.0);
    var h: f32 = 0.056 + 0.199 * grit;
    var a: f32 = 0.21;
    var dye: f32 = 0.32;
    for (var i: i32 = 0; i < 16; i++) {
        var j: f32 = f32(i);
        var f: f32 = fract(j * 0.618034);
        var sizeF: f32 = 0.302 + 0.399 * fract(0.32 * j + 0.703);
        var swing: f32 = drive * sin(t + 2.47 * j);
        var pos: vec2f = vec2f(3.53 * f - 1.83, 0.92 * sin(2.626 * j + 2.46));
        var q: vec2f = rot(r - pos, 0.419 * sin(2.47 * j) + 0.135 * swing) / sizeF;
        q.x -= 0.219 * q.y;
        q.y *= 1.52;
        var side: f32 = max(0.0, max((-q.x - 0.86) / 0.55, (-q.y - 0.86) / 0.772));
        var d: f32 = max(max(-q.x - 1.41, -q.y - 1.632), max(q.x, q.y) - 0.86);
        d = max(d, abs(0.772 * q.x - 0.55 * q.y) - 1.137);
        var cap: f32 = 1.0 - smoothstep(0.0, 0.032, side);
        var inset: f32 = box2(q - vec2f(0.15 * swing, 0.12), vec2f(0.466 + 0.109 * swing));
        var pit: f32 = min(0.35, max(0.0, -inset));
        var stairs: f32 = pulse(51.131 * pit + 0.18 * grit);
        var facet: f32 = 0.154 - 0.817 * shape * pit + 0.017 * stairs - side * 0.56;
        var z: f32 = 0.307 + 0.031 * j + 0.36 * facet + 0.056 * q.x + 0.043 * swing;
        var aa: f32 = max(0.014, 1.01 * px() / sizeF);
        var k: f32 = smoothstep(-aa, aa, -d) * smoothstep(-0.005, 0.005, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.251 + 0.198 * f + 0.21 * facet + 0.076 * grit - 0.391 * pit + 0.246 * cap + 0.097 * q.x, k);
        dye = mix(dye, 0.19 + 0.47 * f + 0.81 * pit, k);
    }
    return vec4f(h, a, dye, 0.46);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 5.289;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 1.296) * drive;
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
