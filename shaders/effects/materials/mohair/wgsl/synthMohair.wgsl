const nmExtendedColor: bool = false;

@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> motion: f32;
@group(0) @binding(6) var<uniform> foldDepth: f32;
@group(0) @binding(7) var<uniform> fiberCurl: f32;
@group(0) @binding(8) var<uniform> detail: f32;
@group(0) @binding(9) var<uniform> lighting: f32;

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

fn spindleHash(ij: vec2i) -> f32 {
    var bits: u32 = u32(ij.x) * 1597334677u + u32(ij.y) * 3812015801u;
    bits = (bits ^ (bits >> 16u)) * 2246822519u;
    bits = (bits ^ (bits >> 13u)) * 3266489917u;
    return f32((bits ^ (bits >> 16u)) & 16777215u) / 16777216.0;
}

fn spindleNoise(p: vec2f) -> f32 {
    var id: vec2f = floor(p);
    var f: vec2f = fract(p);
    var u: vec2f = f * f * (vec2f(3.0) - 2.0 * f);
    var a: f32 = mix(spindleHash(vec2i(id)), spindleHash(vec2i(id + vec2f(1.0, 0.0))), u.x);
    var b: f32 = mix(spindleHash(vec2i(id + vec2f(0.0, 1.0))), spindleHash(vec2i(id + vec2f(1.0))), u.x);
    return mix(a, b, u.y);
}

// A packet of fleece rides a rolled fold. Packets meet where the fold turns under.
fn fleeceWarp(q: vec2f, wind: vec2f) -> vec2f {
    var a: f32 = q.x * 1.37 + 0.34 * q.y + 0.86 * wind.x;
    var b: f32 = 2.84 * q.x - 0.72 * q.y + 0.66 * wind.y;
    var swell: f32 = 0.321 * sin(a) + 0.119 * sin(b);
    return vec2f(q.x + 0.061 * cos(q.y * 3.1 + wind.y), q.y + swell);
}

// Return physical elevation, the along-ply coordinate and the roll crest.
fn fleeceProfile(q: vec2f, wind: vec2f) -> vec3f {
    var u: vec2f = fleeceWarp(q, wind);
    var turn: f32 = fract(u.y + 0.5) - 0.5;
    var dome: f32 = sqrt(max(0.0, 1.012 - 4.0 * turn * turn));
    var shoulder: f32 = smoothstep(0.01, 0.59, dome);
    var twist: f32 = 2.44 * turn + 3.5 * turn * turn * turn;
    var ply: f32 = twist + 0.579 * u.x + 0.43 * u.y + 0.168 * sin(2.63 * u.x + u.y + wind.x);
    var radius: f32 = fract(ply) - 0.5;
    var roll: f32 = sqrt(max(0.0, 1.027 - 4.0 * radius * radius));
    var height: f32 = (0.395 + 0.54 * (foldDepth - 0.5)) * dome + shoulder * (0.101 * roll + 0.027 * cos(1.64 * u.x - 4.4 * turn + wind.y));
    return vec3f(height, ply, dome);
}

fn scene(p: vec2f, t: f32) -> vec4f {
    var wind: vec2f = motion * vec2f(sin(t + 0.41 * sin(t)), 0.71 * sin(2.0 * t - 0.46));
    var scaleF: f32 = 3.48;
    var q: vec2f = scaleF * vec2f(0.9 * p.x + 0.43589 * p.y, -0.43589 * p.x + 0.9 * p.y);
    q.y += 0.138;
    var u: vec2f = fleeceWarp(q, wind);
    var profile: vec3f = fleeceProfile(q, wind);
    var pixel: f32 = scaleF / fullResolution.y;
    var eps: f32 = max(0.004, 0.78 * pixel);
    var dx: f32 = fleeceProfile(q + vec2f(eps, 0.0), wind).x - profile.x;
    var dy: f32 = fleeceProfile(q + vec2f(0.0, eps), wind).x - profile.x;
    var clothN: vec3f = normalize(vec3f(-dx, -dy, eps));
    var light: vec3f = normalize(vec3f(-0.69, 0.77, 0.49 + 0.45 * lighting));
    var halfL: vec3f = normalize(light + vec3f(0.0, 0.0, 1.0));

    // Trace the displaced cloth itself toward a soft light.
    var shade: f32 = 0.0;
    var lengthQ: f32 = 0.046;
    for (var i: i32 = 0; i < 6; i++) {
        var ray: vec3f = vec3f(q, profile.x + 0.015) + lengthQ * light;
        var hit: f32 = fleeceProfile(ray.xy, wind).x - ray.z;
        shade = max(shade, smoothstep(-0.07, 0.37, hit / lengthQ));
        lengthQ *= 1.737;
    }

    var mottling: f32 = spindleNoise(vec2f(1.38 * u.x, profile.y * 2.79));
    var blackFleck: f32 = spindleNoise(vec2f(3.11 * u.x, profile.y * 25.1 + 0.44 * mottling));
    var fluff: f32 = spindleNoise(vec2f(11.0 * u.x, profile.y * 42.0));
    var groove: f32 = cos(TAU * (6.0 * profile.y + 0.53 * mottling));
    var plied: f32 = 0.75 * blackFleck + 0.25 * fluff;
    var blendF: f32 = 0.49 + 0.247 * sin(1.3 * u.x + 1.03 * u.y + 0.38) + 0.23 * cos(3.1 * u.y - 0.53 * u.x);
    var dye: vec3f = mix(vec3f(0.334, 0.145, 0.303), vec3f(0.893, 0.361, 0.237), blendF);
    dye = mix(dye, vec3f(0.992, 0.718, 0.451), 0.49 * smoothstep(0.47, 0.94, mottling));
    var lightF: f32 = max(0.0, dot(clothN, light)) * (1.0 - 0.79 * shade);
    var cavity: f32 = 0.339 + 0.661 * smoothstep(0.13, 0.847, profile.z);
    var nap: f32 = 0.238 + 0.44 * detail;
    var grain: f32 = 0.905 + nap * (0.789 * (plied - 0.42) + 0.13 * groove);
    var cool: vec3f = vec3f(0.33, 0.355, 0.537);
    var warm: vec3f = vec3f(1.0, 0.873, 0.78);
    var bounced: vec3f = (0.64 + 0.426 * profile.z) * cool;
    var color: vec3f = dye * grain * cavity * (bounced + lightF * warm * (0.65 + 0.691 * lighting));

    // Curved, tapered hairs rise off the plies. The lowest coat follows
    // the twist. Loose outer hairs arc across it and cast a small shadow.
    var height: f32 = profile.x;
    for (var i: i32 = 0; i < 6; i++) {
        var coat: f32 = f32(i) * 0.2;
        var loose: f32 = smoothstep(0.29, 1.0, coat);
        var spacing: f32 = mix(17.0, 8.0, loose);
        var along: f32 = u.x * (1.45 + 0.29 * sin(14.0 * coat)) + 12.31 * coat;
        var comb: f32 = u.y - 0.237 * u.x * cos(coat * 8.71) + 0.048 * sin(4.62 * u.x + 14.3 * coat + wind.y);
        var across: f32 = mix(0.296 * profile.y, comb, loose) * spacing + 34.26 * coat;
        var lattice: vec2f = vec2f(along, across);
        var id: vec2f = floor(lattice);
        var cell: vec2f = fract(lattice) - vec2f(0.5);
        var h0: f32 = spindleHash(vec2i(id + vec2f(3.0, 67.0)));
        var h1: f32 = spindleHash(vec2i(id + vec2f(53.0, 12.0)));
        var phaseF: f32 = TAU * h1 + motion * sin(t - 2.8 * u.x + 0.39 * coat) * (0.23 + loose) + 6.72 * cell.x;
        var hook: f32 = (0.15 + 0.272 * (fiberCurl - 0.5)) * sin(phaseF) + (h0 - 0.5) * (0.24 + 0.36 * cell.x);
        var distanceF: f32 = (cell.y - hook) / spacing;
        var span: f32 = 1.0 - smoothstep(0.247 + 0.13 * h1, 0.496, abs(cell.x));
        span *= 1.0 - smoothstep(0.412, 0.5, abs(cell.y));
        var radius: f32 = (0.0032 + 0.0049 * h1) * (1.21 - 0.58 * loose) * span;
        var wing: f32 = max(pixel * 1.28, 0.0013);
        var coverage: f32 = (1.0 - smoothstep(radius - wing, radius + wing, abs(distanceF))) * span;
        var liftF: f32 = (0.018 + coat * 0.122) * (0.28 + h0) * span;
        var castF: f32 = abs(distanceF + 0.36 * liftF);
        var shadowF: f32 = (1.0 - smoothstep(0.0, radius + wing + 0.212 * liftF, castF)) * span;
        color *= 1.0 - 0.19 * shadowF;
        var radial: f32 = clamp(distanceF / (radius + 0.74 * wing), -1.0, 1.0);
        var crest: f32 = sqrt(max(0.0, 1.0 - radial * radial));
        var tilt: f32 = 0.29 * cos(coat * 8.71) + 0.141 * cos(phaseF) - 0.264 * cos(q.x * 1.37 + 0.34 * q.y + 0.86 * wind.x);
        var fiberN: vec3f = normalize(vec3f(-tilt * radial, radial, crest) + clothN * 0.434);
        var scatter: f32 = max(0.0, dot(light, fiberN)) * (1.0 - 0.62 * shade);
        var sheen: f32 = max(0.0, dot(halfL, fiberN));
        sheen *= sheen;
        sheen *= sheen;
        var filament: vec3f = mix(dye, vec3f(0.98, 0.719, 0.594), h1 * h1 * 0.469);
        filament *= 0.67 + 0.32 * h0 + 0.09 * fluff;
        filament *= (bounced + scatter * warm * (0.78 + 0.57 * lighting)) * (cavity + 0.176 * loose);
        filament += warm * sheen * sheen * (0.13 + 0.24 * lighting) * (1.0 - 0.64 * shade);
        var alpha: f32 = coverage * (0.19 + 0.78 * detail);
        color = mix(color, filament, alpha);
        height = mix(height, profile.x + liftF + radius * crest, alpha);
    }
    color = color / (vec3f(0.781) + 0.425 * color);
    if (nmExtendedColor) { return vec4f(color, clamp(0.692 - 0.53 * height, 0.0, 1.0)); }
    return vec4f(clamp(color, vec3f(0.0), vec3f(1.0)), clamp(0.692 - 0.53 * height, 0.0, 1.0));
}

fn renderAt(coord: vec2f) -> vec4f {
    let uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    let theta = rotation * PI / 180.0;
    let p = cos(theta) * uv + sin(theta) * vec2f(-uv.y, uv.x);
    let t = TAU * fract(select(time + phase, phase, motion == 0.0));
    return scene(p, t);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
