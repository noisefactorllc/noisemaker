const nmExtendedColor: bool = false;

// Linear Display P3 to linear sRGB (D65).
fn nmP3Linear(c: vec3f) -> vec3f {
    return vec3f(dot(c.rg, vec2f(1.22493995, -0.224940095)),
                dot(c.rg, vec2f(-0.042056822, 1.04205693)),
                dot(c, vec3f(-0.019637657, -0.078635984, 1.09827363)));
}

@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

@group(0) @binding(10) var inputSampler: sampler;
@group(0) @binding(11) var inputTex: texture_2d<f32>;

const TAU: f32 = 6.28318530718;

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
    if (nmExtendedColor) { return nmP3Linear(dye * dye + vec3f(0.016, 0.008, 0.028)); }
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

    // Mirror at the source edges before shading in straight color.
    var seam: f32 = p.x - 0.83 * sin(2.9 * p.y + 2.0 * t) - 0.45 * cos(t) - 0.17 * cos(7.0 * p.y - 3.0 * t);
    var amount: f32 = smoothstep(-0.05, 0.05, seam);
    var q: vec2f = mix(p, vec2f(-p.x, p.y) * (1.15 + 0.26 * cos(2.0 * t) + 0.41 * bass), amount);
    q += (0.29 + mid * 0.28) * vec2f(cos(7.0 * seam + t), sin(t)) * bell(6.0 * seam);
    var curl: f32 = sin(18.0 * p.y + 4.0 * t + 2.1 * sin(7.0 * p.y - t));
    var veil: f32 = abs(seam) - 0.135 - 0.059 * curl;
    q += vec2f(curl, 0.71 * cos(t + 12.0 * p.y)) * bell(21.0 * veil) * (0.071 + 0.064 * mid);
    var ratio: vec2f = vec2f(resolution.y / resolution.x, 1.0);
    var sourceUV: vec2f = vec2f(0.5) + q * ratio * 0.5;
    var uv: vec2f = vec2f(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2f(1.0));
    var sampleColor: vec4f = textureSample(inputTex, inputSampler, uv);
    var base: vec3f = sampleColor.rgb / max(sampleColor.a, 0.000001);
    var luma: f32 = dot(base, vec3f(0.2126, 0.7152, 0.0722));
    var boundary: f32 = seam;
    var tint: f32 = 0.169 * luma + 0.067 * sin(t);
    var ink: f32 = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.11 + 0.43 * treble);
    col *= mix(vec3f(1.24, 0.82, 0.66), vec3f(0.57, 1.09, 1.27), amount);
    var hair: f32 = abs(seam) - 0.193 - 0.127 * sin(12.0 * q.y - t);
    col += neon(hair, 0.006, 0.19) * (0.33 + 0.54 * treble);
    col += enamel(boundary, 0.036, 0.016 + 0.463 * amount, t + 4.0 * p.y);

    var bead: f32 = ridge(cos(11.0 * p.y - 7.0 * t + sin(5.0 * p.y + t)));
    col += pigment(0.44) * (0.32 + 1.83 * bead) * bell(25.0 * hair);

    var bank: f32 = abs(veil + 0.031) - 0.021;
    var mercury: f32 = ridge(cos(15.0 * p.y + t + curl));
    col *= 0.24 + 0.76 * smoothstep(-0.023, 0.017, bank);
    col += (pigment(0.51 * amount - 0.11) + vec3f(0.16)) * bell(97.0 * bank) * (0.14 + 1.37 * mercury);
    col += vec3f(1.53 * bell(74.0 * veil) * bead * bead);

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { return vec4f(clamp(col, vec3f(-128.0), vec3f(128.0)), sampleColor.a); }
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), sampleColor.a);
}
