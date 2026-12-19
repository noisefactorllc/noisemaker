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
    var grit: f32 = fbm(p * 11.0);
    var h: f32 = 0.065 + 0.13 * grit;
    var a: f32 = 0.27;
    var dye: f32 = 0.2;
    for (var i: i32 = 0; i < 4; i++) {
        var j: f32 = f32(i);
        var c: vec2f = vec2f(-1.23, 0.67);
        if (i == 1) { c = vec2f(1.32, -0.46); }
        if (i == 2) { c = vec2f(-1.17, -0.78); }
        if (i == 3) { c = vec2f(0.08, 0.13); }
        var q: vec2f = rot(p - c, j * 2.21);
        q.y *= 1.12 + 0.16 * cos(2.1 * j);
        var r: f32 = length(q) / (0.68 + 0.122 * j);
        var ang: f32 = atan2(q.y, q.x + 0.00001);
        var turn: f32 = ang + (shape * 1.1 + 0.24) * r + 0.101 * drive * sin(t + 4.1 * r + j) + 0.061 * grit;
        var openWave: f32 = drive * sin(t + j - 3.4 * r);
        var contour: f32 = r * (1.0 - 0.069 * openWave) - 0.028 * sin(6.0 * turn + j) - 0.068 * grit;
        var u: f32 = (5.36 + 0.47 * sin(j * 1.72)) * contour + 0.36 * sin(9.0 * turn + 3.2 * r);
        var crown: f32 = smoothstep(0.043, 0.208, r);
        var fold: f32 = fract(u);
        fold -= smoothstep(1.0 - clamp(7.0 * px(), 0.024, 0.29), 1.0, fold);
        fold = mix(grit, fold, crown);
        var lip: f32 = mix(grit, pulse(21.0 * turn + 4.1 * r), crown);
        var fringe: f32 = mix(grit, pulse(59.0 * turn - 2.0 * u), smoothstep(14.0 * px(), 36.0 * px(), r));
        var d: f32 = contour - 0.998 - 0.04 * lip;
        var z: f32 = 0.29 + 0.057 * j + 0.24 * (1.0 - r * r) - (0.23 + 0.047 * openWave) * bell(r * 5.0) + 0.123 * fold + 0.064 * lip + 0.018 * fringe;
        var k: f32 = smoothstep(-0.018, 0.016, -d) * smoothstep(-0.012, 0.012, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.24 + 0.42 * fold + 0.15 * lip + 0.05 * fringe, k);
        dye = mix(dye, 0.2 + 0.4 * r + 0.25 * fold, k);
    }
    return vec4f(h, a, dye, 0.32 + 0.37 * grit);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 1.3545;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 3.024) * drive;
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
