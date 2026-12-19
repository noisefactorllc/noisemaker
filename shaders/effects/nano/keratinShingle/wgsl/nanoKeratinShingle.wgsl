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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, -0.39);
    var bend: f32 = 0.217 * drive * cos(t + q.x * 0.97);
    var v: f32 = q.y + 0.17 * sin(q.x * 1.9 + bend) + bend;
    var grime: f32 = fbm(vec2f(4.61 * q.x, 14.4 * v));
    var radius: f32 = 0.594 + 0.057 * cos(1.6 * q.x);
    var side: f32 = clamp(v / radius, -1.0, 1.0);
    var dome: f32 = sqrt(max(0.0, 1.0 - side * side));
    var u: f32 = q.x * 2.94 + 0.47 * dome + 0.24 * side;
    var scaleWave: f32 = 0.179 * cos(6.13 * side + 3.6 * u);
    var buckle: f32 = noise2(vec2f(2.1 * u, 5.2 * side));
    var lip: f32 = fract(u + scaleWave + 0.37 * buckle + 0.022 * grime);
    var lift: f32 = 0.053 + 0.113 * shape + 0.036 * drive * sin(t + u);
    var fissure: f32 = bell(cell(6.9 * side + 0.278 * sin(8.17 * q.x + side) + 0.41 * grime) * 9.54);
    var surface: f32 = 0.27 + 0.468 * dome + lift * lip - 0.028 * fissure * lip;
    surface += 0.051 * bell(11.2 * (lip - 0.885)) + 0.061 * grime - 0.045 * bell(7.0 * lip);
    var k: f32 = 1.0 - smoothstep(radius - 0.007, radius + 0.016, abs(v));
    var below: f32 = 0.12 + 0.097 * grime + 0.051 * cos(13.0 * v - 8.41 * q.x + 1.6 * grime);
    var tone: f32 = 0.299 + 0.117 * lip + 0.233 * grime + 0.217 * dome;
    return vec4f(mix(below, surface, k), mix(0.43, tone, k), 0.21 + 0.56 * lip, 0.62);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 2.1285;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 1.08) * drive;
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
