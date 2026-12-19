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

fn seg(p: vec2f, a: vec2f, b: vec2f) -> f32 {
    var d: vec2f = b - a;
    return length(p - a - d * clamp(dot(p - a, d) / max(0.0000001, dot(d, d)), 0.0, 1.0));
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
    var w: vec2f = p + vec2f(0.059 * cos(p.y * 3.6), 0.058 * sin(p.x * 3.2));
    var crest: f32 = noise2(w * 1.63 + vec2f(8.0, 1.0));
    var base: f32 = 0.129 + 0.404 * smoothstep(0.18, 0.86, crest);
    var u: vec2f = w * (4.683 - 0.395 * crest);
    var high: f32 = base;
    var dye: f32 = 0.14 + 0.19 * crest;
    var albedo: f32 = 0.21 + 0.33 * crest;
    for (var i: i32 = 0; i < 9; i++) {
        var k: f32 = f32(i);
        var id: vec2f = floor(u) + vec2f(k - 3.0 * floor(k / 3.0) - 1.0, floor(k / 3.0) - 1.0);
        var rng: f32 = hash21(latticeCell(id));
        var origin: vec2f = id + vec2f(rng, hash21(latticeCell(id + vec2f(31.0)))) * 0.75 + vec2f(0.125);
        var q: vec2f = rot(u - origin, rng * 3.6 + 0.27 * drive * sin(t + 8.0 * rng));
        var len: f32 = 0.191 + 0.359 * rng;
        var rad: f32 = 0.162 + 0.162 * rng;
        var d: f32 = seg(q, vec2f(0.0, -0.086), vec2f(0.0, len));
        var ring: f32 = length((q - vec2f(0.0, len)) * vec2f(1.0, 1.36)) / rad;
        var endcap: f32 = bell(4.7 * (ring - 0.791));
        var cavity: f32 = 1.0 - smoothstep(0.17 + 0.36 * shape, 0.35 + 0.36 * shape, ring);
        var span: f32 = smoothstep(-0.248, len, q.y);
        var barrel: f32 = bell(1.64 * d / rad);
        var ash: f32 = bell(15.0 * (q.y + 0.047));
        var z: f32 = base + 0.017 + span * (0.131 * rng + 0.064) + 0.042 * endcap - 0.079 * cavity + 0.071 * barrel * (1.0 - span) + 0.026 * ash;
        var mask: f32 = smoothstep(-0.03 - 1.6 * px(), 0.044 + 1.7 * px(), rad - d) * smoothstep(0.0, 0.026, z - high);
        high = mix(high, z, mask);
        dye = mix(dye, 0.32 + rng * 0.49, mask);
        albedo = mix(albedo, 0.437 + 0.15 * endcap - 0.28 * cavity + 0.17 * barrel + 0.14 * span, mask);
    }
    return vec4f(high, albedo, dye, 0.64 - 0.23 * dye);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 0.0645;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 3.672) * drive;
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
