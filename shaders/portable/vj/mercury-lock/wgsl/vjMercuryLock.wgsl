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

    // Recycle one layer at a time. Both ends of its orbit fade to zero.
    for (var i: i32 = 0; i < 9; i++) {
        var z: f32 = (8.0 - f32(i) + fract(-1.0 * t / TAU)) / 9.0;
        var gate: f32 = smoothstep(0.0, 0.16, z) * (1.0 - smoothstep(0.76, 1.0, z));
        var u: f32 = TAU * z;
        var q: vec2f = p * exp(4.3 * z - 1.7);
        q = rot(q, t + (0.34 + mid) * sin(u));
        q.y += 0.27 * sin(t + u);
        var d: f32 = min(length(q - vec2f(0.0, 0.24)) - 0.6, box(q + vec2f(0.0, 0.52), vec2f(0.21 + bass * 0.11, 0.62)));
        var light: f32 = 4.0 * q.y - 2.0 * q.x + u;
        var glass: vec3f = enamel(d, 0.032 + 0.029 * bass, 0.21 * z + 0.035 * sin(light), light);
        var chase: f32 = ridge(cos(light - 2.0 * t));
        glass += (0.16 + 0.83 * chase) * neon(abs(d) - 0.082, 0.006 + 0.008 * treble, 0.27 - 0.12 * z);
        var dial: vec2f = q - vec2f(0.0, 0.24);
        var teeth: f32 = cell(32.0 * angleOf(dial) / TAU) * 0.13;
        var tick: f32 = box(vec2f(length(dial) - 0.725, teeth), vec2f(0.039, 0.006));
        var pin: f32 = box(vec2f(abs(q.x) - 0.33 - 0.11 * bass, q.y + 0.72 + 0.17 * cos(t + u)), vec2f(0.05, 0.085));
        glass += neon(min(tick, pin), 0.008, 0.17) * smoothstep(0.38, 0.54, q.y + 0.72) + enamel(pin, 0.022, 0.13, light);
        var housing: f32 = 1.0 - smoothstep(0.13, 0.22, abs(d));
        col *= 1.0 - 0.94 * housing * gate;
        col += gate * (1.33 - 1.18 * z) * glass;
    }

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    var rgb: vec3f = vec3f(1.0) - exp(-max(col, vec3f(0.0)));
    var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
    var alpha: f32 = mix(peak, 1.0, backdrop);
    return vec4f(rgb, alpha);
}
