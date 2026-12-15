@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn angleOf(v: vec2f) -> f32 {
    return atan2(v.y, v.x + 0.000001);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn fold(v: vec2f, count: f32) -> vec2f {
    var a: f32 = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2f(cos(a), abs(sin(a)));
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(t: f32) -> f32 {
    return 0.5 + 0.5 * cos(t);
}

fn ridge(x: f32) -> f32 {
    var v: f32 = max(0.0, x);
    var v2: f32 = v * v;
    return v2 * v2 * v2;
}

fn pigment(tint: f32) -> vec3f {
    var dye: vec3f = vec3f(0.5) + 0.5 * cos(TAU * (vec3f(hue + tint) + vec3f(0.0, 0.67, 0.33)));
    return dye * dye + vec3f(0.016, 0.008, 0.028);
}

// Pixel footprint controls the core. The wider optical halo stays in field units.
fn neon(d: f32, width: f32, tint: f32) -> vec3f {
    var span: f32 = max(width, 0.55 * fwidth(d));
    var core: f32 = bell(d / span) * (width / span);
    var halo: f32 = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3f(0.55 * core * core);
}

// Signed profile of a rounded band with a moving reflection and two cut edges.
fn enamel(d: f32, width: f32, tint: f32, light: f32) -> vec3f {
    var v: f32 = d / width;
    var aa: f32 = max(fwidth(v), 0.001);
    var cover: f32 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    var sheen: f32 = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    var metal: vec3f = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3f(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    var advance: f32 = (10.0 * t + 1.59 * sin(3.0 * t)) / TAU;
    var eye: vec2f = p - vec2f(0.16 * cos(2.0 * t), 0.14 * sin(3.0 * t));
    var flash: f32 = ridge(cos(4.0 * t));
    var jet: vec2f = rot(eye, t + 0.36 * sin(2.0 * t));
    var streak: f32 = bell(62.0 * jet.y) * bell(2.3 * jet.x);
    col = pigment(-0.223) * (0.046 + 0.47 * bell(4.3 * length(eye)));
    col += (vec3f(0.62) + pigment(-0.33)) * (0.65 + flash) * bell(16.2 * length(eye));
    for (var i: i32 = 0; i < 7; i++) {
        var z: f32 = (6.0 - f32(i) + fract(-advance)) / 7.0;
        var gate: f32 = smoothstep(0.0, 0.14, z) * (1.0 - smoothstep(0.795, 1.0, z));
        var side: f32 = cos(0.5 * TAU * (7.0 * z + advance));
        var shift: f32 = sin(3.0 * t - 7.6 * z);
        var turn: f32 = -t + (2.57 + 0.35 * mid) * z + 0.29 * side * shift;
        var q: vec2f = rot(eye, turn) * exp(4.13 * z - 1.44);
        var v: vec2f = fold(q, 3.0);
        var d: f32 = v.x - 0.658 - 0.074 * bass;
        var split: f32 = 0.081 + 0.032 * shift + 0.069 * bass;
        var light: f32 = 7.0 * v.y + 3.0 * t - 11.0 * z;
        var spark: f32 = ridge(cos(light));
        var tint: f32 = 0.181 + 0.051 * side;
        var plate: f32 = 1.0 - smoothstep(split - 0.008, split + 0.013, abs(d));
        var chase: f32 = ridge(cos(6.7 * v.y - 4.0 * t + 13.0 * z));
        var fins: f32 = ridge(cos(54.0 * v.y + 5.2 * d));
        var rail: vec3f = pigment(-0.145) * plate * (0.185 + 0.247 * fins + 0.71 * spark);
        rail += enamel(d - split, 0.024, tint, light) * (0.59 + spark);
        rail += neon(d + split, 0.01, -0.331) * (0.64 + 0.87 * chase);
        rail += neon(d + 0.037, 0.005, tint - 0.13) * (0.32 + 0.82 * fins);
        var carriage: f32 = 0.541 + 0.228 * shift * side;
        var bearing: vec2f = vec2f(d, v.y - carriage);
        var stud: f32 = length(bearing);
        var aperture: f32 = 0.071 + 0.015 * pulse(light);
        rail *= smoothstep(0.06, 0.126, stud);
        rail += enamel(stud - aperture, 0.032, tint, light);
        rail += neon(stud, 0.023 + 0.009 * treble, -0.349) * (0.69 + 1.16 * spark);
        var shutter: f32 = abs(v.y - 0.35) - 0.264;
        var vent: f32 = max(shutter, abs(d - split - 0.087) - 0.053);
        var slat: f32 = max(vent, 0.049 * cos(58.0 * v.y + 23.0 * d));
        rail += pigment(tint) * (1.0 - smoothstep(-0.013, 0.007, slat)) * (0.19 + 0.66 * chase);
        rail += neon(vent, 0.004, tint + 0.06) * (0.19 + 0.43 * spark);
        var ring: f32 = abs(stud - 0.153);
        rail += pigment(-0.312) * bell(ring * 83.0) * (0.26 + fins);
        var trench: f32 = d - split - 0.22;
        var seam: f32 = abs(cell(8.0 * v.y + 0.38 * side));
        var race: f32 = ridge(cos(16.0 * v.y - 6.0 * t + 15.0 * z));
        var tape: f32 = (1.0 - smoothstep(0.074, 0.084, abs(trench))) * (1.0 - smoothstep(0.38, 0.43, seam));
        rail += tape * (pigment(-0.136) * (0.086 + race) + pigment(0.22) * 0.53 * bell(140.0 * trench));
        rail += pigment(0.41) * bell(133.0 * (abs(trench) - 0.093)) * (0.18 + 0.56 * race);
        rail *= 0.69 + 0.28 * ridge(cos(150.0 * d));
        var cover: f32 = 1.0 - smoothstep(0.021, 0.082, min(abs(d) - split, stud - 0.082));
        col *= 1.0 - gate * 0.962 * max(cover, tape);
        col += gate * (1.25 - 1.046 * z) * rail;
        if (z < 0.76) {
            // Keep the same glint on each passing layer when the stack recycles.
            var layerNo: f32 = floor(fract((7.0 * z + advance + 0.25) / 10.0) * 10.0);
            var dustGrid: vec2f = q * 5.2 + 0.18 * vec2f(cos(t + layerNo), sin(2.0 * t - layerNo));
            var tileSeed: vec3f = vec3f(floor(dustGrid), layerNo);
            var flicker: vec3f = fract(tileSeed * vec3f(0.195, 0.287, 0.417) + vec3f(0.359, 0.73, 0.26));
            flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3f(8.17, 5.9, 12.4)));
            var speck: vec2f = fract(dustGrid) - vec2f(0.18) - 0.64 * flicker.xy;
            var radiusDust: f32 = 0.039 * (0.43 + 0.86 * flicker.z);
            var blur: f32 = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
            var profile: f32 = (length(speck)) / (radiusDust + blur);
            var coverDust: f32 = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
            var twinkle: f32 = smoothstep(0.49, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
            col += (pigment(-0.343) + vec3f(0.39)) * gate * coverDust * twinkle * (0.65 + treble) * (1.0 - smoothstep(0.46, 0.76, z));
        }
    }
    col += (vec3f(0.54) + pigment(-0.289)) * (0.21 + 0.68 * flash + 0.26 * treble) * streak;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
