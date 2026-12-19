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
    var q: vec2f = rot(p, -0.43);
    q.y *= 1.29;
    q *= 0.71;
    var n: f32 = noise2(q * 2.5);
    q += vec2f(0.09 * n, 0.07 * noise2(q * 2.7));
    var ripple: f32 = fbm(q * 7.0 + 0.07 * drive * vec2f(cos(t), sin(t)));
    var h: f32 = 0.21 + 0.055 * n + 0.043 * ripple;
    var peak: f32 = 0.0;
    var gleam: f32 = 0.0;
    for (var j: i32 = -1; j <= 1; j++) {
        for (var i: i32 = -1; i <= 1; i++) {
            var id: vec2f = floor(q * 1.74) + vec2f(f32(i), f32(j));
            var seed: f32 = hash21(latticeCell(id));
            var s: vec2f = q * 1.74 - id - vec2f(0.25 + fract(0.5 * id.y), 0.25);
            var bend: f32 = 0.16 * drive * cos(t + id.x + id.y * 0.4);
            var spike: f32 = 0.23 + 0.62 * shape + 0.18 * seed + bend * 0.69;
            var along: f32 = min(1.0, 0.5 * (s.y + sqrt(s.y * s.y + 0.026)) / spike);
            s.x -= (bend + 0.043) * along * along;
            var widthPx: f32 = 0.43 * (1.0 - along) * (1.0 - 0.76 * along) + 0.018;
            var tip: f32 = s.y - spike * along;
            var radial: f32 = length(vec2f(s.x, tip * 1.65));
            var d: f32 = widthPx - radial;
            var cover: f32 = smoothstep(-0.01 - px(), 0.012 + px(), d);
            var arc: f32 = sqrt(max(0.0, widthPx * widthPx - radial * radial));
            var z: f32 = 0.245 + 0.53 * spike * along + 0.79 * arc;
            var front: f32 = cover * smoothstep(-0.026, 0.024, z - h);
            var spec: f32 = bell((s.x / widthPx + 0.43 - 0.24 * along) * 9.0);
            gleam = mix(gleam, spec + 0.46 * bell((d - 0.013) * 63.0), front);
            peak = mix(peak, along, front);
            h = mix(h, z, front);
        }
    }
    var iridescence: f32 = pulse(0.78 + 16.7 * h + 2.28 * n);
    return vec4f(h, 0.095 + 0.094 * ripple + 0.27 * iridescence + 0.67 * gleam + 0.15 * peak, 0.09 + 0.75 * iridescence, 0.14);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 0.258;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.432) * drive;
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
