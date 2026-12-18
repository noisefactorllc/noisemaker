@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

@group(0) @binding(10) var pathTex: texture_2d<f32>;
@group(0) @binding(11) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(12) var<uniform> viewTanHalfFov: f32;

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
    var lane: vec2f = rot(uv, 0.33 + 0.19 * cos(t)) + vec2f(0.13 * sin(t), 0.06 * cos(t));
    var folds: f32 = vaporAt(lane * vec2f(1.6, 2.7) + vec2f(cos(t), sin(t)) * 0.47);
    var strand: f32 = lane.y + 1.31 * (folds - 0.48) - 0.21 * sin(2.5 * lane.x + t);
    var gas: f32 = vaporAt(lane * vec2f(4.7, 8.1) + vec2f(3.0 * folds, strand));
    var rim: f32 = bell(8.1 * strand) * smoothstep(0.27, 0.83, gas);
    var light: vec3f = pigment(tint + 0.27 * folds) * (0.093 + 1.38 * rim) * gas;
    light += pigment(tint - 0.28) * bell(14.0 * (strand + 0.12)) * (0.18 + gas * gas);
    light += pinlights(lane, 27.0, t, tint, 0.0) * (0.81 - 0.6 * gas);
    light *= 0.16 + 0.84 * smoothstep(0.18, 0.55, gas);
    light += pinlights(starUV + vec2f(0.34 * cos(t), 0.12 * sin(t)), 8.0, t, tint + 0.31, 0.007);
    return light;
}

// Oblique light exposes only a sliver of the marbled satellite.
fn satellite(sky: vec3f, uv: vec2f, t: f32, tint: f32) -> vec3f {
    var r: f32 = length(uv);
    var z: f32 = sqrt(max(0.0, 1.0 - r * r));
    var n: vec3f = vec3f(uv, z);
    var sun: f32 = dot(n, vec3f(-0.77, 0.53, -0.27));
    var light: f32 = smoothstep(-0.11, 0.74, sun);
    var lat: f32 = uv.y + 0.28 * uv.x + 0.059 * cos(4.75 * uv.x + 6.28 * z + t);
    var grain: f32 = 0.5 + 0.5 * cos(24.0 * lat + 2.5 * sin(11.0 * lat + sin(1.7 * uv.x + t)));
    var rock: vec3f = pigment(tint - 0.11 + 0.18 * grain) * (0.021 + light * (0.37 + 0.64 * grain));
    var air: f32 = bell(18.0 * (r - 1.0)) + 0.37 * bell(5.1 * (r - 1.0));
    var glare: f32 = 0.14 + 1.82 * smoothstep(-0.6, 1.0, sun);
    return mix(sky, rock, 1.0 - smoothstep(0.984, 1.006, r)) + pigment(tint + 0.086) * air * glare;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var vista: vec2f = p;
    var windowUV: vec2f = p;

    var drift: vec2f = vec2f(0.267 * sin(2.0 * t), 0.05 * cos(3.0 * t));
    p = rot(p - drift, 0.37 * sin(2.0 * t));
    var sky: vec2f = p + 0.81 * drift;
    var beat: f32 = ridge(cos(5.0 * t));
    var r: f32 = length(p);
    var ring: f32 = r - 0.211 - 0.064 * beat;
    var eclipse: f32 = smoothstep(-0.008, 0.016, ring);
    var wave: f32 = ridge(cos(19.0 * length(sky) - 7.0 * t));
    var beam: f32 = bell(12.0 * (p.y + 0.21 * p.x));
    col = pigment(0.81) * (0.085 + 0.23 * wave + 0.47 * beam) * eclipse;
    col += pigment(0.65) * (0.29 + beat + glow) * bell(9.0 * ring) * eclipse;
    col += vec3f(1.14 * bell(47.0 * ring));
    col += pigment(0.57) * (0.18 + 2.49 * beat) * bell(8.0 * (r - 0.28)) * beam;
    // A plasma eclipse seen across a binary star system.
    var binary: vec2f = rot(vista, -0.34);
    var cloudWindow: vec2f = windowUV;
    if (rigChanged()) { cloudWindow = rigLayerUV(windowUV, 3.3, 54.0); }
    var starWindow: vec2f = windowUV;
    if (rigChanged()) { starWindow = rigLayerUV(windowUV, 3.3, 11.0); }
    var orbitSky: vec3f = nebula(rot(cloudWindow, 0.94), t, 0.02, rot(starWindow, 0.94));
    orbitSky = satellite(orbitSky, (binary - vec2f(1.47 + 0.13 * cos(t), -0.33)) / 0.79, t, -0.079);
    orbitSky = satellite(orbitSky, (binary + vec2f(1.18, -0.01 + 0.22 * sin(t))) / 0.31, t, -0.38);
    var wake: f32 = length(vec2f(binary.x - 1.43, (binary.y + 0.33) * 4.21));
    var grit: f32 = densityAt(57.0 * binary + vec2f(3.0 * sin(t), 0.0));
    var belt: f32 = bell(9.0 * (wake - 1.02)) * (0.47 + 0.54 * cos(wake * 61.0));
    orbitSky += pigment(-0.19) * 2.31 * grit * belt * smoothstep(-0.44, -0.61 + 0.45, -binary.y);
    col = 0.88 * col + orbitSky * smoothstep(0.21, 0.39, r);

    if (rigChanged() || length(p) < 1.45) {
        // Resolve the projected tube once per pixel. Depth breaks ties at crossings.
        var aura: f32 = 0.0;
        var nearest: f32 = 1000.0;
        var radial: f32 = 10.0;
        var span: f32 = 1.0;
        var z: f32 = 0.0;
        var flow: f32 = 0.0;
        var local: vec2f = vec2f(0.0);
        var tangent: vec2f = vec2f(1.0, 0.0);
        var strand: f32 = 0.0;
        for (var j: i32 = 0; j < 2; j++) {
            var side: f32 = f32(j);
            var prev: vec3f = textureLoad(pathTex, vec2i(0, j), 0).xyz;
            for (var i: i32 = 1; i <= 67; i++) {
                var u: f32 = f32(i) / 67.0;
                var next: vec3f = textureLoad(pathTex, vec2i(i, j), 0).xyz;
                var axis: vec2f = next.xy - prev.xy;
                // Skip spans outside the support of the widest halo.
                var gapToBox: vec2f = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
                if (max(gapToBox.x, gapToBox.y) < 0.313) {
                    var along: f32 = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                    var samplePos: vec3f = mix(prev, next, along);
                    var offset: vec2f = p - samplePos.xy;
                    var d: f32 = length(offset);
                    var f: f32 = (f32(i - 1) + along) / 67.0;
                    var width: f32 = 1.27 * (0.043 + 0.013 * bass) * (1.0 + 0.4 * samplePos.z);
                    if (rigChanged()) { width = max(0.0001, width / rigFov()); }
                    var gap: f32 = d - width;
                    var falloff: f32 = 1.0 / (1.0 + 75.0 * dot(offset, offset));
                    aura += max(0.0, falloff * falloff - 0.0144) * length(axis);
                    var score: f32 = gap - 0.071 * (1.0 - smoothstep(-0.014, 0.0, gap)) * max(0.0, 1.11 + samplePos.z);
                    // Make a shared endpoint choose the same tangent on both backends.
                    if (score + 0.000001 < nearest) {
                        nearest = score;
                        radial = d / width;
                        span = width;
                        z = samplePos.z;
                        flow = f;
                        local = offset / width;
                        tangent = axis;
                        strand = side;
                    }
                }
                prev = next;
            }
        }
        var pixel: f32 = 2.0 / (resolution.y * zoom);
        var aa: f32 = max(0.018, 0.68 * pixel / span);
        var cover: f32 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
        var front: f32 = sqrt(max(0.0, 1.0 - radial * radial));
        var key: f32 = max(0.0, 0.76 * front + dot(local, vec2f(-0.35 + 0.146 * sin(3.0 * t), 0.51)));
        var specular: f32 = ridge(min(1.0, key));
        var pulseLight: f32 = ridge(cos(TAU * flow * 7.0 + 0.5 * TAU * strand - 9.0 * t));
        var tint: f32 = strand * 0.61 + 0.074 * sin(TAU * flow + 3.0 * t) + 0.056 * z;
        var weight: f32 = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
        var grain: f32 = ridge(cos(TAU * flow * 14.0 + 4.0 * t + 2.0 * local.y));
        var edge: f32 = bell((radial - 0.9) / max(aa, 0.086));
        var tube: vec3f = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
        tube += pigment(tint + 0.179) * (0.47 + 1.4 * treble) * pulseLight;
        tube += vec3f(1.38 * specular * specular + 0.74 * pulseLight * front);
        tube += pigment(tint + 0.079) * grain * (0.54 + beat);
        tube += vec3f(0.46 * grain * front + 0.89 * beat * pulseLight);
        var bank: f32 = dot(local, vec2f(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
        var polish: f32 = max(0.058, 0.74 * pixel / span);
        var ribbon: f32 = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
        var lip: f32 = bell((bank - 0.71) / (0.67 * polish));
        tube *= 0.33 + 0.36 * front + 0.16 * specular;
        tube += vec3f(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
        tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
        var spin: f32 = sin(TAU * flow * 21.0 + 6.0 * t + 2.1 * bank);
        var coils: f32 = bell(spin / (0.14 + polish));
        tube += pigment(tint + 0.33) * (0.37 + 1.49 * beat) * coils;
        tube += vec3f(0.81 * pulseLight * coils);
        tube *= 0.15 + 0.46 * coils + 0.27 * grain;
        tube += pigment(tint + 0.051) * 1.29 * lip * pulseLight;
        col = mix(col, weight * tube, cover);
        col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
        // The halo integrates over arc length, so it remains continuous across joints.
        col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;
        col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));
    }

    // Scatter a second, inclined belt in front of and behind the braid.
    var sight: vec3f = normalize(vec3f(vista, 1.67));
    var skyEye: vec3f = vec3f(0.0);
    if (rigChanged()) {
        skyEye = rigOrigin(skyEye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.0);
        sight = rigDirection(normalize(vec3f(sight.xy * rigFov(), sight.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var nearZ: f32 = 20.0;
    for (var i: i32 = 0; i < 17; i++) {
        var k: f32 = f32(i);
        var angle: f32 = t + k * 2.4;
        var centre: vec3f = vec3f(2.087 * sin(angle), 1.413 * cos(angle), 2.31 + sin(angle + k));
        if (rigChanged()) { centre -= skyEye; }
        var z: f32 = dot(sight, centre);
        if (rigChanged() && z <= 0.0) { continue; }
        var r: f32 = 0.041 + 0.028 * sin(31.29 * k);
        var gap: vec3f = sight * z - centre;
        var disc: f32 = r * r - dot(gap, gap);
        if (disc <= 0.0 || z >= nearZ) { continue; }
        nearZ = z;
        var n: vec3f = (gap - sight * sqrt(disc)) / r;
        var iridescence: f32 = ridge(abs(dot(n, sight)));
        var hueShift: f32 = 0.11 * sin(6.0 * n.x + t);
        col = pigment(0.253 + hueShift) * (0.71 + 0.46 * n.y) + vec3f(0.81 * iridescence);
    }

    // Defocus increases as the nearest motes sweep across the focal plane.
    var nearWindow: vec2f = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(windowUV, 3.3, 2.9); }
    var farWindow: vec2f = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(windowUV, 3.3, 4.35); }
    var flowUV: vec2f = nearWindow + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2f(0.57 * sin(t), 0.26 * cos(t)), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
