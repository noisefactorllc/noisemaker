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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var u: vec2f = rot(p, 0.43);
    var grit: f32 = fbm(p * 18.0);
    var h: f32 = 0.053 + 0.13 * grit;
    var a: f32 = 0.17 + 0.15 * grit;
    var dye: f32 = 0.1;
    for (var i: i32 = 0; i < 3; i++) {
        var j: f32 = f32(i);
        var q: vec2f = rot(u, -0.48 + 0.24 * j);
        q.y += 1.33 - 0.82 * j - 0.094 * sin(q.x * 2.4 + j);
        var yy: f32 = abs(q.y);
        var b: f32 = q.x - yy * (0.61 + 0.051 * drive * sin(t + j + q.x)) + 0.05 * sign(q.y) + 0.035 * sin(7.4 * q.x + 2.4 * yy);
        var idx: f32 = floor(6.5 * b + 0.5);
        var rnd: f32 = hash21(latticeCell(vec2f(idx, j * 3.0 + sign(q.y))));
        var phaseB: f32 = drive * sin(t + idx * 0.34 + j);
        var reach: f32 = (0.16 + 1.08 * rnd) * (0.76 + 0.231 * phaseB);
        var localX: f32 = cell(b * 6.5) / 6.5;
        var trunk: f32 = smoothstep(0.022, 0.11, yy);
        var branch: f32 = abs(localX) + 0.033 * yy / reach - 0.034;
        var leaflet: f32 = abs(cell(19.0 * (yy - 0.68 * abs(localX) + 0.007 * grit))) / 19.0;
        var feather: f32 = max(leaflet - 0.0104, abs(localX) + 0.028 * yy / reach - 0.034 - shape * 0.039);
        var dist: f32 = smin(yy - 0.039 - 0.032 * grit, max(yy - reach, smin(branch, feather, 0.007)), 0.023);
        var aa: f32 = max(0.003, 0.97 * px());
        var k: f32 = smoothstep(-aa, aa, -dist);
        var z: f32 = 0.28 + 0.215 * j + 0.063 * mix(grit, rnd, trunk) - 0.13 * yy - 1.98 * dist;
        k *= smoothstep(-0.01, 0.01, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.337 + 0.23 * mix(grit, rnd, trunk) + 0.14 * smoothstep(0.0, 0.04, -dist), k);
        dye = mix(dye, 0.18 + 0.36 * (j * 0.5 + yy), k);
    }
    return vec4f(h, a, dye, 0.48);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 3.4185;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.536) * drive;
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
