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
@group(0) @binding(6) var<uniform> bankHeight: f32;
@group(0) @binding(7) var<uniform> sunPosition: f32;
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

// Use the same integer lattice in both backends. Interpolate in local coordinates.
fn cloudHash(key: vec4u) -> vec4f {
    var x: vec4u = (key ^ (key >> vec4u(16u))) * 2246822519u;
    x = (x ^ (x >> vec4u(13u))) * 3266489917u;
    return vec4f((x ^ (x >> vec4u(16u))) & vec4u(65535u)) * (1.0 / 65535.0);
}

fn cloudNoise(q: vec3f) -> f32 {
    var id: vec3u = vec3u(vec3i(floor(q)));
    var base: u32 = id.x * 1597334677u + id.y * 3812015801u + id.z * 2798796415u;
    var plane: vec4u = vec4u(base, base + 1597334677u, base + 3812015801u, base + 1114383182u);
    var w: vec3f = fract(q);
    w = w * w * (vec3f(3.0) - 2.0 * w);
    var z: vec4f = mix(cloudHash(plane), cloudHash(plane + vec4u(2798796415u)), w.z);
    var y: vec2f = mix(z.xy, z.zw, w.y);
    return mix(y.x, y.y, w.x);
}

// Orthonormal rotation between octaves breaks up the lattice axes.
fn cloudTurn(q: vec3f) -> vec3f {
    return vec3f(0.8 * q.y + 0.6 * q.z,
            -0.8 * q.x + 0.36 * q.y - 0.48 * q.z,
            -0.6 * q.x - 0.48 * q.y + 0.64 * q.z);
}

fn cloudRandom(tile: vec2u) -> f32 {
    var x: u32 = tile.x * 1597334677u + tile.y * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    return f32((x ^ (x >> 13u)) & 65535u) * (1.0 / 65535.0);
}

// Large domes sit on a rolling deck. The wind displaces low and high
// density contours differently so smaller lobes tumble under the main drift.
fn cloudCeiling(q: vec3f) -> f32 {
    var a: vec2f = (q.xz - vec2f(0.77, 2.29)) * vec2f(0.91, 1.16);
    var b: vec2f = (q.xz - vec2f(-1.47, 2.56)) * vec2f(0.78, 0.96);
    var c: vec2f = (q.xz - vec2f(2.18, 3.16)) * vec2f(0.74, 0.85);
    var d: vec2f = (q.xz - vec2f(-0.27, 3.78)) * vec2f(0.82, 1.35);
    var nearCap: f32 = max(0.83 - 0.66 * dot(a, a), 0.56 - 0.69 * dot(b, b));
    var farCap: f32 = max(0.74 - 0.71 * dot(c, c), 0.57 - 0.46 * dot(d, d));
    var bank: f32 = max(max(nearCap, farCap), 0.0);
    return bank + 0.649 * (bankHeight - 0.5) - 0.357 - q.y + 0.057 * q.x;
}

fn cloudFold(q: vec3f, wind: vec3f) -> vec3f {
    return cloudTurn(q * 2.147 + wind * 3.1) + vec3f(3.21, 0.56, 4.39);
}

fn cloudMedium(q: vec3f, wind: vec3f, t: f32) -> f32 {
    var cap: f32 = cloudCeiling(q);
    if (cap < -0.62) { return 0.0; }
    var gust: f32 = motion * sin(t - 3.1 * q.x - 1.63 * q.z + 0.52 * q.y);
    var lump: vec3f = cloudTurn(q * 3.35 + wind + vec3f(0.71 * gust * smoothstep(-0.3, 0.9, q.y), 0.29 * gust, 0.0));
    var fold: vec3f = cloudFold(lump, wind);
    var base: f32 = cap + 0.746 * cloudNoise(lump) + 0.352 * cloudNoise(fold) - 0.589;
    if (base < -0.207) { return 0.0; }
    var eddy: vec3f = cloudTurn(2.081 * fold - 4.4 * wind);
    base += 0.171 * (cloudNoise(eddy) - 0.48);
    var wisp: vec3f = cloudTurn(2.084 * eddy + 7.1 * wind);
    base += (0.054 + detail * 0.048) * (cloudNoise(wisp) - 0.57);
    if (detail > 0.41) {
        base += 0.049 * (cloudNoise(2.13 * cloudTurn(wisp) + 9.4 * wind) - 0.54);
    }
    return smoothstep(-0.057, 0.29, base);
}

fn cloudShade(q: vec3f, wind: vec3f, t: f32) -> f32 {
    var cap: f32 = cloudCeiling(q);
    if (cap < -0.52) { return 0.0; }
    var gust: f32 = motion * sin(t - 3.1 * q.x - 1.63 * q.z + 0.52 * q.y);
    var lump: vec3f = cloudTurn(q * 3.35 + wind + vec3f(0.71 * gust * smoothstep(-0.3, 0.9, q.y), 0.29 * gust, 0.0));
    var base: f32 = cap + 0.746 * cloudNoise(lump) + 0.352 * cloudNoise(cloudFold(lump, wind)) - 0.596;
    return smoothstep(-0.16, 0.39, base);
}

fn cloudSky(ray: vec3f, sun: vec3f, wind: vec3f) -> vec3f {
    var mu: f32 = max(0.0, dot(ray, sun));
    var skyHeight: f32 = smoothstep(-0.09, 0.42, ray.y);
    var sky: vec3f = mix(vec3f(0.617, 0.486, 0.366), vec3f(0.026, 0.109, 0.241), skyHeight);
    var sweep: vec3f = vec3f(ray.x * 2.24, ray.y * 19.5 - 4.1 * ray.x, 1.02) + wind * 1.75;
    var haze: f32 = cloudNoise(sweep) + 0.44 * cloudNoise(cloudTurn(sweep * 2.83)) + 0.18 * cloudNoise(sweep * 6.2);
    sky += vec3f(0.21, 0.179, 0.126) * smoothstep(0.784, 1.403, haze) * skyHeight;
    var halo: f32 = 0.373 * exp(12.0 * (mu - 1.0)) + 1.701 * exp(95.0 * (mu - 1.0));
    var disc: f32 = smoothstep(0.99974, 0.99987, mu);
    return sky + vec3f(1.0, 0.661, 0.338) * (halo + 6.0 * disc) * (0.388 + 1.144 * lighting);
}

fn scene(p: vec2f, t: f32) -> vec4f {
    var wind: vec3f = motion * vec3f(0.36 * sin(t + 0.61 * sin(t)), 0.129 * sin(2.0 * t + 1.17), 0.12 * sin(3.0 * t - 0.36));
    var sun: vec3f = normalize(vec3f(-0.392 + 0.992 * (sunPosition - 0.5), 0.193 + 0.159 * lighting, 1.0));
    var ray: vec3f = normalize(vec3f(p.x, p.y + 0.026 * p.x - 0.031, 1.154));
    var origin: vec3f = vec3f(0.016, 0.0, 0.0);
    if (rigChanged()) {
        var rigRight: vec3f = vec3f(1.0, 0.0, 0.0);
        var rigUp: vec3f = vec3f(0.0, 1.0, 0.0);
        var rigAhead: vec3f = vec3f(0.0, 0.0, 1.0);
        origin = rigOrigin(origin, rigRight, rigUp, rigAhead, 2.746);
        var rigFilm: vec2f = vec2f(p.x, p.y + 0.026 * p.x) * rigFov();
        ray = rigDirection(normalize(vec3f(rigFilm.x, rigFilm.y - 0.031, 1.154)), rigRight, rigUp, rigAhead);
    }
    var sky: vec3f = cloudSky(ray, sun, wind);
    var mu: f32 = max(0.0, dot(ray, sun));
    // Forward scattering toward the sun, with a broad secondary lobe.
    var phase: f32 = 0.396 + 0.173 / pow(max(0.107, 1.509 - 1.383 * mu), 1.5);
    var rayStep: f32 = 4.05 / (41.0 + floor(30.0 * detail));
    var jitter: f32 = 0.26 + 0.48 * cloudRandom(vec2u(vec2i(floor(p * fullResolution.y))));
    var travel: f32 = 0.721 + rayStep * jitter;
    var trans: f32 = 1.0;
    var radiance: vec3f = vec3f(0.0);
    var depth: f32 = 0.0;
    for (var i: i32 = 0; i < 71; i++) {
        if (travel >= 4.771 || trans < 0.006) { break; }
        var q: vec3f = origin + ray * travel;
        var rho: f32 = cloudMedium(q, wind, t);
        if (rho > 0.002) {
            // Beer attenuation from the sample toward the incident light.
            var nearPath: f32 = cloudShade(q + sun * 0.098, wind, t);
            var midPath: f32 = cloudShade(q + sun * 0.302, wind, t);
            var farPath: f32 = cloudShade(q + sun * 0.72, wind, t);
            var optical: f32 = 7.46 * (0.034 * rho + 0.139 * nearPath + 0.309 * midPath + 0.44 * farPath);
            var sunlight: f32 = exp(-optical);
            var diffuse: f32 = exp(-optical * 0.352);
            var scatterSky: vec3f = mix(vec3f(0.058, 0.077, 0.142), vec3f(0.206, 0.288, 0.414), smoothstep(-0.65, 0.57, q.y));
            var beam: vec3f = vec3f(1.0, 0.764, 0.487) * ((0.67 + lighting * 1.15) * phase * sunlight + 0.275 * diffuse);
            var lit: vec3f = scatterSky * (0.69 + 0.381 * diffuse) + beam;
            lit = mix(lit, sky * 0.702, 0.124 * smoothstep(1.46, 4.8, travel));
            var loss: f32 = 1.0 - exp(-10.73 * rho * rayStep);
            var weight: f32 = trans * loss;
            radiance += weight * lit;
            depth += weight * (0.231 + 0.129 * travel);
            trans *= 1.0 - loss;
        }
        travel += rayStep;
    }
    radiance += sky * trans;
    var color: vec3f = sqrt(vec3f(1.0) - exp(-radiance * (1.18 + 0.34 * lighting)));
    if (nmExtendedColor) { return vec4f(color + nmHighlight(radiance * (1.18 + 0.34 * lighting)), clamp(depth + 0.952 * trans, 0.0, 1.0)); }
    return vec4f(clamp(color, vec3f(0.0), vec3f(1.0)), clamp(depth + 0.952 * trans, 0.0, 1.0));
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
