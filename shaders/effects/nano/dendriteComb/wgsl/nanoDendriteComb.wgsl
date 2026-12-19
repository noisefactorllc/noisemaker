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

fn smin(a: f32, b: f32, k: f32) -> f32 {
    var h: f32 = clamp(0.5 + 0.5 * (b - a) / max(k, 0.00001), 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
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
    var q: vec2f = rot(p, -0.59);
    var n: f32 = noise2(q * 13.78);
    q.y += 0.173 * sin(q.x * 2.61 + 0.54 * drive * cos(t));
    var shaft: f32 = abs(q.y) - 0.116 + 0.023 * cos(2.93 * q.x);
    var d: f32 = shaft;
    var crest: f32 = 0.307 + 0.226 * bell(q.y * 6.25);
    var wing: f32 = 0.0;
    for (var i: i32 = -1; i < 2; i++) {
        var side: f32 = sign(q.y);
        var y: f32 = abs(q.y);
        var arc: f32 = q.x - y * 0.71 - 0.141 * y * y;
        var indexF: f32 = floor(arc * 3.77) + f32(i);
        var r: f32 = hash21(latticeCell(vec2f(indexF, side + 3.0)));
        var hinge: f32 = 0.076 * drive * sin(t - indexF * 0.54);
        var x: f32 = arc - (indexF + 0.42) / 3.77 - (r * 0.22 - 0.11 + hinge) * y;
        var endY: f32 = (0.53 + 0.82 * shape) * (0.47 + 0.72 * r);
        var taper: f32 = 1.0 - smoothstep(0.0, endY, y);
        var trunk: f32 = length(vec2f(x, max(y - endY, 0.0))) - 0.023 - 0.073 * taper;
        var tuft: f32 = abs(cell((y - x * 1.12) * 7.19)) / 7.19 - 0.024;
        var branch: f32 = smin(trunk, max(tuft, max(abs(x) + 0.044 - 0.229 * taper, 0.08 - y)), 0.022);
        d = smin(d, branch, 0.031);
        wing = max(wing, (0.144 + 0.129 * r + hinge) * bell(x * 12.2) * taper);
    }
    var h: f32 = crest + wing + 0.075 * sqrt(max(0.0, -d * 9.0)) + 0.047 * n;
    var m: f32 = 1.0 - smoothstep(-0.013, 0.013, d);
    return vec4f(mix(0.129 + 0.093 * noise2(q * vec2f(2.344, 6.173)), h, m), 0.257 + 0.323 * m + 0.137 * n, 0.19 + 0.52 * m - wing, 0.41);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 1.9995;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.808) * drive;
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
