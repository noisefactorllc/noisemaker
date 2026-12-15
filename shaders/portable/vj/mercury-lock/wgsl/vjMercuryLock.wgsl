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

fn box(v: vec2f, extent: vec2f) -> f32 {
    var q: vec2f = abs(v) - extent;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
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

    // Alternate the tumblers. A moving reflected stripe joins each throat to its dial.
    var advance: f32 = (14.0 * t + 1.2 * sin(4.0 * t)) / TAU;
    var pivot: vec2f = vec2f(0.181 * cos(2.0 * t), 0.13 * sin(3.0 * t));
    var eye: vec2f = p - pivot;
    col = pigment(0.142) * (0.018 + 0.31 * bell(length(eye) * 4.4));
    col += vec3f(1.48, 0.68, 0.26) * bell(34.0 * length(eye));
    for (var i: i32 = 0; i < 9; i++) {
        var z: f32 = (8.0 - f32(i) + fract(-advance)) / 9.0;
        var gate: f32 = smoothstep(0.0, 0.135, z) * (1.0 - smoothstep(0.8, 1.0, z));
        var side: f32 = cos(0.5 * TAU * (9.0 * z + advance));
        var turn: f32 = t + 4.2 * z + (0.27 + 0.16 * mid) * sin(3.0 * t + 6.0 * z);
        var plane: vec2f = rot(eye, turn + 0.37 * side) * exp(4.47 * z - 1.61);
        var q: vec2f = plane + vec2f(0.095 * sin(2.0 * t + 7.0 * z), 0.087 * side);
        var hinge: f32 = 0.5 + 0.5 * sin(4.0 * t + 9.0 * z + side);
        var gap: f32 = 0.157 + 0.114 * hinge + 0.115 * bass;
        var dial: vec2f = q - vec2f(0.0, 0.194);
        var r: f32 = length(dial);
        var a: f32 = angleOf(dial);
        var roundCap: f32 = r - 0.574 - 0.039 * hinge;
        var slot: f32 = box(q + vec2f(0.0, 0.577), vec2f(gap, 0.58));
        var blend: f32 = max(0.0, 0.116 - abs(slot - roundCap));
        var d: f32 = min(roundCap, slot) - 2.15 * blend * blend;
        var glint: f32 = (4.0 * q.y - 2.0 * q.x) + 1.84 * sin(2.0 * t + 5.0 * z);
        var foil: f32 = bell(3.74 * sin(11.0 * d + glint));
        var chrome: f32 = 1.0 - smoothstep(0.088, 0.103, abs(d));
        var body: vec3f = (pigment(0.106) * (0.36 + 0.89 * foil) + vec3f(0.78 * foil * foil)) * chrome;
        body += enamel(d + 0.067, 0.024, -0.025, glint) * 0.68;
        body += neon(d - 0.092, 0.005, 0.112) * (0.65 + foil);
        var teeth: f32 = cell(32.0 * (a + 0.57 * sin(2.0 * t + side)) / TAU) * 0.138;
        var tick: f32 = box(vec2f(roundCap - 0.167, teeth), vec2f(0.043, 0.01));
        var chase: f32 = ridge(cos(3.0 * a - 5.0 * t * side));
        body += neon(tick, 0.009, -0.388) * smoothstep(-0.45, -0.276, q.y) * (0.46 + chase + treble);
        var bolt: vec2f = vec2f(abs(q.x) - gap - 0.158, q.y + 0.788 + 0.143 * hinge);
        var pin: f32 = box(bolt, vec2f(0.057, 0.132)) - 0.017;
        body += enamel(pin, 0.021, -0.385, glint);
        body += neon(length(bolt), 0.027, -0.426) * (0.56 + 1.4 * hinge);
        var toothBand: f32 = abs(roundCap - 0.232) - 0.04;
        var teethMask: f32 = smoothstep(-0.28, -0.139, q.y);
        var gears: f32 = abs(cell(12.0 * a / TAU + 0.39 * side * sin(2.0 * t)));
        var cut: f32 = max(toothBand, (gears - 0.334) * 0.374);
        body += pigment(-0.071) * teethMask * (1.0 - smoothstep(-0.011, 0.003, cut)) * (0.21 + foil);
        body += neon(cut, 0.004, 0.13) * teethMask * (0.17 + 0.74 * chase);
        var groove: f32 = ridge(cos(81.0 * d - 3.0 * glint));
        body += vec3f(0.35 * groove * foil * chrome);
        var cover: f32 = 1.0 - smoothstep(0.123, 0.18, min(abs(d), pin));
        col *= 1.0 - gate * 0.978 * cover;
        col += gate * (1.25 - 1.08 * z) * body;
        // Keep the same glint on each passing layer when the stack recycles.
        var layerNo: f32 = floor(fract((9.0 * z + advance + 0.25) / 14.0) * 14.0);
        var dustGrid: vec2f = q * 4.6 + 0.18 * vec2f(cos(t + layerNo), sin(2.0 * t - layerNo));
        var tileSeed: vec3f = vec3f(floor(dustGrid), layerNo);
        var flicker: vec3f = fract(tileSeed * vec3f(0.195, 0.287, 0.417) + vec3f(0.359, 0.73, 0.26));
        flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3f(8.17, 5.9, 12.4)));
        var speck: vec2f = fract(dustGrid) - vec2f(0.18) - 0.64 * flicker.xy;
        var radiusDust: f32 = 0.052 * (0.43 + 0.86 * flicker.z);
        var blur: f32 = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
        var profile: f32 = (length(speck)) / (radiusDust + blur);
        var coverDust: f32 = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
        var twinkle: f32 = smoothstep(0.67, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
        col += (pigment(-0.05) + vec3f(0.39)) * gate * coverDust * twinkle * (0.65 + treble) * (1.0 - smoothstep(0.46, 0.76, z));
    }

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
