const nmExtendedColor: bool = false;

// Extend the highlight shoulder smoothly above diffuse white.
fn nmHighlight(light: vec3f) -> vec3f {
    var excess: vec3f = max(light - vec3f(1.0), vec3f(0.0));
    return sqrt(vec3f(1.0) + excess * (excess / (vec3f(1.0) + excess))) - vec3f(1.0);
}

@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> motion: f32;
@group(0) @binding(6) var<uniform> orbitTilt: f32;
@group(0) @binding(7) var<uniform> lacquer: f32;
@group(0) @binding(8) var<uniform> detail: f32;
@group(0) @binding(9) var<uniform> lighting: f32;
@group(0) @binding(10) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(11) var<uniform> viewTanHalfFov: f32;

// Apply the program view relative to the opening shot.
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


const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

// Glossy rings and a lacquered marble, lit by the curved strip of sky.
// The distance field used for shadows is also used for reflected rays.
fn plazaTorus(p: vec3f, axis: vec3f, r: f32, w: f32, mat: f32) -> vec2f {
    var h: f32 = dot(p, axis);
    var q: vec2f = vec2f(length(p - axis * h) - r, h);
    return vec2f(length(q) - w, mat);
}

fn plazaSurface(point: vec3f, wave: vec2f) -> vec2f {
    var q: vec3f = point - vec3f(-0.36, 2.274 + 0.143 * wave.y, 3.02);
    var hit: vec2f = vec2f(length(q) - 0.783, 1.0);
    var band: vec2f = plazaTorus(q, normalize(vec3f(0.431 + 2.47 * (orbitTilt - 0.5) + 0.42 * wave.x, 1.0, 0.513 + 0.42 * wave.y)), 1.189 + 0.106 * wave.x, 0.128, 2.0);
    if (band.x < hit.x) { hit = band; }
    var outer: vec2f = plazaTorus(q, normalize(vec3f(-0.917, 0.323 + 0.718 * wave.y, 0.573 + 0.681 * wave.x)), 1.674 + 0.091 * wave.x, 0.205 + 0.036 * wave.y, 3.0);
    if (outer.x < hit.x) { hit = outer; }
    var orbit: vec2f = plazaTorus(q, normalize(vec3f(0.389 + 0.48 * wave.y, -0.233, 1.0)), 2.217 + 0.136 * wave.y, 0.044, 2.0);
    if (orbit.x < hit.x) { hit = orbit; }
    // Receding staggered aisles share the vanishing point.
    var row: vec3f = vec3f(abs(point.x) - 4.68, point.y, 0.0);
    row.z = min(point.z - 3.0, 0.0) + 3.3 * (fract((max(point.z - 3.0, 0.0) / 3.3) + 0.5) - 0.5);
    var distanceAlong: f32 = 0.442 * (point.z - row.z) + 0.17 * point.x;
    var rise: f32 = 0.66 * (wave.x * sin(distanceAlong) + wave.y * cos(distanceAlong));
    var column: f32 = max(length(row.xz) - 0.568, point.y - 2.736 - rise);
    if (column < hit.x) { hit = vec2f(column, 4.0); }
    var planet: f32 = length(row - vec3f(0.0, 3.53 + rise, 0.0)) - 0.723;
    if (planet < hit.x) { hit = vec2f(planet, 3.0); }
    return hit;
}

fn plazaSky(d: vec3f, sun: vec3f) -> vec3f {
    var planet: f32 = length(d - sun);
    var mask: f32 = 1.0 - smoothstep(0.202, 0.204, planet);
    var line: f32 = 1.0 - smoothstep(0.3, 0.318, abs(fract(d.y * 31.0) - 0.5));
    var sky: vec3f = mix(vec3f(0.716, 0.241, 0.357), vec3f(0.009, 0.017, 0.218), smoothstep(0.005, 0.47, d.y));
    sky += vec3f(0.087, 0.081, 0.222) * (1.0 - smoothstep(0.16, 0.41, d.y)) * line * detail;
    sky += vec3f(1.6, 0.81, 0.28) * (mask * mix(line, 1.0, smoothstep(0.06, 0.26, d.y)) + 0.046 / (planet * planet + 0.054)) * lighting;
    sky += vec3f(0.24, 0.22, 0.18) * smoothstep(0.63, 1.0, d.y);
    return sky;
}

fn scene(p: vec2f, t: f32) -> vec4f {
    var wave: vec2f = motion * vec2f(cos(t - 0.34 * sin(t)), sin(2.0 * t - 0.72));
    var eye: vec3f = vec3f(2.29 * motion, 1.704, -4.71);
    var front: vec3f = normalize(vec3f(0.0, 1.708, 3.013) - eye);
    var right: vec3f = normalize(cross(vec3f(0.0, 1.0, 0.0), front));
    var rd: vec3f = normalize(front * 1.29 + right * p.x + cross(front, right) * p.y);
    if (rigChanged()) {
        eye = rigOrigin(eye, right, cross(front, right), front, length(vec3f(0.0, 1.708, 3.013) - eye));
        var rigAxial: vec3f = front * dot(rd, front);
        rd = rigDirection(normalize(rigAxial + (rd - rigAxial) * rigFov()), right, cross(front, right), front);
    }
    var sun: vec3f = normalize(vec3f(0.332, 0.19 + 0.083 * wave.y, 1.0));
    var light: vec3f = normalize(vec3f(-0.51, 0.741, -0.425));
    var depth: f32 = 0.96;
    var rgb: vec3f = vec3f(0.0);
    var energy: vec3f = vec3f(1.0);
    for (var bounce: i32 = 0; bounce < 3; bounce++) {
        var planeD: f32 = 42.0;
        if (rd.y < -0.0001) { planeD = min(42.0, -eye.y / rd.y); }
        if (rigChanged()) {
            if (planeD <= 0.0) { planeD = 42.0; }
        }
        var travel: f32 = 0.005;
        var hit: vec2f = vec2f(999.0);
        for (var stepP: i32 = 0; stepP < 69; stepP++) {
            hit = plazaSurface(eye + travel * rd, wave);
            if (hit.x < 0.0012 || travel >= planeD) { break; }
            travel += hit.x;
        }
        if (travel >= planeD || hit.x > 0.0012) {
            if (planeD >= 41.99) {
                rgb += energy * plazaSky(rd, sun);
                break;
            }
            travel = planeD;
            hit = vec2f(0.0);
        }
        if (bounce == 0) { depth = clamp(0.061 * travel, 0.07, 0.96); }
        var q: vec3f = eye + travel * rd;
        var normal: vec3f = vec3f(0.0, 1.0, 0.0);
        var paint: vec3f = vec3f(0.89, 0.062, 0.047);
        var gloss: f32 = 0.126;
        if (hit.y == 0.0) {
            var square: vec2f = q.xz * 0.933;
            var footprint: f32 = travel / (fullResolution.y * zoom * max(0.014, abs(rd.y)));
            if (bounce > 0) { footprint *= 2.7; }
            var feather: f32 = clamp(0.62 * footprint, 0.014, 0.49);
            var edgeD: vec2f = abs(fract(square * 0.5) - vec2f(0.5)) - vec2f(0.25);
            var tone: vec2f = smoothstep(vec2f(-feather), vec2f(feather), 2.0 * edgeD);
            var tile: f32 = tone.x + tone.y - 2.0 * tone.x * tone.y;
            var filterSize: f32 = smoothstep(0.174, 1.35, footprint);
            var mask: f32 = mix(tile, 0.5, filterSize);
            paint = mix(vec3f(0.024, 0.018, 0.054), vec3f(0.733, 0.788, 0.948), mask);
            gloss = 0.474 * lacquer;
        } else {
            var h: vec2f = vec2f(0.0014, -0.0014);
            var gradient: vec3f = h.xyy * plazaSurface(q + h.xyy, wave).x
                + h.yyx * plazaSurface(q + h.yyx, wave).x
                + h.yxy * plazaSurface(q + h.yxy, wave).x
                + h.xxx * plazaSurface(q + h.xxx, wave).x;
            normal = gradient / max(0.000001, length(gradient));
            if (hit.y == 2.0) { paint = vec3f(1.0, 0.503, 0.043); gloss = 0.679; }
            if (hit.y == 3.0) { paint = vec3f(0.664, 0.829, 0.962); gloss = 0.856; }
            if (hit.y == 4.0) {
                var veins: f32 = 0.5 + 0.5 * cos(32.0 * q.y + 1.577 * sin(8.0 * q.z) + 1.268 * sin(16.7 * q.x));
                paint = mix(vec3f(0.023, 0.091, 0.188), vec3f(0.18, 0.797, 0.667), veins * veins);
                gloss = 0.221;
            }
        }
        var nextD: vec3f = reflect(rd, normal);
        var sunlit: f32 = max(0.0, dot(normal, light));
        var shadow: f32 = 1.0;
        var s: f32 = 0.017;
        for (var i: i32 = 0; i < 19; i++) {
            if (sunlit < 0.002 || s > 9.0 || shadow <= 0.0) { break; }
            var d: f32 = plazaSurface(q + normal * 0.008 + light * s, wave).x;
            shadow = min(shadow, clamp(13.1 * d / s, 0.0, 1.0));
            s += max(d, 0.016);
        }
        var local: vec3f = paint * (vec3f(0.092, 0.094, 0.173) + vec3f(1.0, 0.892, 0.72) * sunlit * shadow * 1.67 * lighting);
        local += vec3f(2.39) * shadow * pow(max(0.0, dot(nextD, light)), 62.0) * lighting;
        var fresnel: f32 = pow(clamp(1.0 + dot(normal, rd), 0.0, 1.0), 4.0);
        var reflectivity: f32 = gloss + (0.81 - gloss) * fresnel;
        var reflectance: vec3f = mix(vec3f(1.0), paint, smoothstep(0.45, 0.74, gloss));
        var fog: f32 = 1.0 - exp(-0.00037 * travel * travel);
        rgb += energy * mix(local * (1.0 - reflectivity), vec3f(0.76, 0.312, 0.43), fog);
        energy *= reflectivity * reflectance * (1.0 - fog);
        eye = q + normal * 0.005;
        rd = nextD;
        if (bounce == 2) { rgb += energy * plazaSky(rd, sun); }
    }
    if (nmExtendedColor) { return vec4f(sqrt(vec3f(1.0) - exp(-rgb * 1.339)) + nmHighlight(rgb * 1.339), depth); }
    return vec4f(sqrt(vec3f(1.0) - exp(-rgb * 1.339)), depth);
}

fn renderAt(coord: vec2f) -> vec4f {
    let uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    let theta = rotation * PI / 180.0;
    let p = cos(theta) * uv + sin(theta) * vec2f(-uv.y, uv.x);
    let t = TAU * fract(select(time + phase, phase, motion == 0.0));
    return scene(p, t);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
