@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;
@group(0) @binding(9) var<uniform> backdrop: f32;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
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

    var q: vec2f = p * 2.0;
    var amp: f32 = 0.176 * (0.63 + bass * 0.92);
    for (var i: i32 = 0; i < 5; i++) {
        var k: f32 = f32(i) + 1.0;
        var clock: f32 = t + 0.4 * k + 0.79 * mid;
        q = q + amp * vec2f(sin(k * q.x + clock + cos(q.y * 2.0)), cos(q.x * 2.8 - clock + k * q.y));
        q = rot(q, 0.21);
        amp *= 0.68;
    }
    var h: f32 = 3.0 * sin(2.1 * q.y - t) + 2.0 * cos(4.0 * q.x + t);
    var s: f32 = q.x * 2.2 + q.y * 2.2;
    // Reconstruct a relief normal from the warped film and light it in screen space.
    var slope: vec2f = vec2f(dpdx(h), dpdy(h)) * (resolution.y * zoom * 0.08);
    var n: vec3f = normalize(vec3f(slope.x, abs(slope.y), 1.0));
    var spec: f32 = ridge(dot(n, normalize(vec3f(0.42 * sin(t), 0.84, 0.52))));
    var edge: f32 = 1.0 - n.z;
    var luster: f32 = pulse(3.0 * h + t) * (0.15 + 0.8 * edge);
    var ink: f32 = 0.5 + 0.5 * cos(1.13 * s + t);
    var shift: f32 = 0.129 * sin(0.67 * h + 0.42 * cos(s));
    col = pigment(shift) * (0.18 + 1.22 * luster + 0.66 * spec) * ink;
    col += pigment(0.26 - 0.53 * shift) * (0.093 + 1.64 * spec * spec + 0.54 * edge) * (1.0 - ink);
    col += vec3f(0.43 * spec * spec * spec);
    var groove: f32 = cell(h * 0.79 + 0.17 * sin(t));
    col += neon(groove, 0.013 + 0.024 * treble, 0.26 + shift) * (0.113 + 0.55 * ridge(sin(s - t)));
    var script: f32 = h + 0.16 * sin(3.0 * s);
    var nib: f32 = ridge(cos(s - 2.0 * t));
    col *= 0.27;
    col += enamel(script, 0.16 + 0.136 * sin(s), 0.097, s - t);
    col += (0.84 + (1.21 + 1.54 * treble) * nib) * neon(script, 0.068, 0.298);

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    var rgb: vec3f = vec3f(1.0) - exp(-max(col, vec3f(0.0)));
    var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
    var alpha: f32 = mix(peak, 1.0, backdrop);
    return vec4f(rgb, alpha);
}
