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
    var moss: f32 = fbm(p * 4.3);
    var curl: f32 = length(rot(p - vec2f(0.92, -0.56), 0.58) * vec2f(1.4, 1.0));
    var mesh: f32 = bell(9.85 * cell(curl * 2.73 + 1.35 * moss + 0.2 * drive * sin(t + p.x)));
    var sheet: vec4f = vec4f(0.09 + 0.101 * moss + 0.088 * mesh, 0.29 + 0.119 * mesh, 0.16, 0.6);
    for (var i: i32 = 0; i < 7; i++) {
        var j: f32 = f32(i);
        var theta: f32 = 2.4 * j;
        var pivotF: vec2f = vec2f(1.23 * cos(theta), sin(theta)) * (1.0 - j / 8.0);
        var q: vec2f = rot(p - pivotF, 0.51 * theta + 0.2 * drive * cos(t + j));
        q.y *= 1.12 + 0.77 * pulse(theta);
        var a: f32 = atan2(q.y, q.x + 0.00001);
        var radius: f32 = 0.72 + 0.287 * cos(1.51 * j) + 0.065 * sin(3.0 * a + theta + drive * sin(t));
        var u: f32 = length(q) - radius;
        var countF: f32 = 17.0 + floor(6.0 * pulse(1.51 * j));
        var v: f32 = cell(a * countF / TAU + j + 0.84 * drive * sin(t + j)) * radius * TAU / countF;
        var w: f32 = 0.042 + 0.097 * shape + 0.008 * moss + 0.011 * cos(a * 5.0 + theta);
        var d: f32 = smin(abs(u) - 0.036, length(vec2f(u, v)) - w, 0.026);
        var h: f32 = 0.21 + 0.066 * j + 0.164 * sin(a + 3.6 * j);
        h += 0.12 * sqrt(max(0.0, -d / w));
        var aa: f32 = max(1.57 * px(), 0.005);
        var mask: f32 = (1.0 - smoothstep(-aa, aa, d)) * smoothstep(0.0, 0.035, h - sheet.x);
        sheet = mix(sheet, vec4f(h, 0.551 + 0.144 * cos(a * 3.0) + 0.169 * sin(a + 3.6 * j), 0.51 + 0.37 * sin(a + j), 0.31), mask);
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
    var track: f32 = t + 4.3215;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 1.728) * drive;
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
