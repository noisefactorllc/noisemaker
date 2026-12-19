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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, 0.47);
    var wav: f32 = noise2(q * vec2f(1.42, 1.22));
    q.x += 0.37 * sin(1.33 * q.y + 0.6 * q.x + 0.6 * drive * cos(t)) + 0.14 * wav;
    var sheet: vec4f = vec4f(0.12, 0.33, 0.27, 0.64);
    for (var i: i32 = 0; i < 7; i++) {
        var j: f32 = f32(i);
        var u: f32 = q.x + 0.16 * j + 0.062 * sin(j + q.y * 2.17);
        var spread: f32 = (0.13 + 0.32 * shape) * sin(q.y * 2.44 + j * 1.93 + 0.6 * drive * sin(t + j));
        var tuft: f32 = cell((u + spread) / 0.91);
        var bend: f32 = 0.13 * sin(8.1 * q.y + 29.8 * u + 4.1 * j) + 0.11 * sin(19.0 * q.y + j);
        var b: f32 = 9.3 * tuft + bend;
        var id: f32 = floor(b + 0.5);
        var varZ: f32 = hash21(latticeCell(vec2f(id, j)));
        var d: f32 = abs(cell(b)) / (0.132 + 0.276 * varZ);
        var cap: f32 = sqrt(max(0.0, 1.0 - d * d));
        var tip: f32 = q.y - 0.27 - 0.98 * varZ + 0.51 * cos(3.18 * j + q.x);
        d = length(vec2f(d, 19.3 * max(0.0, tip + 0.047)));
        var aa: f32 = min(0.72, 0.084 + 25.6 * px());
        var cover: f32 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, d);
        var height: f32 = 0.132 + 0.063 * j + 0.23 * (1.0 - smoothstep(0.0, 0.43, abs(tuft))) + cap * 0.067 + 0.073 * varZ;
        var alpha: f32 = cover * smoothstep(0.0, 0.035, height - sheet.x) * (1.0 - smoothstep(0.28, 0.43, abs(tuft)));
        sheet = mix(sheet, vec4f(height, 0.278 + 0.151 * varZ + 0.039 * j + 0.064 * cap, 0.52 + 0.39 * cos(2.17 * j), 0.42), alpha);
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
    var track: f32 = t + 1.548;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.592) * drive;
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
