const nmExtendedColor: bool = false;

@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> motion: f32;
@group(0) @binding(6) var<uniform> currentScale: f32;
@group(0) @binding(7) var<uniform> swirl: f32;
@group(0) @binding(8) var<uniform> detail: f32;
@group(0) @binding(9) var<uniform> lighting: f32;

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

fn mistHash(ij: vec2i) -> f32 {
    var bits: u32 = u32(ij.x) * 1597334677u + u32(ij.y) * 3812015801u;
    bits = (bits ^ (bits >> 16u)) * 2246822519u;
    bits = (bits ^ (bits >> 13u)) * 3266489917u;
    return f32((bits ^ (bits >> 16u)) & 16777215u) / 16777216.0;
}

fn mistNoise(p: vec2f) -> f32 {
    var id: vec2f = floor(p);
    var f: vec2f = fract(p);
    var u: vec2f = f * f * (vec2f(3.0) - 2.0 * f);
    var a: f32 = mix(mistHash(vec2i(id)), mistHash(vec2i(id + vec2f(1.0, 0.0))), u.x);
    var b: f32 = mix(mistHash(vec2i(id + vec2f(0.0, 1.0))), mistHash(vec2i(id + vec2f(1.0))), u.x);
    return mix(a, b, u.y);
}

fn driftFrame(q: vec2f) -> vec2f {
    return vec2f(0.823 * q.x + 0.568 * q.y, 0.823 * q.y - 0.568 * q.x);
}

// Successive shears advect the same field. The smaller currents follow the
// larger ones, retaining long streaks as the circulation changes direction.
fn currentMap(p: vec2f, tide: vec2f) -> vec2f {
    var q: vec2f = driftFrame(p);
    q.x += 0.694 * swirl * sin(3.17 * q.y + 1.38 * tide.y + 0.22);
    q.y += 0.211 * sin(3.93 * q.x - 1.28 * tide.x);
    q.x += 0.192 * cos(6.46 * q.y + 0.69 * tide.x - 0.96 * tide.y);
    q.y += 0.117 * sin(5.85 * q.x + 1.34 * tide.y);
    var fine: vec2f = vec2f(mistNoise(q * 3.72 + tide), mistNoise(3.48 * q.yx + vec2f(2.01, 11.3) - tide));
    return q + (fine - vec2f(0.5)) * (0.074 + detail * 0.119);
}

// Sum only the wisps large enough for the current view.
fn streaks(q: vec2f, wind: vec2f, footprint: f32) -> f32 {
    var tide: vec2f = wind;
    var pixels: f32 = footprint;
    var uv: vec2f = q * vec2f(1.13, 3.36);
    var gain: f32 = 0.537;
    var brush: f32 = 0.0;
    for (var k: i32 = 0; k < 5; k++) {
        brush += (mistNoise(uv + tide) - 0.5) * gain * (1.0 - smoothstep(0.26, 0.93, pixels));
        uv = 2.138 * driftFrame(uv) + vec2f(0.439, 6.29);
        tide = -0.8 * tide.yx;
        gain *= 0.305 + 0.286 * detail;
        pixels *= 2.138;
    }
    return brush;
}

fn scene(p: vec2f, t: f32) -> vec4f {
    var tide: vec2f = motion * vec2f(sin(t-2.3*p.y), 0.62*sin(2.0*t+2.6*p.x));
    var eddy: vec2f = motion * vec2f(cos(2.0*t+3.7*p.y-1.4*p.x), sin(t+2.1*p.x+1.2*sin(2.9*p.y)));
    var pixels: f32 = 5.17 / fullResolution.y;
    var uv: vec2f = 1.02 * p + 0.077 * tide.yx;
    var mapQ: vec2f = currentMap(uv, tide);
    var warp: f32 = streaks(mapQ, tide * 0.32, pixels);
    var q: vec2f = mapQ + vec2f(-0.14, 0.28) * warp;
    var lower: vec2f = currentMap(0.83 * uv.yx + vec2f(0.47, -0.13), vec2f(-tide.y, tide.x));
    var undertow: f32 = streaks(lower * 0.82, -tide * 0.46, pixels);
    var v: vec2f = lower + vec2f(0.26, -0.41) * undertow;
    var blue: f32 = 0.5 + 0.5 * sin(3.26 * v.y + 1.32 * v.x + tide.x - 0.34);
    var green: f32 = 0.5 + 0.5 * cos(4.56 * q.y - 1.93 * v.x + 0.81 * tide.y);
    var ember: f32 = 0.5 + 0.5 * sin(4.76 * q.x + 3.04 * v.y - 0.51 * tide.y);
    var color: vec3f = mix(vec3f(0.027, 0.045, 0.143), vec3f(0.219, 0.091, 0.478), blue);
    color += vec3f(0.036, 0.353, 0.333) * (green * green * (0.54 + 0.51 * blue));
    color += vec3f(0.328, 0.047, 0.097) * (ember * ember * (1.0 - 0.65 * green));
    color *= 0.83 + 0.74 * undertow;

    // Thin, scattered light at the boundary between overlapping dye clouds.
    var weight: f32 = 0.0;
    var moment: f32 = 0.0;
    var haze: f32 = 0.0;
    for (var i: i32 = 0; i < 5; i++) {
        var layerF: f32 = 0.25 * f32(i);
        var offset: f32 = 2.197 * f32(i);
        var stream: vec2f = mix(v, q, layerF);
        stream += 0.117 * tide * (layerF - 0.43) + 0.075 * eddy.yx;
        var swath: f32 = (3.89 + 5.774 * (currentScale - 0.5)) * stream.y + sin(2.88 * stream.x + offset + tide.y) + offset;
        var fine: f32 = mistNoise(vec2f(4.07 * stream.x + offset, 3.53 * swath) + 0.742 * eddy) - 0.5;
        var curl: f32 = swath + (0.231 + 0.292 * detail) * fine + 0.54 * mix(undertow, warp, layerF);
        var body: f32 = 0.5 + 0.5 * cos(curl);
        var edge: f32 = 0.5 + 0.5 * sin(2.11 * curl + 1.18 * warp + tide.x);
        var broad: f32 = body * body * body;
        var smoke: f32 = broad * (0.367 + 0.387 * edge + 0.23 * fine);
        var wisps: f32 = 0.5 + 0.5 * sin(curl * 6.62 + 1.63 * warp + 1.16 * fine);
        var ridge: f32 = 0.36 + 0.64 * edge * edge * (0.8 + detail * wisps * wisps);
        var strength: f32 = smoke * ridge;
        var farDye: vec3f = mix(vec3f(0.182, 0.143, 0.719), vec3f(0.051, 0.884, 0.903), green);
        var nearDye: vec3f = mix(vec3f(0.784, 0.146, 0.584), vec3f(1.0, 0.638, 0.318), ember);
        var pigment: vec3f = mix(farDye, nearDye, smoothstep(0.168, 0.793, layerF));
        pigment += vec3f(0.163, 0.193, 0.176) * edge * edge * broad;
        color = color * (1.0 - 0.47 * strength) + pigment * strength * (0.403 + lighting * 0.916);
        weight += strength;
        moment += strength * (0.73 - 0.51 * layerF);
        haze += broad * edge;
    }
    var mist: f32 = haze * haze * (0.012 + 0.041 * lighting);
    color += vec3f(0.69, 0.796, 0.923) * mist;
    color *= 0.876 + 0.29 * lighting + 0.264 * warp;
    color = color / (vec3f(0.877) + 0.297 * color);
    var depth: f32 = (moment + 0.149) / (weight + 0.241);
    if (nmExtendedColor) { return vec4f(color, depth); }
    return vec4f(clamp(color, vec3f(0.0), vec3f(1.0)), depth);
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
