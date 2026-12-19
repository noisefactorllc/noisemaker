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

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var film: vec2f = rot(p, -0.42);
    var pulp: f32 = fbm(film * vec2f(1.7, 18.0));
    var sheet: vec4f = vec4f(0.12 + 0.08 * pulp, 0.42, 0.31, 0.68);
    for (var i: i32 = 0; i < 6; i++) {
        var j: f32 = f32(i);
        var q: vec2f = rot(film, 0.297 * sin(3.8 * j) + 0.63 * cos(1.33 * j));
        var a: f32 = 0.81 * drive * sin(t + j) + 2.45 * j;
        var y: f32 = q.y + (j - 2.51) * 0.39 + 0.26 * sin(q.x * 1.79 + a);
        var roll: f32 = q.x * (1.73 + 0.5 * cos(j)) + a + 0.26 * sin(3.4 * q.x);
        var span: f32 = 0.134 + 0.216 * shape;
        var w: f32 = span * sqrt(0.081 + cos(roll) * cos(roll));
        var u: f32 = clamp(y / w, -1.0, 1.0);
        var fray: f32 = bell((abs(y) - w - 0.036 * (0.91 + sin(5.64 * q.x + j))) * 97.0);
        var lip: f32 = bell((abs(u) - 0.85) * 8.5);
        var vein: f32 = noise2(vec2f(1.9 * q.x, 18.0 * u));
        var face: f32 = u * sin(roll) * cos(roll) * 0.205;
        var h: f32 = 0.435 + 0.194 * sin(j * 3.93 + 0.48) + 0.087 * cos(q.x * 2.4 + j);
        h += face + 0.059 * sqrt(max(0.0, 1.0 - u * u)) + 0.08 * cos(roll) * u * u + 0.045 * lip + 0.018 * vein;
        var m: f32 = max(0.41 * fray, 1.0 - smoothstep(w - 0.013, w + 0.009, abs(y))) * smoothstep(0.0, 0.041, h - sheet.x);
        sheet = mix(sheet, vec4f(h, 0.61 + 0.11 * lip + 0.13 * vein, 0.47 + sin(roll) * 0.37, 0.46), m);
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
    var track: f32 = t + 0.645;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 1.512) * drive;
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
