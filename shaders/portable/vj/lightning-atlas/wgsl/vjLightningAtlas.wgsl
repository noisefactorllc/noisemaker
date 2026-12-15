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

// Project a series of ridges through moving haze. Near spires cross the distant light.
fn basin(uv: vec2f, t: f32, tint: f32, horizon: f32, spires: f32) -> vec3f {
    var path: f32 = 0.67 * sin(t + 8.19) + 0.14 * cos(2.0 * t);
    var sky: vec2f = vec2f(uv.x + 0.14 * path, uv.y - horizon);
    var lamp: vec2f = sky - vec2f(0.77 + 0.34 * sin(t), 0.41 + 0.09 * cos(2.0 * t));
    var ray: f32 = length(lamp);
    var wisps: f32 = vaporAt(sky * vec2f(1.81, 8.14) + vec2f(0.32 * cos(t), 0.24 * sin(t)));
    var sun: f32 = 1.0 - smoothstep(0.146, 0.155, ray);
    var glowColor: vec3f = pigment(tint + 0.33) + vec3f(0.23, 0.12, 0.09);
    var air: vec3f = pigment(tint) * (0.028 + 0.52 * bell(2.76 * sky.y) * (0.38 + wisps));
    air += glowColor * (2.77 * sun + 1.4 * bell(3.3 * ray) + 0.31 * bell(24.0 * lamp.y)) * (0.15 + 1.19 * wisps);
    air += pinlights(sky, 13.0, t, tint, 0.0) * smoothstep(0.13, 0.92, sky.y);
    // Above the tallest ridge only the sky is visible. Below the front
    // ridge the nearer rock is opaque, including at the antialiased edge.
    if (sky.y > 0.78) { return air; }
    for (var j: i32 = 0; j < 4; j++) {
        if (j < 3 && sky.y < -0.33) { continue; }
        var z: f32 = f32(j) / 3.0;
        var x: f32 = uv.x + (0.21 + z * z) * path + 18.16 * z;
        var stepX: f32 = 15.0 - z * 10.0;
        var hill: f32 = 0.0;
        var amp: f32 = 0.31 + 0.13 * z;
        for (var k: i32 = 0; k < 5; k++) {
            hill += amp * abs(2.0 * densityAt(vec2f(x, z + 0.57)) - 1.0);
            x = x * 2.13 + 9.14;
            amp *= 0.54;
        }
        var column: f32 = (uv.x + path * (0.21 + z * z)) * stepX;
        var height: f32 = seedAt(vec2f(floor(column), 17.0 + f32(j)));
        var y: f32 = sky.y + 0.23 * z + 0.09 - hill;
        var tower: f32 = abs(fract(column + 0.17 * y) - 0.5) - 0.21 * height;
        var cut: f32 = min(y, max(tower / stepX, sky.y - spires * height * height * height + 0.31 * z));
        if (cut > 0.11) { continue; }
        var fade: f32 = 0.72 - 0.63 * z;
        var edge: f32 = bell(112.0 * cut);
        var strata: f32 = densityAt(vec2f((x * 2.13 + 9.14) * 0.041, y * 87.0));
        var rock: vec3f = pigment(tint + 0.073) * (fade * 0.54 + 0.21 * strata * strata + 0.019);
        rock += glowColor * (0.16 + edge * 0.36) * bell(2.3 * ray) * fade;
        var lit: f32 = smoothstep(0.84, 0.93, seedAt(floor(vec2f(column * 12.0, sky.y * 123.0))));
        rock += glowColor * lit * (0.48 + treble) * smoothstep(0.027, 0.04, y);
        air = mix(air, rock, 1.0 - smoothstep(-0.004, 0.002, cut));
        air += glowColor * edge * strata * 0.22;
    }
    return air;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var windowUV: vec2f = p;
    windowUV.x = windowUV.x * -1.31;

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
    col += basin(windowUV, t, 0.032, -0.45, 0.11) * transmission;

    // Defocus increases as the nearest motes sweep across the focal plane.
    var flowUV: vec2f = windowUV + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // A nearer ridge cuts across the flashes. Its fissures remain in rock space.
    var rock: vec2f = vec2f(windowUV.x + 0.32 * sin(t), windowUV.y);
    var strata: f32 = vaporAt(rock * vec2f(4.2, 1.48));
    var height: f32 = rock.y + 0.91 - 0.57 * strata - 0.31 * smoothstep(0.6, 1.9, abs(rock.x));
    var seam: f32 = cell(rock.x * 23.0 + 0.72 * sin(4.6 * rock.y + 8.0 * strata));
    var crack: f32 = bell(14.0 * seam) * ridge(cos(14.0 * strata + 2.0 * t));
    var cliff: vec3f = pigment(0.21 + 0.23 * strata) * (0.064 * strata + 2.19 * crack) * (0.69 + flash);
    col = mix(cliff, col, smoothstep(-0.016, 0.006, height));
    col += pigment(0.15) * (0.19 + 0.7 * flash + 0.34 * treble) * bell(89.0 * height);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
