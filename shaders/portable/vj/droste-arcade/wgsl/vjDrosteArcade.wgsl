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

// Integer cell IDs keep the same lights in view when the camera reverses.
fn seedAt(id: vec2f) -> f32 {
    var x: u32 = u32(i32(id.x)) * 1597334677u + u32(i32(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

// Recessed wall panels, grilles, and travelling lights at successive depths.
fn gallery(uv: vec2f, t: f32, tint: f32, corners: f32) -> vec3f {
    var ray: vec2f = rot(uv, 0.19 * sin(t));
    var a: f32 = atan2(ray.y, ray.x + 0.000001);
    var sector: f32 = TAU / corners;
    var local: f32 = fract(a / sector + 0.5) - 0.5;
    var span: f32 = max(0.045, length(ray) * cos(sector * local));
    var travel: f32 = 2.6 / span + 0.77 * sin(t);
    var panel: vec2f = vec2f((local + floor(a / sector + 0.5)) * 5.0, travel);
    var id: vec2f = floor(panel);
    id.x = fract(id.x / (5.0 * corners)) * (5.0 * corners);
    var depth: f32 = seedAt(floor(id + vec2f(0.1)));
    var seam: vec2f = abs(fract(panel) - vec2f(0.5));
    var gap: f32 = max(seam.x, seam.y);
    var light: f32 = ridge(cos(2.0 * travel - 5.0 * t));
    var gate: f32 = smoothstep(0.24, 0.84, span);
    var groove: f32 = bell(71.0 * (gap - 0.435));
    var slit: f32 = bell(131.0 * (seam.x - 0.33)) * step(0.68, depth);
    var plate: vec3f = pigment(tint + 0.27 * depth) * (0.046 + 0.28 * depth * depth) * (1.0 - smoothstep(0.43, 0.5, gap));
    plate += pigment(tint + 0.39) * (0.054 + 0.42 * light) * groove;
    plate += (pigment(tint + 0.17) + vec3f(0.31)) * (0.21 + 1.84 * light) * slit;
    return plate * gate;
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var windowUV: vec2f = p;

    var q: vec2f = rot(vec2f(0.69, 1.0) * p, t) + vec2f(0.21 * sin(t), -0.17 * cos(2.0 * t));
    var weight: f32 = 1.0;
    for (var i: i32 = 0; i < 12; i++) {
        var k: f32 = f32(i);
        q = rot(q - vec2f(0.171 + bass * 0.081, 0.0), 0.4 + 0.14 * mid + 0.29 * cos(2.0 * t)) * 1.22;
        var d: f32 = abs(box(q, vec2f(1.07 + 0.16 * bass, 0.67)) - 0.08) - 0.056;
        var s: f32 = q.x - q.y;
        var tint: f32 = k * 0.075 + 0.052 * cos(s);
        var spark: f32 = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * treble) * neon(d, 0.008 + 0.007 * treble, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += weight * enamel(d, 0.031, tint + 0.1, 3.0 * t + q.y) * 0.89;
        var side: f32 = max(abs(q.x) / 1.07, abs(q.y) / 0.67);
        var rail: f32 = ridge(cos(11.0 * side + 2.0 * t - k));
        col += weight * pigment(tint + 0.21) * (0.052 + 0.19 * rail) * bell(6.0 * d);
        var molding: f32 = abs(d + 0.046);
        var bulbs: f32 = length(vec2f(0.17 * cell(side * 6.0), d + 0.038));
        var chase: f32 = 0.25 + 0.75 * ridge(cos(9.0 * side + 4.0 * t - k));
        col += (vec3f(0.32) + pigment(tint + 0.42)) * weight * (3.2 * chase * bell(59.0 * bulbs) + 0.38 * bell(146.0 * molding));
        weight *= 0.93 * (0.059 + 0.941 * smoothstep(-0.01, 0.116, d));
    }
    col += 0.44 * pigment(0.19) * bell(2.0 * length(p));

    var transmission: f32 = bell(4.5 * dot(col, vec3f(0.28, 0.55, 0.17)));
    col += gallery(rot(windowUV, 0.35), t, 0.271, 4.0) * transmission;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
