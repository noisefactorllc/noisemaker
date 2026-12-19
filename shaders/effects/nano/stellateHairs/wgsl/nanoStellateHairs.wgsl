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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var u: vec2f = rot(p, 0.57);
    var veins: f32 = bell(8.0 * cell(u.x * 2.4 + 0.19 * sin(u.y * 4.5)));
    var fine: f32 = fbm(13.0 * p);
    var high: f32 = 0.09 + 0.08 * veins + 0.19 * fine;
    var dye: f32 = 0.19 + 0.1 * veins;
    var albedo: f32 = 0.29 + 0.21 * fine;
    for (var i: i32 = 0; i < 4; i++) {
        var k: f32 = f32(i);
        var c: vec2f = vec2f(-1.39 + 1.05 * k, sin(k * 3.7 + 1.45) * 0.58);
        var q: vec2f = p * 0.82 - c;
        q.y *= 1.108 + 0.194 * cos(k);
        var r: f32 = length(q);
        var arms: f32 = 8.0 + 2.0 * k;
        var a: f32 = atan2(q.y, q.x + 0.00001) + 0.45 * k;
        var torsion: f32 = 0.173 * sin(3.3 * r + k + 0.721 * drive * sin(t)) + 0.085 * sin(2.0 * a);
        var ray: f32 = cell((a + torsion) * arms / TAU) * TAU / arms;
        var b: f32 = a + torsion - ray;
        var span: f32 = 0.834 + 0.223 * sin(3.0 * b + k) + 0.151 * drive * cos(2.0 * b + t);
        var x: f32 = r / span;
        var v: f32 = r * ray;
        var band: f32 = bell(7.4 * cell(12.0 * r + 0.33 * sin(3.0 * b)));
        var width: f32 = 0.0091 + (0.033 + 0.04 * shape + 0.006 * band) * (1.0 - clamp(x, 0.0, 1.0));
        var d: f32 = smin(smax(abs(v) - width, r - span, 0.021), r - 0.181, 0.053);
        var falloff: f32 = 1.0 - smoothstep(0.06, 0.22, r);
        var arbor: f32 = 0.393 + 0.079 * k + 0.093 * sin(3.1 * x) + 0.077 * cos(2.0 * b) * (1.0 - falloff);
        var chord: f32 = sqrt(max(0.0, 1.0 - v * v / (width * width)));
        var boss: f32 = bell((r - 0.136) * 25.0);
        var knob: f32 = bell(r * 12.0);
        var z: f32 = arbor + (0.087 * chord + 0.018 * band) * (1.0 - falloff) + 0.183 * falloff + 0.048 * boss + 0.056 * knob + 0.024 * fine;
        var mask: f32 = smoothstep(-0.005 - 0.56 * px(), 0.013 + 0.77 * px(), -d) * smoothstep(-0.011, 0.021, z - high);
        high = mix(high, z, mask);
        dye = mix(dye, 0.72 + 0.17 * falloff - 0.08 * k, mask);
        albedo = mix(albedo, 0.324 + 0.134 * fine + 0.236 * chord + 0.049 * band + 0.071 * boss + 0.121 * knob, mask);
    }
    return vec4f(high, albedo, dye, 0.42 + 0.33 * fine);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 4.644;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.752) * drive;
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
