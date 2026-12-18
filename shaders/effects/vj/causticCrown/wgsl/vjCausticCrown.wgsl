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

// Integer cell IDs keep the same lights in view when the camera reverses.
fn seedAt(id: vec2f) -> f32 {
    var x: u32 = u32(i32(id.x)) * 1597334677u + u32(i32(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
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

// Each bay cuts the same sight line through successive vaults.
fn arcade(sky: vec3f, uv: vec2f, t: f32, tint: f32, density: f32) -> vec3f {
    var ray: vec2f = vec2f(uv.x * density,uv.y * 0.584);
    var eye: vec2f = vec2f(0.093 * cos(t),0.037 * sin(t * 2.0));
    var eyeZ: f32 = 0.0;
    if (rigChanged()) {
        var arcadeEye: vec3f = rigOrigin(vec3f(eye, 0.0), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 1.0);
        var arcadeRay: vec3f = rigDirection(vec3f(ray * rigFov(), 1.0), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
        if (arcadeRay.z < 0.001) { return sky; }
        eyeZ = arcadeEye.z;
        eye = arcadeEye.xy;
        ray = arcadeRay.xy / arcadeRay.z;
    }
    var color: vec3f = sky;
    var optical: f32 = 1.0 + 0.126 * cos(2.0 * t);
    for (var bay: i32 = 0; bay < 4; bay++) {
        var layer: f32 = 3.0 - f32(bay);
        var z: f32 = optical * (0.57 + 0.411 * layer + 0.112 * layer * layer);
        if (rigChanged()) {
            z -= eyeZ;
            if (z <= 0.0) { continue; }
        }
        var skew: f32 = 0.17 * sin(t + 0.34);
        var scale: f32 = 1.0 / max(0.41,1.0 + skew * ray.x);
        var hit: vec2f = eye + ray * z * scale;
        var id: f32 = floor(hit.x + 0.5);
        var front: vec2f = vec2f(hit.x - id,hit.y - 0.139);
        var rear: vec2f = front + vec2f(ray.x + skew,ray.y) * 0.136 * scale;
        var aperture: f32 = length(vec2f(front.x,max(0.0,front.y))) - 0.386;
        var soffit: f32 = length(vec2f(rear.x,max(0.0,rear.y))) - 0.386;
        var wall: f32 = max(aperture,soffit);
        if (wall < -0.023) { continue; }
        var k: f32 = clamp(-aperture / max(0.0001,soffit - aperture),0.0,1.0);
        var at: vec2f = mix(front,rear,k);
        var depth: f32 = smoothstep(0.0,0.011,-aperture);
        var rib: f32 = atan2(max(0.0,at.y),at.x + 0.000001) * 34.0 / TAU;
        var pillar: f32 = (0.5 - abs(front.x)) / 0.114;
        var dome: f32 = sqrt(max(0.0,1.0 - pillar * pillar));
        var shaft: f32 = 1.0 - smoothstep(-0.077,0.043,front.y);
        var below: vec3f = normalize(vec3f(-at.x,-max(0.0,at.y),-0.011));
        var outside: vec3f = normalize(vec3f(-sign(front.x) * pillar,0.01,-dome));
        var normal: vec3f = mix(mix(vec3f(0.0,0.0,-1.0),outside,shaft),below,depth);
        var spark: f32 = ridge(cos(t * 2.0 + id * 4.13 + 0.73 * layer));
        var key: vec3f = normalize(vec3f(-0.79 * (2.0 * smoothstep(-0.42, 0.42, hit.x) - 1.0) + 0.39 * sin(t),-0.43,-0.42));
        var incidence: f32 = max(0.0,dot(normal,key));
        var arch: f32 = min(abs(aperture),abs(aperture - 0.061));
        var grout: f32 = bell(11.0 * sin(3.14159 * rib)) * (1.0 - shaft);
        var rings: f32 = bell(23.0 * sin(19.0 * at.y + 0.24 * dome)) * shaft;
        var flute: f32 = ridge(cos(29.0 * pillar + 4.1 * dome)) * shaft;
        var grain: f32 = seedAt(floor(73.0 * at) + vec2f(id,layer));
        var marble: f32 = 0.5 + 0.5 * sin(at.y * 39.0 + 2.21 * sin(22.7 * at.x + 0.373 * grain));
        var flash: f32 = ridge(dot(normal,normalize(key - normalize(vec3f(ray,1.0)))));
        var stone: vec3f = pigment(tint - 0.052 * layer) * (0.046 + 0.33 * incidence + 0.14 * rings + 0.147 * flute) * (0.66 + 0.26 * marble + 0.21 * grain);
        stone *= 1.0 - 0.39 * grout - depth * 0.41 * k;
        stone += pigment(tint + 0.117) * (0.37 + 0.71 * spark + 0.37 * grout) * bell(94.0 * arch);
        stone += (vec3f(0.36) + pigment(tint)) * (depth * bell(18.0 * (k - 0.773)) * (0.31 + spark) + 0.54 * flash * flash);
        var lamp: f32 = length(front - vec2f(0.0,0.418));
        var boss: f32 = length(vec2f(0.071 * sin(3.14159 * rib),aperture - 0.033));
        stone += pigment(0.067) * (0.47 + 1.37 * spark) * bell(146.0 * boss) * (1.0 - shaft);
        var fog: f32 = 1.0 / (1.0 + 0.31 * layer * layer);
        var aa: f32 = max(0.002,1.03 * z / (zoom * resolution.y));
        var cover: f32 = smoothstep(-aa,aa,wall);
        color = mix(color,mix(0.71 * sky,stone,fog),cover);
        color += pigment(0.137) * (0.67 + 2.17 * spark) * bell(47.1 * lamp) * fog;
    }
    return color;
}

// Foreshortened ripples interrupt the pillars of light at the waterline.
fn inlet(sky: vec3f, view: vec2f, t: f32, tint: f32, lamp: f32) -> vec3f {
    var sea: f32 = max(0.0, -view.y);
    var z: f32 = 1.0 / (0.09 + sea);
    var p: vec2f = vec2f(view.x * z, z);
    var swell: f32 = sin(3.6 * p.x - 3.0 * t + 4.72 * z) + 0.39 * sin(9.41 * p.x + 7.0 * t);
    var chop: f32 = sin(24.0 * z + 2.3 * swell + 5.0 * t) + 0.58 * sin(33.2 * z + 4.0 * p.x - 4.0 * t);
    var x: f32 = view.x - 0.088 * swell - 0.041 * chop;
    var caustic: f32 = ridge(clamp(0.7 * chop, 0.0, 1.0));
    var lampPath: f32 = bell((x - lamp) * (4.27 + 0.51 * z));
    var bounce: f32 = bell(2.36 * (x + 0.18 * sin(2.0 * t)));
    var foil: f32 = bell(5.64 * (chop - 0.39)) * smoothstep(0.02, 0.18, sea);
    var surface: vec3f = pigment(tint - 0.16) * (0.045 + 0.126 * caustic + 0.17 * bounce);
    surface += pigment(tint) * (0.09 + 1.62 * lampPath + 0.87 * bounce) * (0.14 + foil + 1.14 * caustic);
    surface += vec3f(0.67 * lampPath * caustic) + sky * (0.44 + 0.17 * chop);
    return mix(sky, surface, smoothstep(0.0, 0.077, sea)) + pigment(tint) * 0.31 * bell(26.0 * view.y);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var vista: vec2f = p;
    var windowUV: vec2f = p;
    windowUV.x = windowUV.x * 1.41;

    p = rot(p - vec2f(0.178 * sin(2.0 * t), -0.041), 0.138 * sin(3.0 * t));
    var rip: f32 = 0.019 * sin(49.0 * p.y - 5.0 * t + 3.0 * p.x);
    var pool: f32 = length(vec2f(p.x + rip, (p.y + 0.614) * 3.41));
    var wake: f32 = ridge(cos(16.0 * pool - 7.0 * t));
    var beam: f32 = cos(9.0 * p.x + 0.82 * sin(5.0 * p.x + 3.0 * t) + 2.74 * p.y);
    var palace: f32 = smoothstep(-0.81, 0.37, p.y) * bell(0.98 * p.x);
    col = pigment(-0.426) * (0.091 + palace * (0.31 + 0.36 * ridge(beam)));
    col += pigment(0.056) * (0.27 + 1.02 * wake) * bell(4.9 * (pool - 0.84));
    col += pigment(-0.109) * (0.15 + 0.41 * glow) * bell(3.7 * p.y) * bell(p.x);
    for (var j: i32 = 0; j < 7; j++) {
        var post: f32 = (TAU * f32(j) + 4.0 * t) / 7.0;
        var root: vec3f = textureLoad(pathTex, vec2i(85 + j, 0), 0).xyz;
        var tip: vec3f = textureLoad(pathTex, vec2i(85 + j, 1), 0).xyz;
        var flare: f32 = ridge(cos(3.0 * post + 3.0 * t));
        var jewel: vec2f = mix(root.xy, tip.xy, 0.49 + 0.39 * cos(4.0 * t + post));
        col += (0.51 + 0.43 * tip.z) * neon(segment(p, root.xy, tip.xy), 0.026, -0.181);
        col += (0.6 + 0.41 * tip.z) * neon(length(p - jewel), 0.032, -0.51);
        col += (0.82 + 0.48 * tip.z + flare) * neon(length(p - tip.xy) - 0.042, 0.01, -0.078);
    }
    // A flooded throne room catches the reflected light of the jewels.
    var temple: vec2f = vista + vec2f(0.071 * sin(t),0.37);
    var reflectionY: f32 = abs(temple.y);
    var distortion: f32 = smoothstep(0.0,0.18,-temple.y);
    temple = vec2f(temple.x + distortion * 0.071 * sin(77.0 * temple.y - 5.0 * t),reflectionY - 0.251);
    var halo: f32 = length(vista - vec2f(-0.51, 0.28));
    var throne: vec3f = pigment(0.48) * (0.16 + 0.96 * palace);
    throne += pigment(0.017) * (0.91 * bell(2.52 * halo) + 1.61 * (1.0 - smoothstep(0.176, 0.186, halo)));
    throne = arcade(throne, temple, t, -0.183, 0.89);
    throne = inlet(throne, vista + vec2f(0.0, 0.37), t, -0.042, 0.28 * sin(3.0 * t));
    col = 0.94 * col + throne;

    if (rigChanged() || abs(p.x) < 1.67) {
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
            var steps: i32 = 46 + 38 * j;
            for (var i: i32 = 1; i <= steps; i++) {
                var u: f32 = f32(i) / f32(steps);
                var next: vec3f = textureLoad(pathTex, vec2i(i, j), 0).xyz;
                var axis: vec2f = next.xy - prev.xy;
                // Skip spans outside the support of the widest halo.
                var gapToBox: vec2f = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
                if (max(gapToBox.x, gapToBox.y) < 0.313) {
                    var along: f32 = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                    var samplePos: vec3f = mix(prev, next, along);
                    var offset: vec2f = p - samplePos.xy;
                    var d: f32 = length(offset);
                    var f: f32 = (f32(i - 1) + along) / f32(steps);
                    var width: f32 = 1.67 * (0.038 + 0.011 * bass) * (1.0 + 0.38 * samplePos.z) * (1.27 - side * 0.44);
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
        var pulseLight: f32 = ridge(cos(TAU * flow * 7.0 - 4.0 * t + 0.5 * TAU * strand));
        var tint: f32 = -0.046 + 0.074 * strand + 0.044 * sin(TAU * flow + t) + 0.052 * z;
        var weight: f32 = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
        var grain: f32 = ridge(cos(TAU * flow * 14.0 - 8.0 * t + 1.08 * front));
        var edge: f32 = bell((radial - 0.9) / max(aa, 0.086));
        var tube: vec3f = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
        tube += pigment(tint + 0.066) * (0.47 + 1.4 * treble) * pulseLight;
        tube += vec3f(1.38 * specular * specular + 0.74 * pulseLight * front);
        tube += pigment(0.53) * (0.18 + 1.11 * grain) * (1.0 - strand);
        tube += vec3f(1.46 * grain * specular);
        var bank: f32 = dot(local, vec2f(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
        var polish: f32 = max(0.058, 0.74 * pixel / span);
        var ribbon: f32 = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
        var lip: f32 = bell((bank - 0.71) / (0.67 * polish));
        tube *= 0.33 + 0.36 * front + 0.16 * specular;
        tube += vec3f(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
        tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
        var jewels: f32 = ridge(cos(TAU * flow * 7.0 - 4.0 * t));
        var gold: f32 = bell((bank + 0.33 * cos(TAU * flow * 14.0 - 8.0 * t)) / polish);
        tube += pigment(0.044) * gold * (0.41 + 1.47 * jewels);
        tube += vec3f(1.63 * jewels * front * strand);
        tube *= 0.37 + 0.41 * jewels + 0.26 * gold;
        tube += pigment(-0.084) * (0.42 + 0.83 * jewels) * lip;
        tube += pigment(-0.046) * (0.25 + 0.63 * ribbon) * front;
        col = mix(col, weight * tube, cover);
        col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
        // The halo integrates over arc length, so it remains continuous across joints.
        col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;
        col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));
    }

    var rail: f32 = abs(vista.y + 0.96 - 0.24 * abs(vista.x));
    col += pigment(0.023) * 0.67 * bell(112.0 * rail) * smoothstep(0.82, 1.43, abs(vista.x));

    // Defocus increases as the nearest motes sweep across the focal plane.
    var nearWindow: vec2f = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2f(windowUV.x / 1.41, windowUV.y), 3.3, 2.9) * vec2f(1.41, 1.0); }
    var farWindow: vec2f = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2f(windowUV.x / 1.41, windowUV.y), 3.3, 4.35) * vec2f(1.41, 1.0); }
    var flowUV: vec2f = nearWindow + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2f(0.57 * sin(t), 0.26 * cos(t)), -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
