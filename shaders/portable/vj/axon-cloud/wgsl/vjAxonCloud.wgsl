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

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    var q: vec2f = vec2f(abs(p.x), p.y) * 0.89;
    var amp: f32 = 0.105 * (0.63 + bass * 0.92);
    for (var i: i32 = 0; i < 4; i++) {
        var k: f32 = f32(i) + 1.0;
        var clock: f32 = t + 0.4 * k + 0.79 * mid;
        q = abs(q) - vec2f(0.51, 0.62);
        q = rot(q, 0.32 + 0.14 * sin(clock)) * 1.24;
        q += amp * cos(q.yx * k + vec2f(clock));
        amp *= 0.68;
    }
    var h: f32 = 3.7 * (q.y + 0.6 * q.x);
    var s: f32 = q.x * 5.0 + sin(t);
    // Reconstruct a relief normal from the warped film and light it in screen space.
    var slope: vec2f = vec2f(dpdx(h), dpdy(h)) * (resolution.y * zoom * 0.08);
    var n: vec3f = normalize(vec3f(slope.x, abs(slope.y), 1.0));
    var spec: f32 = ridge(dot(n, normalize(vec3f(0.42 * sin(t), 0.84, 0.52))));
    var edge: f32 = 1.0 - n.z;
    var luster: f32 = pulse(3.0 * h + t) * (0.15 + 0.8 * edge);
    var ink: f32 = 0.5 + 0.5 * cos(1.13 * s + t);
    var shift: f32 = 0.083 * sin(0.67 * h + 0.42 * cos(s));
    col = pigment(shift) * (0.18 + 1.22 * luster + 0.66 * spec) * ink;
    col += pigment(0.173 - 0.53 * shift) * (0.093 + 1.64 * spec * spec + 0.54 * edge) * (1.0 - ink);
    col += vec3f(0.43 * spec * spec * spec);
    var groove: f32 = cell(h * 0.79 + 0.17 * sin(t));
    col += neon(groove, 0.013 + 0.024 * treble, 0.173 + shift) * (0.113 + 0.55 * ridge(sin(s - t)));
    var thread: f32 = h - 0.23 * cos(s);
    var node: f32 = length(vec2f(thread, q.x - 0.41 * sin(t)));
    col *= 0.27 + 0.42 * bell(3.2 * thread);
    col += (0.49 + 0.57 * treble) * neon(thread, 0.043, 0.0);
    col += (0.91 + 1.63 * treble) * neon(node, 0.049, 0.41);

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    var rgb: vec3f = vec3f(1.0) - exp(-max(col, vec3f(0.0)));
    var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
    var alpha: f32 = mix(peak, 1.0, backdrop);
    return vec4f(rgb, alpha);
}
