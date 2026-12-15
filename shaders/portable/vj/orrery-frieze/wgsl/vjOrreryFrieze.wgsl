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

// A spherical surface with a moving band of reflected light and a dark limb.
fn pearlLight(st: vec2f, tint: f32, t: f32) -> vec3f {
    var r2: f32 = dot(st, st);
    var z: f32 = sqrt(max(0.0, 1.0 - r2));
    var n: vec3f = vec3f(st, z);
    var lamp: vec3f = normalize(vec3f(-0.7 + 0.49 * sin(t), 0.78, 0.6));
    var incidence: f32 = max(dot(n, lamp), 0.0);
    var reflected: vec3f = 2.0 * z * n - vec3f(0.0, 0.0, 1.0);
    var band: f32 = reflected.y + 0.19 * cos(t + reflected.x * 4.6);
    var spec: f32 = max(dot(reflected, lamp), 0.0);
    var rim: f32 = 1.0 - z;
    var body: vec3f = pigment(tint + 0.08 * band) * (0.036 + 0.4 * incidence);
    body += pigment(tint + 0.32) * (0.48 + 0.5 * sin(t + st.x * 3.0)) * rim * rim;
    body += (vec3f(0.29) + pigment(tint - 0.12)) * (0.6 * bell(18.0 * band) + 3.5 * pow(spec, 39.0));
    return body;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var windowUV: vec2f = p;

    // Track a moving row of clockwork planets along their undulating equator.
    p.x -= 3.552 * t / TAU;
    p.y -= 0.22 * sin(p.x * TAU / 3.552 - t);

    var q: vec2f = p / (1.184 * 0.716);
    q.y *= 1.22;
    var weight: f32 = 1.0;
    for (var i: i32 = 0; i < 7; i++) {
        var k: f32 = f32(i);
        q.x = abs(cell(q.x * 0.716)) / 0.716;
        q.y = abs(q.y) - (0.43 + 0.12 * bass);
        q = rot(q, 0.33 + 0.31 * sin(2.0 * t) + 0.25 * mid) * 1.58;
        var d: f32 = abs(length(q) - 0.485) - 0.055;
        var s: f32 = q.x + 2.0 * q.y;
        var tint: f32 = k * 0.11 + 0.15 * cos(s);
        var spark: f32 = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * treble) * neon(d, 0.025 + 0.023 * treble, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += weight * pigment(tint) * bell(9.0 * d) * pulse(8.0 * s + t);
        weight *= 0.78;
    }
    var axis: f32 = cell(p.x / 1.184) * 1.184;
    var track: f32 = length(vec2f(axis, 0.69 * p.y)) - 0.552;
    col *= 0.38 * (1.0 - smoothstep(0.89, 1.03, abs(p.y)));
    col += enamel(track, 0.031, 0.04, 5.0 * axis - t) + neon(length(vec2f(axis, p.y)) - 0.055, 0.012, 0.29);

    var dial: vec2f = vec2f(axis, 0.69 * p.y);
    var wheel: f32 = floor(p.x / 1.184 + 0.5);
    // The row moves by three wheel pitches per turn.
    var spin: f32 = 3.0 * t + TAU * (wheel / 3.0);
    var bearing: f32 = atan2(dial.y, dial.x + 0.00001);
    var dialRadius: f32 = length(dial);
    var cut: f32 = cos(36.0 * bearing - 12.0 * spin);
    var gear: f32 = max(abs(dialRadius - 0.487) - 0.036, 0.012 * (0.13 - cut));
    var spoke: f32 = max(0.12 * abs(sin(3.0 * bearing + 3.0 * spin)) - 0.017, dialRadius - 0.47);
    var works: f32 = min(gear, spoke);
    col *= 0.22 + 0.78 * smoothstep(-0.007, 0.014, works);
    col += pigment(0.23) * bell(207.0 * works) * (0.16 + ridge(cos(bearing - t)));
    col = mix(pearlLight(dial / 0.149, 0.45, spin), col, smoothstep(0.144, 0.153, dialRadius));
    col += enamel(dialRadius - 0.15, 0.008, 0.07, spin + bearing);
    var arm: vec2f = rot(dial, spin);
    var moon: f32 = length(arm - vec2f(0.38, 0.0));
    col *= smoothstep(0.065, 0.09, moon);
    col += enamel(moon - 0.092, 0.024, 0.53, arm.x * 9.0 - t);
    col += pigment(0.43) * 1.24 * bell(11.0 * moon);

    col *= 0.76;
    var transmission: f32 = bell(4.5 * dot(col, vec3f(0.28, 0.55, 0.17)));
    col += gallery(rot(windowUV, 0.0), t, 0.198, 8.0) * transmission;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
