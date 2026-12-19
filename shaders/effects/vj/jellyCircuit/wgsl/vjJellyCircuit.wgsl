@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;
@group(0) @binding(9) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(10) var<uniform> viewTanHalfFov: f32;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
fn rigChanged() -> bool {
    return any(viewMatrix[3].xyz != vec3f(0.0, 0.0, -5.0)) ||
        any(viewMatrix[0].xyz != vec3f(1.0, 0.0, 0.0)) ||
        any(viewMatrix[1].xyz != vec3f(0.0, 1.0, 0.0)) ||
        any(viewMatrix[2].xyz != vec3f(0.0, 0.0, 1.0)) ||
        viewTanHalfFov != 0.5773502691896258;
}

fn rigFov() -> f32 {
    return viewTanHalfFov / 0.5773502691896258;
}

fn rigOrigin(eye: vec3f, right: vec3f, up: vec3f, ahead: vec3f, focusDistance: f32) -> vec3f {
    let offset = -viewMatrix[3].xyz;
    let position = vec3f(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    let shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

fn rigDirection(ray: vec3f, right: vec3f, up: vec3f, ahead: vec3f) -> vec3f {
    let localRay = vec3f(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    let worldRay = vec3f(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}

// Cast the program view into a layer at its authored distance from the rest eye.
// Bound the slope at grazing angles and keep the image upright through a dolly.
fn rigLayerUV(film: vec2f, lens: f32, depth: f32) -> vec2f {
    var right: vec3f = vec3f(1.0, 0.0, 0.0);
    var up: vec3f = vec3f(0.0, 1.0, 0.0);
    var ahead: vec3f = vec3f(0.0, 0.0, -1.0);
    var eye: vec3f = rigOrigin(vec3f(0.0), right, up, ahead, 5.0);
    var ray: vec3f = rigDirection(vec3f(film * rigFov(), -lens), right, up, ahead);
    var slope: f32 = lens / max(-ray.z, 0.12 * length(ray));
    return eye.xy * (lens / depth) + ray.xy * slope * max(0.12, 1.0 + eye.z / depth);
}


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
fn nebula(uv: vec2f, t: f32, tint: f32, starUV: vec2f) -> vec3f {
    var lane: vec2f = rot(uv, 0.52) + vec2f(0.11 * sin(t - 1.73 * uv.y), 0.06);
    var folds: f32 = vaporAt(lane * vec2f(1.6, 2.7) + vec2f(cos(2.0 * t - 1.71 * lane.y), sin(t + 1.13 * lane.x)) * 0.47);
    var strand: f32 = lane.y + 1.31 * (folds - 0.48) - 0.21 * sin(2.5 * lane.x + t);
    var gas: f32 = vaporAt(lane * vec2f(4.7, 8.1) + vec2f(3.0 * folds, strand));
    var rim: f32 = bell(8.1 * strand) * smoothstep(0.27, 0.83, gas);
    var light: vec3f = pigment(tint + 0.27 * folds) * (0.093 + 1.38 * rim) * gas;
    light += pigment(tint - 0.28) * bell(14.0 * (strand + 0.12)) * (0.18 + gas * gas);
    light += pinlights(lane, 27.0, t, tint, 0.0) * (0.81 - 0.6 * gas);
    light *= 0.16 + 0.84 * smoothstep(0.18, 0.55, gas);
    light += pinlights(starUV + vec2f(0.34, 0.0), 8.0, t, tint + 0.31, 0.007);
    return light;
}

// A spherical surface with a moving band of reflected light and a dark limb.


@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var windowUV: vec2f = p;

    var lens: vec2f = p - vec2f((0.31 + 0.18 * 0.24f) * cos(t), 0.087 * sin(2.0 * t));
    var q: vec2f = rot(lens, 0.21 * sin(2.0 * t - 2.41 * length(lens))) * (0.78 + 0.13 * cos(3.0 * t));
    var weight: f32 = 1.0;
    for (var i: i32 = 0; i < 9; i++) {
        var k: f32 = f32(i);
        q = abs(q) / max(0.16, dot(q, q)) - vec2f(0.94 + 0.21 * 0.18f, 0.79 + 0.19 * 0.24f);
        q = rot(q, 0.29 * sin(2.0 * t + k));
        var d: f32 = length(q) - 0.43;
        var s: f32 = q.y * 2.0 + t;
        var tint: f32 = k * 0.13 + 0.125 * cos(s);
        var spark: f32 = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * 0.16f) * neon(d, 0.012 + 0.011 * 0.16f, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += weight * 0.84 * enamel(d, 0.073, tint + 0.07, s + t);
        weight *= 0.68 * (0.47 + 0.53 * smoothstep(0.0, 0.13, abs(d)));
    }
    col *= 0.38;
    var ray: vec3f = normalize(vec3f(lens, 2.831));
    var rayEye: vec3f = vec3f(0.0);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 2.831);
        ray = rigDirection(normalize(vec3f(ray.xy * rigFov(), ray.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var best: f32 = 12.0;
    var foremost: vec3f = vec3f(0.0);
    var opacity: f32 = 0.0;
    for (var i: i32 = 0; i < 27; i++) {
        var k: f32 = f32(i);
        var orbit: f32 = k * 2.399963 + 0.77 * sin(t - 0.87 * k);
        var radial: f32 = 0.27 * sqrt(k);
        var incline: f32 = 0.63 * sin(2.0 * t + 0.47 * radial);
        var limb: vec2f = rot(vec2f(radial * sin(orbit), 0.42 * cos(k * 1.31 + 2.0 * t)),incline);
        var centre: vec3f = vec3f(radial * cos(orbit), limb.x, 2.839 + limb.y);
        var size: f32 = 0.134 + 0.166 * (0.5 + 0.5 * cos(k * 3.91 + 2.0 * t + 0.88 * cos(t - k))) + 0.063 * 0.18f;
        if (i == 0) { size = 0.384 + 0.124 * 0.18f; }
        if (rigChanged()) { centre -= rayEye; }
        var along: f32 = dot(centre,ray);
        if (rigChanged() && along <= 0.0) { continue; }
        var delta: vec3f = along * ray - centre;
        var disc: f32 = size * size - dot(delta,delta);
        if (disc > 0.0) {
            var h: f32 = sqrt(disc);
            var n: vec3f = (delta - h * ray) / size;
            var mirror: vec3f = reflect(ray,n);
            var rim: f32 = 1.0 - h / size;
            var tint: f32 = 0.133 + 0.27 * sin(0.871 * k + t);
            var spark: f32 = ridge(dot(mirror, normalize(vec3f(-0.39,0.43,-0.71))));
            var current: f32 = 3.0 * t - 0.85 * k + 2.1 * limb.y;
            var filament: f32 = bell(18.7 * (n.y + 0.11 * sin(7.0 * n.x + 2.37 * n.z - current)));
            var arc: f32 = mirror.x + 0.36 * mirror.y + 0.41 * mirror.z - 0.29 * sin(2.41 * mirror.y - current);
            var ribbon: f32 = bell(12.1 * arc) * (0.26 + 0.74 * smoothstep(0.06, 0.69, -mirror.z));
            var glass: vec3f = pigment(tint) * (0.091 + 1.319 * rim * rim + 0.519 * filament);
            glass += (pigment(tint + 0.231) + vec3f(0.34)) * (1.49 * spark + 0.971 * ribbon);
            glass *= smoothstep(0.0, 0.038, h);
            if (along - h < best) {
                col += foremost * 0.263;
                foremost = glass;
                best = along - h;
                opacity = (0.171 + 0.73 * rim) * smoothstep(0.0, 0.024, h);
            } else { col += glass * 0.261; }
        }
    }
    col = col * (1.0 - opacity) + foremost;

    col *= 0.76;
    var transmission: f32 = bell(4.5 * dot(col, vec3f(0.28, 0.55, 0.17)));
    var cloudWindow: vec2f = windowUV;
    if (rigChanged()) { cloudWindow = rigLayerUV(windowUV, 2.831, 54.0); }
    var starWindow: vec2f = windowUV;
    if (rigChanged()) { starWindow = rigLayerUV(windowUV, 2.831, 11.0); }
    col += nebula(rot(cloudWindow, 4.23), t, 0.14, rot(starWindow, 4.23)) * transmission;

    // Defocus increases as the nearest motes sweep across the focal plane.
    var nearWindow: vec2f = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(windowUV, 2.831, 2.9); }
    var farWindow: vec2f = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(windowUV, 2.831, 4.35); }
    var flowUV: vec2f = nearWindow + vec2f(0.23 * sin(t - 1.71 * nearWindow.y), 0.19 + 0.07 * cos(2.0 * t));
    var motes: f32 = 0.46 + 0.64 * 0.16f + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2f(0.0, 0.26), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
