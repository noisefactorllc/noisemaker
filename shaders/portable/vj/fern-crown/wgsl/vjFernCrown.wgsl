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

fn fold(v: vec2f, count: f32) -> vec2f {
    var a: f32 = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2f(cos(a), abs(sin(a)));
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

// Glints remain inside their cells. The two planes share a camera and drift at different depths.
fn pinlights(uv: vec2f, scale: f32, t: f32, tint: f32, defocus: f32) -> vec3f {
    var q: vec2f = uv * scale;
    var id: vec2f = floor(q);
    var depth: f32 = seedAt(id);
    var orbit: f32 = TAU * seedAt(id + vec2f(11.0, 27.0));
    var center: vec2f = vec2f(0.17) + 0.66 * vec2f(seedAt(id + vec2f(97.0, 0.0)), seedAt(id - vec2f(23.0, 79.0)));
    var wind: vec2f = vec2f(cos(orbit + t), sin(orbit + 2.0 * t));
    var delta: vec2f = fract(q) - center - 0.076 * wind;
    var d: f32 = length(delta);
    var dotSize: f32 = 0.013 + 0.012 * depth;
    var aperture: f32 = max(dotSize + defocus * depth, 1.23 * scale / (resolution.y * zoom));
    var normalized: f32 = d / aperture;
    var transmission: f32 = dotSize / aperture;
    var glint: f32 = 0.36 + 0.64 * ridge(cos(orbit - 2.0 * t));
    var brightness: f32 = 8.0 * depth * depth * depth * glint * transmission * transmission;
    var light: f32 = bell(normalized) * (1.0 - smoothstep(0.035, 0.092, d));
    var rays: f32 = bell(110.0 * delta.x) + bell(110.0 * delta.y);
    light += 0.092 * rays * bell(21.0 * d) * smoothstep(0.8, 1.0, depth);
    return (pigment(tint + 0.21 * depth) + vec3f(0.32)) * light * brightness;
}

// Individual reed crowns pass the camera faster than the illuminated mist.
fn bank(uv: vec2f, t: f32, tint: f32) -> vec3f {
    var sway: f32 = 0.48 * sin(t + 3.72) + 0.22 * sin(2.0 * t);
    var rays: vec2f = vec2f(uv.x + 0.38 * uv.y + 0.34 * sway, uv.y);
    var shaft: f32 = vaporAt(rays * vec2f(4.35, 0.52));
    var light: vec3f = pigment(tint + 0.18 * shaft) * smoothstep(0.12, 0.87, shaft) * (0.32 + 0.37 * uv.y);
    for (var j: i32 = 0; j < 4; j++) {
        var z: f32 = f32(j) * 0.33;
        var x: f32 = uv.x + sway * (0.17 + 0.51 * z * z);
        var lift: f32 = smoothstep(0.29, 1.92, abs(uv.x + 0.31 * sway));
        var h: f32 = uv.y + 0.91 - 0.56 * lift + 0.28 * z;
        var density: f32 = 23.0 - 14.0 * z;
        var phaseX: f32 = (x + 0.09 * h * sin(3.1 * h + 3.7 * x + 2.0 * t)) * density;
        var age: f32 = seedAt(vec2f(floor(phaseX), f32(j)));
        var height: f32 = 0.12 + (0.42 + 0.46 * lift) * age * age;
        var v: f32 = clamp(h / height, 0.0, 1.0);
        var u: f32 = abs(fract(phaseX) - 0.5);
        var blade: f32 = u - 0.049 - (0.093 + 0.31 * age) * sin(3.14 * v);
        var ribs: f32 = ridge(cos(55.0 * h - 9.0 * u + 1.2 * sin(t + x)));
        var edge: f32 = max(blade, (h - height) * 2.2);
        var stem: vec3f = pigment(tint - 0.13 * z) * (0.14 * (1.0 - z) + 0.28 * ribs) * v;
        stem += pigment(tint + 0.18) * 0.53 * bell(15.0 * edge) * v;
        light = mix(light, stem, 1.0 - smoothstep(0.01, 0.055, edge));
        light += (pigment(tint + 0.39) + vec3f(0.12)) * age * age * 1.54 * bell(29.0 * length(vec2f(u, 3.0 * (h - height))));
    }
    return max(light, vec3f(0.0));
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
    windowUV.x = windowUV.x * 1.41;

    p *= 0.82 + 0.19 * cos(2.0 * t);
    p -= vec2f(0.21 * sin(t), 0.13 * cos(t));

    var q: vec2f = fold(rot(1.36 * p, -t / 3.0 + 0.24 * sin(3.0 * t)), 9.0);
    var weight: f32 = 1.0;
    for (var i: i32 = 0; i < 8; i++) {
        var k: f32 = f32(i);
        q = vec2f(q.x - 0.34 + 0.088 * sin(3.0 * t - k), abs(q.y)) * 1.31;
        q = rot(q, -0.38 - 0.37 * bass + (0.32 + 0.14 * mid) * sin(3.0 * t - 0.82 * k));
        var d: f32 = length((q - vec2f(0.24, 0.0)) * vec2f(0.62, 1.84)) - 0.14;
        var s: f32 = q.x * 2.7 + q.y;
        var tint: f32 = k * 0.106 + 0.103 * cos(s);
        var spark: f32 = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * treble) * neon(d, 0.019 + 0.013 * treble, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += weight * (0.45 + treble) * neon(length(q - vec2f(0.406, 0.0)), 0.018, tint + 0.19) * pulse(k - 2.0 * t);
        weight *= 0.85;
    }
    col *= 1.0 - smoothstep(0.841, 1.036, length(p));
    var pearl: f32 = length(fold(rot(p, -t / 3.0 + 0.24 * sin(3.0 * t)), 9.0) - vec2f(0.858 + 0.128 * cos(3.0 * t), 0.0));
    col += (1.32 + treble) * neon(pearl - 0.028, 0.009, 0.26);

    // A second whorl opens behind the crown.
    var radius: f32 = length(p);
    var turn: f32 = atan2(p.y, p.x + 0.00001) - t;
    var bract: vec2f = fold(rot(p, -t / 3.0 + 0.41 * radius + 0.17 * sin(2.0 * t)), 9.0);
    var thorn: f32 = bract.y - 0.048 * (1.0 + cos(13.4 * radius + t));
    var blade: f32 = max(thorn, abs(radius - 0.73) - 0.29);
    col *= 0.18 + 0.82 * smoothstep(-0.025, 0.013, blade);
    col += pigment(0.24) * bell(128.0 * blade) * (0.48 + ridge(cos(3.0 * t + 17.0 * radius)));
    var disk: f32 = 0.207 + 0.037 * sin(3.0 * t) + 0.054 * bass;
    var spiral: f32 = 8.0 * turn + 32.0 * radius;
    var bud: f32 = length(vec2f(cell(spiral / TAU), cell(radius * 15.0 - 5.0 * turn / TAU)));
    var core: vec3f = pearlLight(p / disk, 0.35, t) * 0.35;
    core += pigment(0.12) * (1.36 + treble) * bell(9.2 * bud) * smoothstep(0.02, 0.1, radius);
    col = mix(core, col, smoothstep(-0.022, 0.007, radius - disk));
    col += pigment(0.09) * bell(98.0 * (radius - disk));
    var a: f32 = 9.0 * angleOf(p) - 4.0 * radius + t;
    var leaf: f32 = abs(cos(a)) + 0.6 * abs(radius - 0.92 - 0.14 * sin(3.0 * t - radius));
    col += pigment(0.44 + 0.12 * sin(a)) * bell(6.0 * leaf) * smoothstep(0.18, 0.83, radius);
    col += pigment(0.09) * (0.27 + 0.48 * pulse(3.0 * t)) * bell(4.0 * radius);

    var transmission: f32 = bell(4.5 * dot(col, vec3f(0.28, 0.55, 0.17)));
    col += bank(windowUV, t, -0.14) * transmission;

    // Defocus increases as the nearest motes sweep across the focal plane.
    var flowUV: vec2f = windowUV + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
