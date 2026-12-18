@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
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
    for (var j: i32 = 0; j < 4; j++) {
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

fn bedAt(q: vec2f) -> f32 {
    var u: f32 = q.x + 0.74 * sin(q.y * 0.87);
    var g: f32 = 0.36 * densityAt(q * 1.341) + 0.191 * densityAt(q * 3.67);
    var fault: f32 = sin(2.74 * u + 0.271 * q.y + 1.47 * g);
    var plate: f32 = smoothstep(0.03, 0.62, abs(fault));
    return g + plate * (0.371 + 0.44 * g + 0.298 * sin(q.y + u));
}

fn terrain(sky: vec3f, p: vec2f, t: f32, lamp: vec3f, flash: f32) -> vec3f {
    var ro: vec3f = vec3f(1.149 * cos(t), 1.38 + 0.146 * sin(2.0 * t), 1.37 * sin(t));
    var ray: vec3f = normalize(vec3f(p.x, p.y - 0.138, 1.38));
    if (rigChanged()) {
        ro = rigOrigin(ro, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.3);
        ray = rigDirection(normalize(vec3f(ray.xy * rigFov(), ray.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    if (ray.y > 0.154) { return sky; }
    var d: f32 = 0.16;
    var prev: f32 = 0.0;
    var gap: f32 = 1.0;
    for (var i: i32 = 0; i < 46; i++) {
        var samplePos: vec3f = ro + d * ray;
        gap = samplePos.y - bedAt(samplePos.xz);
        if (gap <= 0.0 || d > 17.0) { break; }
        prev = d;
        d += clamp(0.41 * gap, 0.043 + 0.009 * d, 0.29 + 0.049 * d);
    }
    if (gap > 0.0 || d > 17.0) { return sky; }
    for (var i: i32 = 0; i < 5; i++) {
        var midD: f32 = 0.5 * (d + prev);
        var q: vec3f = ro + midD * ray;
        if (q.y > bedAt(q.xz)) { prev = midD; } else { d = midD; }
    }
    var hit: vec3f = ro + d * ray;
    var stepN: f32 = 0.009 + d * 0.0013;
    var e: vec2f = vec2f(stepN, 0.0);
    var dx: f32 = bedAt(hit.xz + e) - bedAt(hit.xz - e);
    var dz: f32 = bedAt(hit.xz + e.yx) - bedAt(hit.xz - e.yx);
    var n: vec3f = normalize(vec3f(-dx, 2.0 * stepN, -dz));
    var sun: vec3f = normalize(lamp);
    var shade: f32 = smoothstep(-0.17, 0.18, hit.y + 0.71 * sun.y - bedAt(hit.xz + 0.71 * sun.xz));
    var key: f32 = max(dot(sun, n), 0.0) * shade;
    var hot: f32 = ridge(dot(reflect(ray,n), sun));
    var rim: f32 = 1.0 - clamp(dot(n,-ray), 0.0, 1.0);
    var grain: f32 = densityAt(hit.xz * 19.7 + hit.yy * 3.9);
    var fissure: f32 = bell(17.0 * cell(8.1 * hit.y + 0.18 * grain + 0.31 * sin(3.1 * hit.x)));
    var u: f32 = hit.x + 0.74 * sin(hit.z * 0.87);
    var crack: f32 = bell(18.0 * (hit.y - 0.27 - 0.093 * grain));
    var strike: f32 = ridge(cos(1.4 * u + 3.0 * t - 1.03 * hit.z));
    var rock: vec3f = pigment(0.071) * (0.01 + 0.43 * key + rim * 0.061) * (0.23 + flash * 3.77);
    rock += pigment(0.295) * (0.076 + 1.74 * strike) * (0.42 * fissure + 0.841 * crack);
    rock += vec3f(0.63, 0.76, 1.12) * hot * shade * (0.431 + flash * 3.3);
    var fog: f32 = 1.0 - exp(-0.093 * d);
    var mist: vec3f = 0.31 * sky + pigment(0.12) * (0.147 + 0.193 * flash);
    return mix(mix(rock, mist, fog), sky, smoothstep(8.1, 16.5, d));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var windowUV: vec2f = p;
    windowUV.x = windowUV.x * -1.31;
    var weatherUV: vec2f = windowUV;
    if (rigChanged()) { weatherUV = rigLayerUV(p, 1.38, 9.0) * vec2f(-1.31, 1.0); }

    var q: vec2f = p;
    q.x -= 4.0 * t / (0.49 * TAU);
    q.y += 0.3 * sin(2.2 * p.x + 2.0 * t) + 0.13 * sin(4.0 * p.x - 3.0 * t);
    var weight: f32 = 1.0;
    for (var i: i32 = 0; i < 9; i++) {
        var k: f32 = f32(i);
        q.x = abs(cell(0.49 * q.x)) * 2.0 - 0.44;
        q.y = abs(q.y) - 0.21 - 0.13 * bass;
        q = rot(q, (0.23 + mid * 0.32) * cos(t + k)) * 1.62;
        var d: f32 = q.y - 0.47 * abs(q.x) + 0.036 * sin(q.x * 32.0 + t);
        var s: f32 = k * 0.3 + q.x;
        var tint: f32 = k * 0.112 + 0.083 * cos(s);
        var spark: f32 = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * treble) * neon(d, 0.018 + 0.011 * treble, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += weight * neon(length(vec2f(q.x, d)), 0.043, 0.15) * (0.62 + treble);
        weight *= 0.74;
    }
    var arc: f32 = p.y + 0.3 * sin(2.2 * p.x + 2.0 * t) + 0.13 * sin(4.0 * p.x - 3.0 * t);
    col += neon(abs(arc) - 0.21 - 0.11 * bass - 0.031 * sin(21.0 * p.x + t), 0.009, 0.076);
    col += pigment(0.0) * 0.26 * bell(2.8 * arc);
    col += (treble + 0.31) * neon(arc - 0.013 * cos(48.0 * p.x - 9.0 * t), 0.004, 0.25) * ridge(cos(5.0 * p.x - 7.0 * t));

    var flash: f32 = ridge(cos(2.1 * p.x - 4.0 * t));
    col *= 0.66 + (1.95 + bass) * flash;
    col += pigment(0.52) * flash * bell(5.0 * arc);

    col *= 0.76;
    var transmission: f32 = bell(4.5 * dot(col, vec3f(0.28, 0.55, 0.17)));
    var drift: vec2f = weatherUV + vec2f(0.77 * sin(t), 0.57 * cos(t));
    var storm: f32 = vaporAt(drift * vec2f(2.1, 3.7));
    col += transmission * pigment(0.013 + 0.31 * storm) * (0.123 + 0.651 * flash) * storm;

    // Defocus increases as the nearest motes sweep across the focal plane.
    var nearWindow: vec2f = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2f(windowUV.x / -1.31, windowUV.y), 1.38, 2.9) * vec2f(-1.31, 1.0); }
    var farWindow: vec2f = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2f(windowUV.x / -1.31, windowUV.y), 1.38, 4.35) * vec2f(-1.31, 1.0); }
    var flowUV: vec2f = nearWindow + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2f(0.57 * sin(t), 0.26 * cos(t)), -0.61), 10.0, t, -0.09, 0.012);

    col = terrain(col, p, t, vec3f(0.67 * sin(3.0 * t), 0.67, 0.58), flash);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
