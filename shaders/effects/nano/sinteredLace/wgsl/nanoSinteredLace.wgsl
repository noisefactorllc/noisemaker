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

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var sheet: vec4f = vec4f(0.084, 0.27, 0.37, 0.58);
    for (var k: i32 = 0; k < 2; k++) {
        var layerF: f32 = f32(k);
        var q: vec2f = rot(p, 0.53 + 0.48 * layerF) * (3.9 - 2.5 * layerF);
        q += 0.31 * vec2f(cos(q.y + 1.16 * layerF + 0.67 * drive * sin(t)), sin(1.49 * q.x - 0.41 * drive * cos(t)));
        var warp: f32 = fbm(q * 1.92);
        q += vec2f((warp - 0.5) * 0.34);
        var nearDist: f32 = 3.0;
        var farDist: f32 = 3.0;
        var pore: f32 = 0.0;
        for (var i: i32 = -1; i < 2; i++) {
            for (var j: i32 = -1; j < 2; j++) {
                var id: vec2f = floor(q) + vec2f(f32(i), f32(j));
                var h: f32 = hash21(latticeCell(id));
                var spot: vec2f = vec2f(h, hash21(latticeCell(id - vec2f(16.0)))) * 0.76 + vec2f(0.12);
                var r: f32 = length(q - id - spot);
                farDist = smin(farDist, max(nearDist, r), 0.094);
                nearDist = smin(nearDist, r, 0.124);
                pore += bell(3.1 * r) * h;
            }
        }
        var w: f32 = 0.079 + 0.171 * shape + 0.101 * warp + 0.068 * pulse(q.x * 2.4 + t) * drive;
        var edge: f32 = (farDist - nearDist) / w;
        var cap: f32 = sqrt(max(0.0, 1.0 - edge * edge));
        var h: f32 = 0.186 + 0.279 * layerF + 0.173 * warp + 0.161 * cap - 0.064 * pore + 0.09 * cos(q.x + q.y);
        var m: f32 = 1.0 - smoothstep(0.747, 1.204, edge);
        sheet = mix(sheet, vec4f(h, 0.241 + 0.239 * cap + 0.179 * layerF + 0.121 * warp, 0.25 + 0.53 * layerF - 0.19 * warp, 0.52), m);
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
    var track: f32 = t + 5.418;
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
