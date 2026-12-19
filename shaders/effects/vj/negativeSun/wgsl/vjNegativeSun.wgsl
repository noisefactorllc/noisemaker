@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn angleOf(v: vec2f) -> f32 {
    return atan2(v.y, v.x + 0.000001);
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

// Fold a glowing dust lane back into shadow before adding the nearer stars.
fn nebula(uv: vec2f, t: f32, tint: f32) -> vec3f {
    var lane: vec2f = rot(uv, 0.52) + vec2f(0.11 * sin(t - 1.73 * uv.y), 0.06);
    var folds: f32 = vaporAt(lane * vec2f(1.6, 2.7) + vec2f(cos(2.0 * t - 1.71 * lane.y), sin(t + 1.13 * lane.x)) * 0.47);
    var strand: f32 = lane.y + 1.31 * (folds - 0.48) - 0.21 * sin(2.5 * lane.x + t);
    var gas: f32 = vaporAt(lane * vec2f(4.7, 8.1) + vec2f(3.0 * folds, strand));
    var rim: f32 = bell(8.1 * strand) * smoothstep(0.27, 0.83, gas);
    var light: vec3f = pigment(tint + 0.27 * folds) * (0.093 + 1.38 * rim) * gas;
    light += pigment(tint - 0.28) * bell(14.0 * (strand + 0.12)) * (0.18 + gas * gas);
    light += pinlights(lane, 27.0, t, tint, 0.0) * (0.81 - 0.6 * gas);
    light *= 0.16 + 0.84 * smoothstep(0.18, 0.55, gas);
    light += pinlights(uv + vec2f(0.34, 0.0), 8.0, t, tint + 0.31, 0.007);
    return light;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var windowUV: vec2f = p;

    p.x -= 0.53 * sin(t);
    p.y += 0.18 * sin(2.0 * t);

    var q: vec2f = p * (1.24 + 0.18 * cos(2.0 * t));
    var weight: f32 = 1.0;
    for (var i: i32 = 0; i < 9; i++) {
        var k: f32 = f32(i);
        q = rot(q / max(0.19, dot(q, q)), 0.42 * sin(t) + 0.64 * 0.24f);
        q.x = abs(q.x) - 0.77 - 0.25 * 0.18f;
        var d: f32 = max(abs(q.x) - 0.29, abs(q.y) - 0.51);
        var s: f32 = q.x + q.y + 0.5 * k;
        var tint: f32 = k * 0.107 + 0.052 * cos(s);
        var spark: f32 = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * 0.16f) * neon(d, 0.012 + 0.011 * 0.16f, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += 0.16f * weight * 0.47 * neon(d - 0.07, 0.011, tint + 0.1);
        weight *= 0.77;
    }
    var sun: f32 = length(p) - 0.56 - 0.13 * cos(2.0 * t) - 0.08 * 0.18f;
    var coast: f32 = sun + 0.024 * sin(17.0 * angleOf(p) + t);
    col *= 0.04 + 0.96 * smoothstep(-0.04, 0.021, sun);
    col += pigment(0.47) * 0.08 * (1.0 - smoothstep(-0.09, 0.0, sun));
    col += enamel(sun, 0.043, 0.45, 4.0 * p.y + t) + (0.2 + 0.16f) * neon(coast + 0.083, 0.009, 0.26);

    var arc: f32 = angleOf(p) + 1.2 * length(p);
    var flare: f32 = ridge(cos(13.0 * arc - 6.0 * t + sin(8.0 * arc + 2.0 * t)));
    col += pigment(0.38 + 0.14 * sin(arc + t)) * bell(6.0 * sun) * (0.33 + 1.79 * flare);

    var transmission: f32 = bell(4.5 * dot(col, vec3f(0.28, 0.55, 0.17)));
    col += nebula(rot(windowUV, 2.82), t, 0.46) * transmission;

    // Defocus increases as the nearest motes sweep across the focal plane.
    var flowUV: vec2f = windowUV + vec2f(0.16 * sin(2.0 * t - 1.37 * windowUV.y), 0.21 + 0.05 * cos(t));
    var motes: f32 = 0.46 + 0.64 * 0.16f + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Reconstruct the surface normal before the front half of the ring.
    var uv: vec2f = p / (length(p) - sun);
    var n: vec3f = vec3f(uv, sqrt(max(0.0, 1.0 - dot(uv, uv))));
    var world: vec2f = rot(n.xz, 0.41 * sin(t + 2.11 * n.y));
    var density: f32 = vaporAt(4.27 * vec2f(world.x, n.y) + world.y);
    var rim: f32 = 1.0 - n.z;
    var sunrise: f32 = ridge(dot(n, normalize(vec3f(cos(t), 0.52, -0.19))));
    var obsidian: vec3f = pigment(0.572 + density * 0.22) * (0.013 + 0.193 * density * rim + 0.06 * n.y);
    obsidian += pigment(0.337) * (0.11 + 0.16f + 1.27 * density) * (ridge(rim) + sunrise);
    col = mix(col, obsidian, 1.0 - smoothstep(-0.031, -0.008, sun));

    // Intersect the tilted sheet on opposite sides of the eclipse.
    var radius: f32 = length(p) - sun;
    var orbit: vec2f = rot(p, 0.32 + 0.13 * sin(t));
    orbit.y *= 2.72 + 0.81 * cos(2.0 * t);
    var radial: f32 = length(orbit);
    var azimuth: f32 = angleOf(orbit);
    var filament: f32 = sin(35.0 * radial + 4.0 * azimuth - 5.0 * t + 1.39 * sin(t - 6.73 * radial + 3.0 * azimuth)) + 0.41 * cos(94.0 * radial - 7.0 * azimuth + 8.0 * t);
    var dust: f32 = vaporAt(rot(orbit, 0.41 * sin(2.0 * t - 3.17 * length(orbit))) * 4.0);
    var plume: f32 = 0.27 + dust * dust * (3.7 + 2.12 * filament);
    var lane: f32 = radial - 1.49 * radius;
    var heat: f32 = ridge(cos(azimuth + 1.1 * sin(t)));
    var ring: vec3f = (pigment(0.12 + 0.14 * filament + 0.22 * dust) + vec3f(0.12 + 0.28 * heat)) * plume;
    ring *= (0.46 + 1.37 * heat + 0.18f) * (bell(3.2 * lane) + 1.9 * bell(33.0 * lane));
    ring *= smoothstep(0.03, 0.18, radial - radius);
    col += ring * smoothstep(-0.01, 0.01, orbit.y);
    col *= 0.007 + 0.993 * smoothstep(-0.082, 0.001, sun);
    col += pigment(0.48) * bell(112.0 * (sun + 0.042)) * (0.46 + 1.47 * flare);
    col += ring * (1.0 - smoothstep(-0.01, 0.01, orbit.y));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
