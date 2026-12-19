@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> shape: f32;
@group(0) @binding(6) var<uniform> motion: f32;

const TAU: f32 = 6.28318530718;
const PI: f32 = 3.14159265359;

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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, 0.36);
    q.y += 0.19 * sin(q.x * 1.6 + drive * 0.6 * sin(t)) + 0.16;
    var v: f32 = q.y;
    var bend: f32 = sqrt(max(0.0, 1.0 - v * v / 0.573));
    var ca: f32 = atan2(v, 0.69 * bend + 0.001) + 0.133 * drive * cos(t - 0.38 * q.x);
    var offset: f32 = q.x - bend * 0.24 + 0.05 * v;
    var gx: f32 = offset * 1.73 + 0.17 + drive * 0.22 * sin(t);
    var band: f32 = 0.5 - abs(cell(gx));
    var ring: f32 = bell((band - 0.088) * 18.0);
    var welt: f32 = bell((band - 0.165) * 42.0);
    var lip: f32 = shape * 0.08 + 0.043;
    var teeth: f32 = pulse(64.0 * ca + 0.48 * sin(9.0 * ca));
    var rimArc: f32 = bell(6.4 * cell((q.x + 0.05 * v) * 1.73 + 0.67 + drive * 0.22 * sin(t)));
    var cut: f32 = abs(v) - 0.656 - 0.72 * lip * rimArc;
    var net: f32 = length(vec2f(cell(gx * 8.0), cell(11.5 * ca + 0.5 * pulse(8.0 * PI * gx))));
    var sieve: f32 = bell(3.8 * net) * smoothstep(0.16, 0.28, band);
    var plate: f32 = 0.368 + 0.296 * bend + lip * (ring + 0.34 * welt) - 0.086 * sieve - 0.039 * q.x;
    var seam: f32 = smoothstep(0.009 - px(), 0.051 + px(), band + 0.031 * teeth);
    plate += 0.023 * teeth * ring - 0.11 * (1.0 - seam);
    var grain: f32 = fbm(6.0 * p + vec2f(5.0, 0.0));
    var w: vec2f = rot(p, -0.83);
    var side2: f32 = w.y - 0.21 * sin(w.x * 2.3 - drive * sin(t)) + 0.24;
    var rim2: f32 = bell(12.0 * cell(2.48 * w.x - 0.76 * side2 * side2));
    var bed: f32 = 0.064 + 0.139 * grain + smoothstep(0.0, 0.076, 0.476 - abs(side2)) * (0.098 + 0.073 * rim2 + 0.079 * bell(4.0 * side2));
    var mask: f32 = smoothstep(-0.006, 0.032, -cut);
    return vec4f(mix(bed, plate, mask), mix(0.25 + grain * 0.27, 0.48 + 0.17 * ring - 0.22 * sieve + 0.276 * bend - 0.112 * v, mask), 0.12 + (0.49 - 0.19 * welt + 0.12 * bend) * mask, 0.26 + 0.31 * grain);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 1.935;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.16) * drive;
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
