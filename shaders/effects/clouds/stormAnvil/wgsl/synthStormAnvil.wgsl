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
@group(0) @binding(6) var<uniform> windShear: f32;
@group(0) @binding(7) var<uniform> lightning: f32;
@group(0) @binding(8) var<uniform> detail: f32;
@group(0) @binding(9) var<uniform> lighting: f32;
@group(0) @binding(10) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(11) var<uniform> viewTanHalfFov: f32;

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


const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

fn stormHash(key: vec4u) -> vec4f {
    var x: vec4u = (key ^ (key >> vec4u(16u))) * 2246822519u;
    x = (x ^ (x >> vec4u(13u))) * 3266489917u;
    return vec4f((x ^ (x >> vec4u(16u))) & vec4u(65535u)) * (1.0 / 65535.0);
}

// Wrapping the two adjacent Z planes independently lets rising eddies
// travel through a whole period without reversing direction.
fn stormNoise(q: vec3f, maskZ: u32) -> f32 {
    var id: vec3u = vec3u(vec3i(floor(q)));
    var key: u32 = id.x * 1597334677u + id.y * 3812015801u;
    var plane: vec4u = vec4u(key, key + 1597334677u, key + 3812015801u, key + 1114383182u);
    var z0: u32 = (id.z & maskZ) * 2798796415u;
    var z1: u32 = ((id.z + 1u) & maskZ) * 2798796415u;
    var f: vec3f = fract(q);
    var w: vec3f = f * f * (vec3f(3.0) - 2.0 * f);
    var a: vec4f = mix(stormHash(plane + vec4u(z0)), stormHash(plane + vec4u(z1)), w.z);
    var b: vec2f = mix(a.xy, a.zw, w.y);
    return mix(b.x, b.y, w.x);
}

fn stormJitter(id: vec2u) -> f32 {
    var key: u32 = id.x * 1597334677u + id.y * 3812015801u;
    key = (key ^ (key >> 16u)) * 2246822519u;
    return f32((key ^ (key >> 13u)) & 65535u) / 65535.0;
}

fn stormDome(v: vec3f, scale: vec3f, radius: f32) -> f32 {
    var d: vec3f = v * scale;
    return radius - length(d);
}

// A rising turret punches through a sheared ice shelf. Smaller towers
// break out in front of the column and merge at the condensation level.
fn stormHull(q: vec3f) -> f32 {
    var shaft: f32 = stormDome(q - vec3f(-0.154, 0.421, 0.082), vec3f(1.0, 0.76, 0.94), 0.238);
    var top: f32 = stormDome(q - vec3f(-0.115, 0.664, 0.092), vec3f(1.0, 0.94, 0.94), 0.173);
    var wing: f32 = stormDome(q - vec3f(0.17, 0.644, 0.133), vec3f(0.286, 1.14, 0.55), 0.146);
    var flank: f32 = stormDome(q - vec3f(-0.393, 0.318, 0.047), vec3f(1.07, 0.90, 0.87), 0.166);
    var tower: f32 = stormDome(q - vec3f(0.051, 0.387, -0.079), vec3f(1.04, 0.83, 0.93), 0.155);
    var base: f32 = stormDome(q - vec3f(-0.055, 0.19, 0.04), vec3f(0.231, 1.07, 0.51), 0.144);
    var bank: f32 = max(max(flank, tower), max(shaft, top));
    var body: f32 = max(bank, max(base, wing));
    return min(body, min(2.0 * (q.y - 0.119), 1.7 * (0.859 - q.y)));
}

fn stormShear(q: vec3f, wind: vec3f) -> vec3f {
    var height: f32 = smoothstep(0.16, 0.83, q.y);
    var spread: f32 = 1.0 - 0.28 * height;
    var drift: f32 = height * height * (0.116 + 0.442 * (windShear - 0.5) + 0.084 * wind.x);
    return vec3f(q.x - drift - 0.047 * wind.z, q.y * (1.0 - 0.049 * wind.y), q.z + 0.041 * wind.x * spread);
}

fn stormCloud(q: vec3f, wind: vec3f, rise: f32, shade: bool) -> f32 {
    var hull: f32 = stormHull(q);
    if (hull < -0.274) { return 0.0; }
    var lump: vec3f = vec3f(0.8 * q.x - 0.6 * q.z, 0.6 * q.x + 0.8 * q.z, q.y);
    var dome: f32 = stormNoise(lump * 6.09 + 0.42 * wind + vec3f(0.45, 1.6, 2.03), 255u);
    var body: f32 = hull + 0.246 * (dome - 0.49);
    if (body < -0.149) { return 0.0; }
    var roll: vec3f = vec3f(q.x + 0.109 * q.y, q.z, q.y);
    var tuft: f32 = stormNoise(roll * 12.18 + vec3f(1.94, 0.25, -rise), 3u);
    body += (0.135 * motion) * (tuft - 0.49);
    if (shade) { return smoothstep(-0.024, 0.079, body); }
    if (body < -0.080) { return 0.0; }
    var edge: vec3f = vec3f(lump.x, 0.8 * lump.y - 0.6 * lump.z, 0.6 * lump.y + 0.8 * lump.z);
    var puff: f32 = stormNoise(edge * 23.2 + 1.47 * wind, 255u);
    body += 0.067 * (puff - 0.52);
    if (detail > 0.16) {
        var curl: f32 = stormNoise(lump * 44.6 + vec3f(0.4, 2.19, -4.0 * rise), 15u);
        body += (0.034 * motion) * (curl - 0.5);
    }
    if (detail > 0.46) {
        body += 0.019 * (stormNoise(roll * 84.2 - 3.1 * wind, 255u) - 0.51);
    }
    return smoothstep(-0.019, 0.069, body);
}

// The two charge regions scatter through the cloud medium. Each pulse
// has a short attack and an overlapping afterglow around the same time in each cycle.
fn stormPulse(t: f32, delay: f32) -> f32 {
    var first: f32 = exp(118.0 * (cos(t - delay) - 1.0));
    var echo: f32 = exp(60.0 * (cos(t - delay - 0.205) - 1.0));
    return first + 0.51 * echo;
}

fn stormLight(q: vec3f, flash: vec2f) -> f32 {
    var a: vec3f = (q - vec3f(-0.207, 0.467, -0.085)) * vec3f(5.6, 7.4, 6.2);
    var b: vec3f = (q - vec3f(0.149, 0.241, -0.064)) * vec3f(4.1, 8.3, 7.8);
    var falloff: vec2f = vec2f(1.0) / (vec2f(1.0) + vec2f(dot(a, a), dot(b, b)));
    return dot(falloff * falloff, flash);
}

// Distant veils of precipitation descend toward a nearly black plain.
fn stormSky(p: vec2f, wind: vec3f, flash: vec2f, rise: f32) -> vec4f {
    var y: f32 = p.y;
    var x: f32 = p.x;
    var ridge: f32 = 0.014 * stormNoise(vec3f(7.0 * x, 1.54, 3.0), 255u);
    ridge += 0.005 * stormNoise(vec3f(24.0 * x, 2.8, 9.2), 255u);
    ridge += 0.002 * stormNoise(vec3f(91.0 * x, 7.1, 3.9), 255u);
    var edge: f32 = 1.12 / fullResolution.y;
    var plain: f32 = 1.0 - smoothstep(ridge - edge, ridge + edge, y);
    var dawn: f32 = exp(-3.9 * (x + 0.632) * (x + 0.632));
    var upper: f32 = smoothstep(0.028, 0.82, y);
    var sky: vec3f = mix(vec3f(0.048, 0.103, 0.287), vec3f(0.0037, 0.0124, 0.069), upper);
    sky += mix(vec3f(0.075, 0.046, 0.038), vec3f(0.801, 0.251, 0.115), dawn) * exp(-9.8 * max(0.0, y));
    var streak: vec3f = vec3f(2.9 * x - wind.x, 38.1 * y - 3.47 * x, 0.44 * wind.y);
    var veil: f32 = stormNoise(streak, 255u) + 0.42 * stormNoise(2.17 * streak, 255u);
    sky += vec3f(0.035, 0.029, 0.064) * smoothstep(0.73, 1.27, veil) * (1.0 - upper);
    var slant: f32 = x - 0.204 * y - 0.04 * wind.z;
    var rain: f32 = stormNoise(vec3f(slant * 15.0, wind.z, y * 2.0 + rise), 3u);
    rain += 0.54 * stormNoise(vec3f(slant * 48.0, 1.12 + wind.z, y * 4.8 + 2.0 * rise), 7u);
    var shaft: f32 = exp(-7.1 * (slant + 0.045) * (slant + 0.045)) * (1.0 - smoothstep(0.116, 0.264, y));
    var mist: vec3f = vec3f(0.023, 0.034, 0.081) + vec3f(0.018, 0.03, 0.069) * (flash.x + flash.y);
    sky = mix(sky, mist, shaft * clamp(0.673 + 0.225 * rain, 0.0, 0.987));
    var dust: f32 = stormNoise(vec3f(8.0 * x, y * 126.0, 1.78), 255u);
    var haze: f32 = exp(27.0 * min(0.0, y - ridge));
    var ground: vec3f = vec3f(0.001, 0.0014, 0.0043) + vec3f(0.006, 0.0062, 0.012) * haze * (0.44 + dust);
    ground += vec3f(0.009, 0.003, 0.001) * haze * dawn;
    return vec4f(mix(sky, ground, plain), mix(0.963, 0.36 + 0.46 * haze, plain));
}

fn scene(p: vec2f, t: f32) -> vec4f {
    var wind: vec3f = motion * vec3f(sin(t - 0.39 * cos(t)), 0.61 * cos(2.0 * t - 0.24), sin(2.0 * t + 1.63));
    var rise: f32 = 4.0 * t / TAU;
    var flash: vec2f = vec2f(stormPulse(t, 0.14), 0.78 * stormPulse(t, 3.78));
    flash = (vec2f(0.078, 0.045) + (2.3 * lightning * motion) * flash) * (0.45 + 0.84 * lighting);
    var view: vec2f = vec2f(p.x, p.y + 0.389);
    var sun: vec3f = normalize(vec3f(-0.83, 0.28 + 0.16 * lighting, 0.49));
    var ray: vec3f = vec3f(0.52 * view, 1.0);
    var rigEye: vec3f = vec3f(0.0, 0.0, -1.0 / 0.52);
    var rigEntry: f32 = 0.0;
    var rigScale: f32 = 1.0;
    var rigRayLength: f32 = 1.0;
    var rigMarch: bool = view.y > 0.0;
    if (rigChanged()) {
        var rigRight: vec3f = vec3f(1.0, 0.0, 0.0);
        var rigUp: vec3f = vec3f(0.0, 1.0, 0.0);
        var rigAhead: vec3f = vec3f(0.0, 0.0, 1.0);
        rigEye = rigOrigin(rigEye, rigRight, rigUp, rigAhead, 1.0 / 0.52);
        var rigFilm: vec2f = p * rigFov() + vec2f(0.0, 0.389);
        rigRayLength = length(vec3f(0.52 * rigFilm, 1.0));
        ray = rigDirection(normalize(vec3f(0.52 * rigFilm, 1.0)), rigRight, rigUp, rigAhead);
        view = ray.xy / (0.52 * max(0.4, abs(ray.z)));
        var rigInv: vec3f = (2.0 * step(vec3f(0.0), ray) - vec3f(1.0)) / max(abs(ray), vec3f(0.000001));
        var rigLow: vec3f = (vec3f(-1.3, -0.1, -0.514) - rigEye) * rigInv;
        var rigHigh: vec3f = (vec3f(1.5, 1.1, 0.676) - rigEye) * rigInv;
        var rigNear: vec3f = min(rigLow, rigHigh);
        var rigFar: vec3f = max(rigLow, rigHigh);
        rigEntry = max(0.0, max(rigNear.x, max(rigNear.y, rigNear.z)));
        var rigExit: f32 = min(rigFar.x, min(rigFar.y, rigFar.z));
        rigMarch = rigExit > rigEntry;
        rigScale = max(0.0, rigExit - rigEntry) / 1.19;
    }
    var background: vec4f = stormSky(view, wind, flash, rise);
    var cosSun: f32 = max(0.0, dot(normalize(ray), sun));
    var directional: f32 = 0.76 + 0.78 * cosSun * cosSun;
    var sliceWidth: f32 = 1.19 / (33.0 + floor(detail * 26.0));
    var stepLength: f32 = sliceWidth * length(ray);
    if (rigChanged()) {
        stepLength = sliceWidth * rigScale;
    }
    var z: f32 = -0.514 + (0.18 + 0.64 * stormJitter(vec2u(vec2i(floor(p * fullResolution.y))))) * sliceWidth;
    var trans: f32 = 1.0;
    var radiance: vec3f = vec3f(0.0);
    var depth: f32 = 0.0;
    if (rigMarch) {
        for (var i: i32 = 0; i < 59; i++) {
            if (trans < 0.005 || z >= 0.676) { break; }
            var world: vec3f = vec3f(view, 0.0) + ray * z;
            var rigDepth: f32 = z;
            if (rigChanged()) {
                var rigTravel: f32 = rigEntry + (z + 0.514) * rigScale;
                world = rigEye + ray * rigTravel;
                rigDepth = rigTravel / rigRayLength - 1.0 / 0.52;
            }
            var q: vec3f = stormShear(world, wind);
            var rho: f32 = stormCloud(q, wind, rise, false);
            if (rho > 0.001) {
                // Integrate optical depth in widening intervals toward the low sun.
                var nearD: f32 = stormCloud(stormShear(world + sun * 0.034, wind), wind, rise, true);
                var midD: f32 = stormCloud(stormShear(world + sun * 0.113, wind), wind, rise, true);
                var farD: f32 = stormCloud(stormShear(world + sun * 0.259, wind), wind, rise, true);
                var tau: f32 = 27.7 * (0.011 * rho + 0.051 * nearD + 0.115 * midD + 0.184 * farD);
                var beam: f32 = exp(-tau);
                var bounce: f32 = exp(-0.265 * tau);
                var up: f32 = smoothstep(0.115, 0.77, q.y);
                var ambient: vec3f = mix(vec3f(0.009, 0.012, 0.033), vec3f(0.102, 0.129, 0.236), up);
                var lit: vec3f = ambient * (0.46 + 0.74 * bounce);
                var direct: vec3f = mix(vec3f(1.0, 0.371, 0.217), vec3f(1.0, 0.764, 0.679), up);
                lit += direct * ((0.58 + 1.23 * lighting) * directional * beam + 0.21 * bounce);
                lit += vec3f(0.547, 0.671, 1.0) * stormLight(q, flash) * (0.78 + 0.48 * rho);
                var loss: f32 = 1.0 - exp(-31.6 * rho * stepLength);
                var weight: f32 = trans * loss;
                radiance += weight * lit;
                depth += weight * (0.513 + 0.461 * rigDepth);
                trans *= 1.0 - loss;
            }
            z += sliceWidth;
        }
    }
    radiance += background.rgb * trans;
    var color: vec3f = sqrt(vec3f(1.0) - exp(-radiance * (1.19 + 0.42 * lighting)));
    if (nmExtendedColor) { return vec4f(color + nmHighlight(radiance * (1.19 + 0.42 * lighting)), clamp(depth + background.a * trans, 0.0, 1.0)); }
    return vec4f(clamp(color, vec3f(0.0), vec3f(1.0)), clamp(depth + background.a * trans, 0.0, 1.0));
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
