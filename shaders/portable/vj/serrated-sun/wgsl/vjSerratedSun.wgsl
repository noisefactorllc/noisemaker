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

fn segment(v: vec2f, a: vec2f, b: vec2f) -> f32 {
    var axis: vec2f = b - a;
    var h: f32 = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
}

fn fold(v: vec2f, count: f32) -> vec2f {
    var a: f32 = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2f(cos(a), abs(sin(a)));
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

// Integer cell IDs keep the same lights in view when the camera reverses.
fn seedAt(id: vec2f) -> f32 {
    var x: u32 = u32(i32(id.x)) * 1597334677u + u32(i32(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

fn densityAt(p: vec2f) -> f32 {
    var a: vec2f = floor(p);
    var uv: vec2f = fract(p);
    var u: vec2f = uv * uv * (vec2f(3.0) - 2.0 * uv);
    var b: f32 = mix(seedAt(a), seedAt(a + vec2f(1.0, 0.0)), u.x);
    var c: f32 = mix(seedAt(a + vec2f(0.0, 1.0)), seedAt(a + vec2f(1.0)), u.x);
    return mix(b, c, u.y);
}

fn vaporAt(p: vec2f) -> f32 {
    var q: vec2f = p;
    var density: f32 = 0.0;
    var scale: f32 = 0.53;
    for (var j: i32 = 0; j < 5; j++) {
        density += scale * densityAt(q);
        q = vec2f(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2f(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    var advance: f32 = (8.0 * t + 0.79 * sin(3.0 * t)) / TAU;
    var eye: vec2f = p - vec2f(0.21 * cos(2.0 * t), 0.11 * sin(3.0 * t));
    var r: f32 = length(eye);
    var a: f32 = angleOf(eye);
    var eclipse: f32 = 0.117 + 0.025 * cos(3.0 * t) + 0.022 * bass;
    var corona: f32 = 0.58 + 0.42 * cos(17.0 * a + 2.0 * t + 1.2 * sin(7.0 * a - t));
    col = pigment(-0.094) * (0.092 + (0.84 + corona) * bell(4.7 * r));
    for (var i: i32 = 0; i < 7; i++) {
        var z: f32 = (6.0 - f32(i) + fract(-advance)) / 7.0;
        var gate: f32 = smoothstep(0.0, 0.126, z) * (1.0 - smoothstep(0.78, 1.0, z));
        var side: f32 = cos(0.5 * TAU * (7.0 * z + advance));
        var swing: f32 = 0.28 * sin(3.0 * t + 6.0 * z);
        var turn: f32 = side * (t + 0.14 * mid + 0.24 * z) + 0.23 * swing;
        var q: vec2f = rot(eye, turn) * exp(3.62 * z - 1.41);
        var ray: f32 = angleOf(q);
        var spoke: f32 = cell(12.0 * ray / TAU);
        var v: vec2f = fold(q, 12.0) * vec2f(1.0, (2.0 * step(0.0, spoke) - 1.0) * side);
        var extension: f32 = 0.047 * cos(4.0 * t - 7.0 * z) + 0.068 * bass;
        var tip: vec2f = vec2f(0.473 - extension, -0.079);
        var vane: f32 = segment(v, tip, vec2f(0.919, 0.087));
        var breadth: f32 = clamp(0.015 + 0.251 * (v.x - tip.x), 0.016, 0.131);
        var d: f32 = vane - breadth;
        var hub: f32 = length(v - vec2f(0.873, 0.073));
        var hoop: f32 = length(v) - 0.946;
        var glint: f32 = ridge(cos(4.0 * ray - 2.0 * t + 6.0 * z));
        var rake: f32 = bell(19.0 * (v.y + 0.059 - 0.36 * (v.x - 0.46)));
        var mask: f32 = 1.0 - smoothstep(-0.004, 0.009, d);
        var blade: vec3f = pigment(-0.124) * mask * (0.36 + 0.53 * glint);
        blade += pigment(0.033) * rake * mask * (0.62 + glint);
        blade += neon(d, 0.007, -0.023) * (0.51 + 0.86 * glint);
        blade += enamel(hoop, 0.034, -0.107, ray * 3.0 + t) * 0.74;
        blade += neon(hub - 0.047, 0.007, -0.389) * (0.32 + 0.83 * glint);
        blade += neon(length(v - tip), 0.015 + 0.011 * treble, 0.053) * (0.37 + 1.62 * glint);
        var slot: f32 = max(abs(hoop + 0.142) - 0.044, abs(v.y - 0.037) - 0.022);
        var rakeLight: f32 = cos(81.0 * vane) * mask;
        blade *= 0.84 + 0.16 * rakeLight;
        blade += neon(slot, 0.004, -0.406) * (0.31 + 0.69 * glint);
        var sparks: f32 = bell(24.0 * (v.x - 0.664)) * bell(26.0 * (abs(v.y) - 0.13));
        blade += (pigment(0.003) + vec3f(0.62)) * sparks * glint;
        var cutout: f32 = length((v - vec2f(0.782, 0.0)) * vec2f(4.5, 13.0)) - 0.46;
        var knurl: f32 = ridge(cos(218.0 * v.x + 28.0 * v.y));
        blade *= 1.0 - mask * (0.24 + 0.63 * (1.0 - smoothstep(-0.093, 0.018, cutout)));
        blade += mask * pigment(0.062) * (1.89 * bell(32.0 * cutout) + 0.31 * knurl);
        blade += mask * (pigment(-0.09) + vec3f(0.53)) * bell(120.0 * v.y) * glint;
        var cover: f32 = 1.0 - smoothstep(0.038, 0.096, min(d, abs(hoop)));
        col *= 1.0 - 0.94 * cover * gate;
        col += gate * (1.16 - z) * blade;
        // Keep the same glint on each passing layer when the stack recycles.
        var layerNo: f32 = floor(fract((7.0 * z + advance + 0.25) / 8.0) * 8.0);
        var dustGrid: vec2f = q * 4.7 + 0.18 * vec2f(cos(t + layerNo), sin(2.0 * t - layerNo));
        var tileSeed: vec3f = vec3f(floor(dustGrid), layerNo);
        var flicker: vec3f = fract(tileSeed * vec3f(0.195, 0.287, 0.417) + vec3f(0.359, 0.73, 0.26));
        flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3f(8.17, 5.9, 12.4)));
        var speck: vec2f = fract(dustGrid) - vec2f(0.18) - 0.64 * flicker.xy;
        var radiusDust: f32 = 0.038 * (0.43 + 0.86 * flicker.z);
        var blur: f32 = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
        var profile: f32 = (length(speck * vec2f(1.0, 0.57))) / (radiusDust + blur);
        var coverDust: f32 = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
        var twinkle: f32 = smoothstep(0.47, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
        col += (pigment(0.014) + vec3f(0.39)) * gate * coverDust * twinkle * (0.65 + treble) * (1.0 - smoothstep(0.46, 0.76, z));
    }
    col += pigment(-0.031) * (0.51 + 0.81 * corona) * bell((r - eclipse) * 18.0);
    col *= smoothstep(eclipse - 0.009, eclipse + 0.006, r);
    col += neon(r - eclipse, 0.004 + 0.003 * treble, 0.028) * corona;

    var solar: vec2f = vec2f(cos(a), sin(a));
    var plumes: f32 = vaporAt(solar * (3.6 + r * 1.46) + vec2f(sin(t), cos(t)));
    var arcs: f32 = bell(86.0 * (r - eclipse - 0.108 * plumes));
    col += (pigment(-0.06) + vec3f(0.42)) * arcs * plumes * (1.2 + bass);
    col *= 0.59 + plumes;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
