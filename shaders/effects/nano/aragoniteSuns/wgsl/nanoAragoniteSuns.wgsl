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

fn bell(x: f32) -> f32 {
    return exp(-x * x);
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
    var q: vec2f = rot(p, 0.28);
    var grit: f32 = fbm(q * 24.0);
    var h: f32 = 0.084 + 0.114 * grit;
    var a: f32 = 0.23;
    var dye: f32 = 0.08;
    for (var i: i32 = 0; i < 6; i++) {
        var j: f32 = f32(i);
        var pos: vec2f = vec2f(1.45 * cos(j * 2.53), 1.06 * sin(j * 2.53));
        if (i == 5) { pos = vec2f(-0.31, -0.17); }
        var v: vec2f = q - pos;
        var r: f32 = length(v);
        r *= 1.0 + 0.105 * drive * cos(t + j + 1.81 * r);
        var phi: f32 = atan2(v.y, v.x + 0.00001);
        var rad: f32 = phi + 0.12 * r * r + 0.047 * drive * sin(t + r * 2.91 + j);
        var fade: f32 = smoothstep(0.066 + 7.0 * px(), 0.387 + 9.0 * px(), r);
        var fiber: f32 = mix(grit, pulse(97.0 * rad + 1.25 * sin(23.0 * rad)), fade);
        var vein: f32 = pulse(31.0 * rad + 0.651 * sin(7.0 * phi + j) + 0.614 * grit);
        var tear: f32 = smoothstep(0.74, 1.0, vein) * smoothstep(0.11, 0.79, r);
        var shell: f32 = pulse(31.0 * r + 0.84 * fade * sin(7.0 * phi) + 0.37 * grit + drive * cos(t));
        var z: f32 = 0.738 + 0.025 * j - 0.456 * r - 0.174 * bell(10.0 * r) - shape * 0.19 * tear;
        z += 0.015 * fiber + 0.022 * shell + 0.015 * grit;
        var k: f32 = smoothstep(-0.02, 0.02, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.293 + 0.216 * fiber + 0.156 * shell + 0.084 * grit + 0.19 * z - 0.21 * tear, k);
        dye = mix(dye, 0.17 + 0.29 * r + 0.08 * j + 0.13 * shell, k);
    }
    return vec4f(h, a, dye, 0.62);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 5.934;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.216) * drive;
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
