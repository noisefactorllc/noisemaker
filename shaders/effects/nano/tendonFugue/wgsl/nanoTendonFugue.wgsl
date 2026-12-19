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

fn pulse(x: f32) -> f32 {
    return 0.5 + 0.5 * cos(x);
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, -0.52);
    var crawl: f32 = 0.78 * drive * sin(t);
    q.y += 0.194 * cos(2.27 * q.x + crawl) + 0.074 * sin(q.x * 3.7 - crawl);
    var f: f32 = noise2(q * vec2f(4.0, 29.0));
    var sheet: vec4f = vec4f(0.144 + 0.081 * f, 0.41, 0.36, 0.51);
    for (var i: i32 = 0; i < 11; i++) {
        var j: f32 = f32(i);
        var groupId: f32 = floor(j / 3.0);
        var a: f32 = q.x * 3.04 + 0.674 * sin(1.75 * q.x + 0.336 * groupId) + TAU * j / 3.0 + groupId * 1.19 + crawl;
        var y: f32 = q.y - (groupId - 1.63) * 0.71 + 0.08 * sin(2.55 * q.x + groupId);
        var v: f32 = y + (0.132 + 0.233 * shape) * sin(a);
        var d: f32 = v / (0.15 + 0.036 * cos(a + 0.41) + 0.018 * sin(j * 1.313));
        var crown: f32 = sqrt(max(0.0, 1.0 - d * d));
        var band: f32 = pulse(73.0 * q.x + d * 2.2 * cos(a) + 0.38 * f + j * 3.94);
        var h: f32 = 0.397 + 0.218 * cos(a) + 0.134 * crown + 0.019 * band * band;
        h += 0.007 * cos(d * 22.0 + 1.37 * f) + 0.08 * sin(groupId * 2.7 + crawl);
        var mask: f32 = (1.0 - smoothstep(0.919, 1.082, abs(d))) * smoothstep(0.0, 0.042, h - sheet.x);
        sheet = mix(sheet, vec4f(h, 0.43 + 0.16 * band + 0.17 * crown + 0.082 * cos(a), 0.47 + 0.38 * sin(j * 2.8), 0.33), mask);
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
    var track: f32 = t + 3.999;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 3.456) * drive;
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
