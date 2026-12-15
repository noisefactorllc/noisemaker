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

    var advance: f32 = (13.0 * t + 1.6 * sin(3.0 * t)) / TAU;
    var wander: vec2f = vec2f(0.17 * cos(2.0 * t), 0.16 * sin(2.0 * t));
    var eye: vec2f = p - wander;
    col = pigment(-0.133) * (0.029 + 0.46 * bell(5.1 * length(eye)));
    col += (pigment(0.348) + vec3f(0.25)) * 1.76 * bell(21.0 * length(eye * vec2f(0.71, 1.4)));
    for (var i: i32 = 0; i < 10; i++) {
        var z: f32 = (9.0 - f32(i) + fract(-advance)) / 10.0;
        var gate: f32 = smoothstep(0.0, 0.129, z) * (1.0 - smoothstep(0.78, 1.0, z));
        var curl: f32 = 0.46 * sin(2.0 * t - 6.0 * z) + 0.64 * z;
        var breath: f32 = 0.5 + 0.5 * cos(3.0 * t + 10.0 * z);
        var drift: vec2f = vec2f(0.207 * cos(2.0 * t + 5.8 * z), 0.104 * sin(3.0 * t + 7.0 * z));
        var q: vec2f = rot(eye, curl + 0.29 * mid) * exp(4.37 * z - 1.49) + drift;
        var rise: f32 = q.y + 0.14 * sin(3.2 * q.x + 3.0 * t - 6.0 * z);
        var opening: f32 = 0.43 + 0.29 * breath + 0.106 * bass;
        var r: f32 = length(vec2f(q.x * 0.88, rise / opening));
        var d: f32 = r - 0.97 + 0.092 * cos(4.0 * q.x - 2.0 * t + z * 5.2);
        var weave: f32 = 34.0 * q.x + 5.2 * sin(4.1 * q.y + 6.0 * z - 2.0 * t) + 3.8 * mid;
        var warp: f32 = cos(weave + 4.6 * d);
        var weft: f32 = cos(weave - 7.2 * d + 2.0 * t);
        var skin: f32 = d - 0.027 * warp;
        var light: f32 = 6.3 * q.x - 3.9 * q.y + 3.0 * t + 7.0 * z;
        var glint: f32 = ridge(cos(light));
        var silk: f32 = 0.43 + 0.31 * warp + 0.21 * weft;
        var membrane: f32 = bell(4.6 * (skin - 0.052));
        var tint: f32 = 0.089 + 0.103 * sin(light + 2.4 * skin);
        var shell: vec3f = pigment(tint) * membrane * (0.12 + silk * 0.62 + 0.71 * glint);
        shell += pigment(-0.179) * (0.31 + 0.66 * ridge(weft)) * membrane;
        shell += enamel(skin, 0.023 + 0.011 * bass, 0.163, light) * (0.39 + 0.41 * silk);
        shell += neon(d + 0.118 + 0.055 * weft, 0.007, 0.31) * (0.15 + 0.83 * glint);
        var pearl: f32 = length(vec2f(skin - 0.113, 0.154 * sin(weave * 0.5)));
        shell += neon(pearl, 0.012 + 0.009 * treble, 0.389) * (0.31 + glint);
        shell += vec3f(0.66 * membrane * silk * glint);
        var thread: f32 = skin - 0.172 - 0.027 * cos(weave - 3.0 * t);
        shell += neon(thread, 0.004, -0.227) * silk * 0.44;
        var feather: f32 = 0.22 * cos(3.17 * q.x - 2.0 * t) + d;
        var stitch: f32 = ridge(cos(17.0 * feather + 1.4 * weft));
        shell += pigment(0.316) * stitch * membrane * (0.13 + 0.37 * glint);
        shell += pigment(0.12) * bell(31.0 * (feather + 0.25)) * ridge(warp) * 0.57;
        col *= 1.0 - gate * (0.66 + 0.19 * silk) * membrane;
        col += gate * (1.07 - 0.944 * z) * shell;
        // Keep the same glint on each passing layer when the stack recycles.
        var layerNo: f32 = floor(fract((10.0 * z + advance + 0.25) / 13.0) * 13.0);
        var dustGrid: vec2f = q * 5.9 + 0.18 * vec2f(cos(t + layerNo), sin(2.0 * t - layerNo));
        var tileSeed: vec3f = vec3f(floor(dustGrid), layerNo);
        var flicker: vec3f = fract(tileSeed * vec3f(0.195, 0.287, 0.417) + vec3f(0.359, 0.73, 0.26));
        flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3f(8.17, 5.9, 12.4)));
        var speck: vec2f = fract(dustGrid) - vec2f(0.18) - 0.64 * flicker.xy;
        var radiusDust: f32 = 0.042 * (0.43 + 0.86 * flicker.z);
        var blur: f32 = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
        var profile: f32 = (length(speck * vec2f(1.32, 0.58))) / (radiusDust + blur);
        var coverDust: f32 = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
        var twinkle: f32 = smoothstep(0.53, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
        col += (pigment(0.354) + vec3f(0.39)) * gate * coverDust * twinkle * (0.65 + treble) * (1.0 - smoothstep(0.46, 0.76, z));
    }

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
