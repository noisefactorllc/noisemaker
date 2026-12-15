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

fn segment(v: vec2f, a: vec2f, b: vec2f) -> f32 {
    var axis: vec2f = b - a;
    var h: f32 = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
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
    var sway: f32 = 0.48 * sin(t + 2.48) + 0.22 * sin(2.0 * t);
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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var windowUV: vec2f = p;
    windowUV.x = windowUV.x * 0.85;

    // The canopy leads the trunk. Ripples move away from its root.
    var ripple: f32 = length((p + vec2f(0.0, 0.76)) * vec2f(1.0, 5.8));
    var water: f32 = ridge(cos(18.0 * ripple - 5.0 * t));
    col += pigment(0.13) * (0.13 + 0.91 * water) * bell(1.73 * ripple);
    var altitude: f32 = p.y + 0.76;
    p.x -= 0.24 * altitude * sin(t + 1.5 * altitude);
    p.y -= 0.12 * altitude * cos(2.0 * t);
    var pollen: f32 = ridge(cos(21.0 * p.x + sin(9.0 * p.y + t))) * ridge(cos(24.0 * p.y - 5.0 * t + 4.0 * sin(p.x * 3.0)));
    col += pigment(0.4) * (0.022 + pollen * (0.08 + 0.23 * treble)) * bell(p.x * 1.3);

    var q: vec2f = p + vec2f(0.0, 0.753);
    var weight: f32 = 1.0;
    for (var i: i32 = 0; i < 10; i++) {
        var k: f32 = f32(i);
        q = vec2f(abs(q.x), q.y - 0.49) * 1.43;
        q = rot(q, 0.68 + 0.14 * bass + (0.34 + 0.08 * mid) * sin(2.0 * t - 0.81 * k));
        var d: f32 = segment(q, vec2f(0.0), vec2f(0.0, 0.47));
        var s: f32 = q.y + t;
        var tint: f32 = k * 0.05 + 0.09 * sin(3.0 * t - k) + 0.052 * cos(s);
        var spark: f32 = ridge(cos(7.0 * q.y - 4.0 * t + k * 1.8));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.58 + 2.0 * spark + 0.37 * treble) * neon(d, 0.032 + 0.016 * treble, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += weight * (0.78 + 1.5 * treble) * neon(length(q - vec2f(0.0, 0.47)), 0.038, tint + 0.16);
        weight *= 0.939;
    }
    var trunk: f32 = segment(p, vec2f(0.0, -0.77), vec2f(0.0, -0.263));
    col += enamel(trunk - 0.017, 0.019, 0.04, 6.0 * p.y - t);
    col += neon(length((p + vec2f(0.0, 0.76)) * vec2f(1.0, 0.64)) - 0.057, 0.01, 0.17);
    col += pigment(0.27) * 0.41 * bell(7.0 * length(p + vec2f(0.0, 0.76)));

    var transmission: f32 = bell(4.5 * dot(col, vec3f(0.28, 0.55, 0.17)));
    col += bank(windowUV, t, 0.15) * transmission;
    // Carry the tree light along the water instead of drawing over the trunk.
    var waterline: f32 = windowUV.y + 0.73;
    var chop: f32 = densityAt(vec2f(windowUV.x * 13.0 + 1.4 * sin(t), waterline * 134.0 + 3.1 * cos(t)));
    var wake: f32 = windowUV.x + (chop - 0.5) * (0.16 + 1.4 * abs(waterline));
    var pond: vec3f = pigment(0.14 + 0.17 * chop) * bell(8.0 * wake) * (0.49 + bass + 1.2 * water);
    pond += pigment(0.36) * bell(4.0 * wake) * ridge(chop) * 2.6;
    col = mix(0.29 * col + pond, col, smoothstep(-0.071, 0.01, waterline));
    for (var j: i32 = 0; j < 3; j++) {
        var h: f32 = f32(j);
        var side: f32 = sign(windowUV.x);
        var shoot: f32 = windowUV.y + 0.92 - 0.16 * h;
        var sway: f32 = (0.13 + 0.052 * h) * sin(2.0 * t + 3.4 * shoot + h + side);
        var stalk: f32 = abs(windowUV.x) - 1.14 - 0.192 * h - shoot * sway + 0.17 * sin(4.0 * shoot + h);
        var tip: f32 = shoot - 0.82 - 0.127 * sin(t + h + side);
        var leaf: f32 = abs(cell(5.1 * shoot - abs(stalk) * 2.4)) - 0.146;
        var reed: f32 = max(tip, min(abs(stalk) - 0.021, max(0.22 * leaf, abs(stalk) - 0.14 + 0.09 * shoot)));
        col *= mix(0.06, 1.0, smoothstep(-0.014, 0.018, reed));
        col += pigment(0.23 + 0.08 * h) * bell(156.0 * reed) * (0.12 + 0.55 * water + 0.47 * ridge(cos(4.7 * tip + 2.0 * t)));
    }

    // Defocus increases as the nearest motes sweep across the focal plane.
    var flowUV: vec2f = windowUV + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
