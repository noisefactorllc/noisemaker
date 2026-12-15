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

    // Sort vaults back to front. A rib interrupts the colored glass behind it.
    var depth: f32 = length(p);
    col = pigment(0.13) * (0.13 * bell(depth * 3.6) + 0.023);
    for (var i: i32 = 0; i < 10; i++) {
        var z: f32 = (9.0 - f32(i) + fract(-t / TAU)) / 10.0;
        var gate: f32 = smoothstep(0.0, 0.15, z) * (1.0 - smoothstep(0.81, 1.0, z));
        var q: vec2f = rot(p, 0.21 * sin(t + z * 4.3) + 0.46 * mid * sin(5.0 * z + t)) * exp(4.28 * z - 1.48);
        q.x = abs(q.x);
        var spring: f32 = 0.23 + 0.08 * sin(t + 2.0 * z);
        var span: f32 = 0.91 + 0.13 * bass;
        var arch: f32 = length(vec2f(q.x + 0.31, max(0.0, q.y + spring))) - span;
        var rib: f32 = abs(arch) - 0.05;
        var lit: f32 = 9.0 * q.y + 6.0 * q.x - 2.0 * t;
        var frame: vec3f = enamel(rib, 0.021, 0.29 * z, lit) + 0.38 * neon(arch, 0.004, 0.42);
        var rosette: vec2f = q - vec2f(span - 0.31, -spring - 0.15);
        var rose: f32 = length(rosette);
        var roseAngle: f32 = angleOf(rosette);
        var spoke: f32 = 0.045 * cos(7.0 * roseAngle + t + 2.0 * z);
        frame += neon(rose - 0.133, 0.009, 0.22) + 0.71 * neon(rose - 0.067 - spoke, 0.006 + 0.006 * treble, 0.47);
        frame += pigment(0.035) * bell(rose * 14.0) * (0.37 + treble);
        var cutoff: f32 = smoothstep(-0.93, -0.62, q.y);
        var stud: f32 = length(vec2f(arch, cell(lit * (3.0 / TAU)) * 0.19));
        frame += neon(stud - 0.009, 0.005, 0.48) * (0.24 + treble);
        var rail: f32 = max(abs(q.y + 0.71), 0.34 - q.x);
        frame += neon(rail, 0.009, 0.075);
        col *= 1.0 - gate * 0.93 * cutoff * (1.0 - smoothstep(0.0, 0.055, rib));
        col += gate * (1.16 - z) * frame * cutoff;
    }
    col += vec3f(0.26, 0.54, 0.95) * bell(45.0 * p.x) * bell(13.0 * p.y);

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    var rgb: vec3f = vec3f(1.0) - exp(-max(col, vec3f(0.0)));
    var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
    var alpha: f32 = mix(peak, 1.0, backdrop);
    return vec4f(rgb, alpha);
}
