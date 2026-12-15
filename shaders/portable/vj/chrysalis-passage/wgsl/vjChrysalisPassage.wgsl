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
    for (var i: i32 = 0; i < 10; i++) {
        var z: f32 = (9.0 - f32(i) + fract(-1.0 * t / TAU)) / 10.0;
        var gate: f32 = smoothstep(0.0, 0.16, z) * (1.0 - smoothstep(0.76, 1.0, z));
        var u: f32 = TAU * z;
        var q: vec2f = p * exp(4.3 * z - 1.7);
        q = rot(q, 0.3 * sin(t + u) + mid * cos(4.0 * z));
        var d: f32 = length(vec2f(q.x, q.y * 1.8)) - 1.0 + 0.16 * cos(3.0 * q.x + u + t);
        d -= 0.024 * cos(23.0 * q.x + 2.0 * t);
        var light: f32 = q.x * 11.0 + q.y * 2.0 + u;
        var glass: vec3f = enamel(d, 0.032 + 0.029 * bass, 0.21 * z + 0.035 * sin(light), light);
        var chase: f32 = ridge(cos(light - 2.0 * t));
        glass += (0.16 + 0.83 * chase) * neon(abs(d) - 0.082, 0.006 + 0.008 * treble, 0.27 - 0.12 * z);
        var weave: f32 = 40.0 * q.x + 8.0 * sin(6.0 * q.y + u + t);
        glass += pigment(0.09 + 0.03 * sin(weave)) * (0.11 + 0.56 * ridge(cos(weave))) * bell(4.6 * d);
        glass += 0.36 * neon(d + 0.16 + 0.032 * cos(weave), 0.008, 0.22);
        var housing: f32 = 1.0 - smoothstep(0.11, 0.19, abs(d));
        col *= 1.0 - 0.94 * housing * gate;
        col += gate * (1.33 - 1.18 * z) * glass;
    }
    col += neon(length(p) - 0.037, 0.006, 0.06) + pigment(0.13) * bell(26.0 * length(p));

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    var rgb: vec3f = vec3f(1.0) - exp(-max(col, vec3f(0.0)));
    var peak: f32 = max(rgb.r, max(rgb.g, rgb.b));
    var alpha: f32 = mix(peak, 1.0, backdrop);
    return vec4f(rgb, alpha);
}
