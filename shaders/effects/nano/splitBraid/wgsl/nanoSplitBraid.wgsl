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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, 0.238);
    var opening: f32 = smoothstep(-0.94, 0.72, q.x + shape * 1.19 - 0.58);
    q.y += 0.087 * sin(q.x * 1.7 + 0.73 * drive * sin(t));
    var bed: f32 = fbm(q * vec2f(3.2, 9.4));
    var sheet: vec4f = vec4f(0.125 + 0.106 * bed + 0.066 * bell(12.34 * cell(1.62 * q.y + cos(3.01 * q.x) + 0.4 * bed)), 0.377, 0.19, 0.62);
    for (var i: i32 = 0; i < 17; i++) {
        var j: f32 = f32(i);
        var r: f32 = hash21(latticeCell(vec2f(j, 1.0)));
        var rise: f32 = q.x * 3.37 - opening * (r * 4.8 + 0.266 * q.x);
        var a: f32 = TAU * j / 17.0 + rise + 0.89 * drive * sin(t + 2.01 * r);
        var spread: f32 = 0.35 + 0.041 * cos(j * 2.02) + opening * (0.12 + 0.43 * r);
        var y: f32 = q.y + spread * sin(a) + 0.014 * cos(q.x * 13.0 + j);
        var w: f32 = 0.046 + 0.038 * r;
        var u: f32 = clamp(y / w, -1.0, 1.0);
        var h: f32 = 0.421 + 0.223 * cos(a) + 0.045 * r + 0.082 * sqrt(max(0.0, 1.0 - u * u));
        h += 0.007 * pulse(u * 12.1 + 1.51 * bed);
        var mask: f32 = (1.0 - smoothstep(w - 0.012, w + 0.012, abs(y))) * smoothstep(0.0, 0.056, h - sheet.x);
        sheet = mix(sheet, vec4f(h, 0.414 + 0.201 * r + 0.127 * sin(a) + 0.155 * bed, 0.47 + 0.352 * cos(j * 2.397), 0.38), mask);
    }
    return sheet;
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 5.8695;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.864) * drive;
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
