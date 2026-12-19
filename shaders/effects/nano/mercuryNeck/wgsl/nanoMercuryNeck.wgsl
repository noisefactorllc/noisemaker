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

fn smax(a: f32, b: f32, k: f32) -> f32 {
    return -smin(-a, -b, k);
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
    var q: vec2f = rot(p, -0.54);
    var bed: f32 = fbm(q * 4.5);
    var h: f32 = 0.19 + 0.16 * bed;
    var sheen: f32 = 0.0;
    var reflection: f32 = 0.0;
    for (var i: i32 = 0; i < 25; i++) {
        var j: f32 = f32(i);
        var rnd: f32 = hash21(latticeCell(vec2f(j, 35.0)));
        var x: f32 = 0.54 * (j - 2.7);
        var y: f32 = 0.18 * cos(x * 4.2);
        var r: f32 = 0.225 + 0.236 * rnd;
        if (i >= 6) {
            x = 3.65 * (rnd - 0.5);
            y = 2.2 * (hash21(latticeCell(vec2f(j, 72.0))) - 0.5);
            r = 0.04 + 0.115 * pulse(9.0 * j);
        }
        var a: vec2f = q - vec2f(x, y) - 0.155 * drive * vec2f(cos(t + j), 0.58 * sin(2.0 * t + 8.3 * j));
        var ds: f32 = length(a) - r;
        var r2: f32 = r * r;
        var bulk: f32 = r2 - dot(a, a);
        // Rationalize the thin outer film to avoid cancellation off the droplet.
        var smoothing: f32 = 0.021 * r2 * r2;
        var filmZ: f32 = 0.5 * smoothing / (abs(bulk) + sqrt(bulk * bulk + smoothing));
        var cap: f32 = sqrt(max(0.0, bulk) + filmZ);
        var w: f32 = 1.0 - smoothstep(-0.009, 0.008 + px(), ds);
        var contact: f32 = 0.29 + 1.1 * cap - 1.05 * max(0.0, ds);
        var bridge: f32 = 0.016 + 0.44 * shape * (1.0 + 0.55 * drive * sin(t));
        var weight: f32 = smoothstep(-bridge, bridge, contact - h);
        h = smax(h, contact, bridge);
        sheen = mix(sheen, w, weight);
        var coord: vec2f = (a / r) + 0.24 * vec2f(0.54 * sin(t), -1.0);
        var beam: vec2f = rot(coord, -0.58 + 0.16 * drive * cos(t));
        var flash: f32 = bell(beam.x * 6.0) * bell(beam.y * 16.0);
        var u: f32 = length(a) / r;
        var ring: f32 = bell((u - 0.86) * 24.0);
        var stria: f32 = bell((beam.y + 0.14 - 0.49 * beam.x * beam.x) * 54.0);
        reflection = mix(reflection, flash + 0.35 * ring + 0.63 * stria * bell(beam.x * 1.7), weight);
    }
    var film: f32 = pulse(18.0 * h + 3.5 * bed);
    var oxide: f32 = fbm(q * 21.0 + 3.1 * vec2f(h, film) + 0.33 * drive * vec2f(sin(t + 4.6 * h), 0.5 * cos(2.0 * t - 5.8 * film)));
    var tide: f32 = bell((h + 0.04 * oxide - 0.48) * 60.0);
    h += 0.012 * tide - 0.032 * bell((h - 0.425) * 48.0);
    var dust: f32 = smoothstep(0.57, 0.82, oxide);
    return vec4f(h + 0.012 * dust, 0.15 + 0.13 * sheen + 0.11 * film + 1.28 * reflection + 0.27 * tide + 0.17 * dust, 0.24 + 0.5 * film, 0.72 - 0.59 * sheen);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var p: vec2f = rot(q, -rotation * PI / 180.0) / zoom;
    var arrival: f32 = 1.93 * p.x - 1.24 * p.y;
    var localPhase: f32 = t - arrival - 0.58 * cos(t - arrival) + 0.19 * sin(2.0 * (t - arrival));
    var surface: vec4f = specimen(p, localPhase, drive);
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
