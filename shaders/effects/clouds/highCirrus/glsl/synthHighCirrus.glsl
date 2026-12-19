#version 300 es
precision highp float;
precision highp int;
const bool nmExtendedColor = false;

// Extend the highlight shoulder smoothly above diffuse white.
vec3 nmHighlight(vec3 light) {
    vec3 excess = max(light - vec3(1.0), vec3(0.0));
    return sqrt(vec3(1.0) + excess * (excess / (vec3(1.0) + excess))) - vec3(1.0);
}


uniform vec2 fullResolution;
uniform float time;
uniform float zoom;
uniform float rotation;
uniform float phase;
uniform float motion;
uniform float bankHeight;
uniform float sunPosition;
uniform float detail;
uniform float lighting;
out vec4 fragColor;
uniform mat4 viewMatrix;
uniform float viewTanHalfFov;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
bool rigChanged() {
    return any(notEqual(viewMatrix[3].xyz, vec3(0.0, 0.0, -5.0))) ||
        any(notEqual(viewMatrix[0].xyz, vec3(1.0, 0.0, 0.0))) ||
        any(notEqual(viewMatrix[1].xyz, vec3(0.0, 1.0, 0.0))) ||
        any(notEqual(viewMatrix[2].xyz, vec3(0.0, 0.0, 1.0))) ||
        viewTanHalfFov != 0.5773502691896258;
}

float rigFov() {
    return viewTanHalfFov / 0.5773502691896258;
}

vec3 rigOrigin(vec3 eye, vec3 right, vec3 up, vec3 ahead, float focusDistance) {
    vec3 offset = -viewMatrix[3].xyz;
    vec3 position = vec3(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    vec3 shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

vec3 rigDirection(vec3 ray, vec3 right, vec3 up, vec3 ahead) {
    vec3 localRay = vec3(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    vec3 worldRay = vec3(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}


const float PI = 3.14159265359;
const float TAU = 6.28318530718;

// Use the same integer lattice in both backends. Interpolate in local coordinates.
vec4 cloudHash(uvec4 key) {
    uvec4 x = (key ^ (key >> uvec4(16u))) * 2246822519u;
    x = (x ^ (x >> uvec4(13u))) * 3266489917u;
    return vec4((x ^ (x >> uvec4(16u))) & uvec4(65535u)) * (1.0 / 65535.0);
}

float cloudNoise(vec3 q) {
    uvec3 id = uvec3(ivec3(floor(q)));
    uint base = id.x * 1597334677u + id.y * 3812015801u + id.z * 2798796415u;
    uvec4 plane = uvec4(base, base + 1597334677u, base + 3812015801u, base + 1114383182u);
    vec3 w = fract(q);
    w = w * w * (vec3(3.0) - 2.0 * w);
    vec4 z = mix(cloudHash(plane), cloudHash(plane + uvec4(2798796415u)), w.z);
    vec2 y = mix(z.xy, z.zw, w.y);
    return mix(y.x, y.y, w.x);
}

// Orthonormal rotation between octaves breaks up the lattice axes.
vec3 cloudTurn(vec3 q) {
    return vec3(0.8 * q.y + 0.6 * q.z,
            -0.8 * q.x + 0.36 * q.y - 0.48 * q.z,
            -0.6 * q.x - 0.48 * q.y + 0.64 * q.z);
}

float cloudRandom(uvec2 tile) {
    uint x = tile.x * 1597334677u + tile.y * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    return float((x ^ (x >> 13u)) & 65535u) * (1.0 / 65535.0);
}

// Large domes sit on a rolling deck. The wind displaces low and high
// density contours differently so smaller lobes tumble under the main drift.
float cloudCeiling(vec3 q) {
    vec2 a = (q.xz - vec2(0.77, 2.29)) * vec2(0.91, 1.16);
    vec2 b = (q.xz - vec2(-1.47, 2.56)) * vec2(0.78, 0.96);
    vec2 c = (q.xz - vec2(2.18, 3.16)) * vec2(0.74, 0.85);
    vec2 d = (q.xz - vec2(-0.27, 3.78)) * vec2(0.82, 1.35);
    float nearCap = max(0.83 - 0.66 * dot(a, a), 0.56 - 0.69 * dot(b, b));
    float farCap = max(0.74 - 0.71 * dot(c, c), 0.57 - 0.46 * dot(d, d));
    float bank = max(max(nearCap, farCap), 0.0);
    return bank + 0.649 * (bankHeight - 0.5) - 0.357 - q.y + 0.057 * q.x;
}

vec3 cloudFold(vec3 q, vec3 wind) {
    return cloudTurn(q * 2.147 + wind * 3.1) + vec3(3.21, 0.56, 4.39);
}

float cloudMedium(vec3 q, vec3 wind, float t) {
    float cap = cloudCeiling(q);
    if (cap < -0.62) { return 0.0; }
    float gust = motion * sin(t - 3.1 * q.x - 1.63 * q.z + 0.52 * q.y);
    vec3 lump = cloudTurn(q * 3.35 + wind + vec3(0.71 * gust * smoothstep(-0.3, 0.9, q.y), 0.29 * gust, 0.0));
    vec3 fold = cloudFold(lump, wind);
    float base = cap + 0.746 * cloudNoise(lump) + 0.352 * cloudNoise(fold) - 0.589;
    if (base < -0.207) { return 0.0; }
    vec3 eddy = cloudTurn(2.081 * fold - 4.4 * wind);
    base += 0.171 * (cloudNoise(eddy) - 0.48);
    vec3 wisp = cloudTurn(2.084 * eddy + 7.1 * wind);
    base += (0.054 + detail * 0.048) * (cloudNoise(wisp) - 0.57);
    if (detail > 0.41) {
        base += 0.049 * (cloudNoise(2.13 * cloudTurn(wisp) + 9.4 * wind) - 0.54);
    }
    return smoothstep(-0.057, 0.29, base);
}

float cloudShade(vec3 q, vec3 wind, float t) {
    float cap = cloudCeiling(q);
    if (cap < -0.52) { return 0.0; }
    float gust = motion * sin(t - 3.1 * q.x - 1.63 * q.z + 0.52 * q.y);
    vec3 lump = cloudTurn(q * 3.35 + wind + vec3(0.71 * gust * smoothstep(-0.3, 0.9, q.y), 0.29 * gust, 0.0));
    float base = cap + 0.746 * cloudNoise(lump) + 0.352 * cloudNoise(cloudFold(lump, wind)) - 0.596;
    return smoothstep(-0.16, 0.39, base);
}

vec3 cloudSky(vec3 ray, vec3 sun, vec3 wind) {
    float mu = max(0.0, dot(ray, sun));
    float skyHeight = smoothstep(-0.09, 0.42, ray.y);
    vec3 sky = mix(vec3(0.617, 0.486, 0.366), vec3(0.026, 0.109, 0.241), skyHeight);
    vec3 sweep = vec3(ray.x * 2.24, ray.y * 19.5 - 4.1 * ray.x, 1.02) + wind * 1.75;
    float haze = cloudNoise(sweep) + 0.44 * cloudNoise(cloudTurn(sweep * 2.83)) + 0.18 * cloudNoise(sweep * 6.2);
    sky += vec3(0.21, 0.179, 0.126) * smoothstep(0.784, 1.403, haze) * skyHeight;
    float halo = 0.373 * exp(12.0 * (mu - 1.0)) + 1.701 * exp(95.0 * (mu - 1.0));
    float disc = smoothstep(0.99974, 0.99987, mu);
    return sky + vec3(1.0, 0.661, 0.338) * (halo + 6.0 * disc) * (0.388 + 1.144 * lighting);
}

vec4 scene(vec2 p, float t) {
    vec3 wind = motion * vec3(0.36 * sin(t + 0.61 * sin(t)), 0.129 * sin(2.0 * t + 1.17), 0.12 * sin(3.0 * t - 0.36));
    vec3 sun = normalize(vec3(-0.392 + 0.992 * (sunPosition - 0.5), 0.193 + 0.159 * lighting, 1.0));
    vec3 ray = normalize(vec3(p.x, p.y + 0.026 * p.x - 0.031, 1.154));
    vec3 origin = vec3(0.016, 0.0, 0.0);
    if (rigChanged()) {
        vec3 rigRight = vec3(1.0, 0.0, 0.0);
        vec3 rigUp = vec3(0.0, 1.0, 0.0);
        vec3 rigAhead = vec3(0.0, 0.0, 1.0);
        origin = rigOrigin(origin, rigRight, rigUp, rigAhead, 2.746);
        vec2 rigFilm = vec2(p.x, p.y + 0.026 * p.x) * rigFov();
        ray = rigDirection(normalize(vec3(rigFilm.x, rigFilm.y - 0.031, 1.154)), rigRight, rigUp, rigAhead);
    }
    vec3 sky = cloudSky(ray, sun, wind);
    float mu = max(0.0, dot(ray, sun));
    // Forward scattering toward the sun, with a broad secondary lobe.
    float phase = 0.396 + 0.173 / pow(max(0.107, 1.509 - 1.383 * mu), 1.5);
    float rayStep = 4.05 / (41.0 + floor(30.0 * detail));
    float jitter = 0.26 + 0.48 * cloudRandom(uvec2(ivec2(floor(p * fullResolution.y))));
    float travel = 0.721 + rayStep * jitter;
    float trans = 1.0;
    vec3 radiance = vec3(0.0);
    float depth = 0.0;
    for (int i = 0; i < 71; i++) {
        if (travel >= 4.771 || trans < 0.006) { break; }
        vec3 q = origin + ray * travel;
        float rho = cloudMedium(q, wind, t);
        if (rho > 0.002) {
            // Beer attenuation from the sample toward the incident light.
            float nearPath = cloudShade(q + sun * 0.098, wind, t);
            float midPath = cloudShade(q + sun * 0.302, wind, t);
            float farPath = cloudShade(q + sun * 0.72, wind, t);
            float optical = 7.46 * (0.034 * rho + 0.139 * nearPath + 0.309 * midPath + 0.44 * farPath);
            float sunlight = exp(-optical);
            float diffuse = exp(-optical * 0.352);
            vec3 scatterSky = mix(vec3(0.058, 0.077, 0.142), vec3(0.206, 0.288, 0.414), smoothstep(-0.65, 0.57, q.y));
            vec3 beam = vec3(1.0, 0.764, 0.487) * ((0.67 + lighting * 1.15) * phase * sunlight + 0.275 * diffuse);
            vec3 lit = scatterSky * (0.69 + 0.381 * diffuse) + beam;
            lit = mix(lit, sky * 0.702, 0.124 * smoothstep(1.46, 4.8, travel));
            float loss = 1.0 - exp(-10.73 * rho * rayStep);
            float weight = trans * loss;
            radiance += weight * lit;
            depth += weight * (0.231 + 0.129 * travel);
            trans *= 1.0 - loss;
        }
        travel += rayStep;
    }
    radiance += sky * trans;
    vec3 color = sqrt(vec3(1.0) - exp(-radiance * (1.18 + 0.34 * lighting)));
    if (nmExtendedColor) { return vec4(color + nmHighlight(radiance * (1.18 + 0.34 * lighting)), clamp(depth + 0.952 * trans, 0.0, 1.0)); }
    return vec4(clamp(color, vec3(0.0), vec3(1.0)), clamp(depth + 0.952 * trans, 0.0, 1.0));
}

vec4 renderAt(vec2 coord) {
    vec2 uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    float theta = rotation * PI / 180.0;
    vec2 p = cos(theta) * uv + sin(theta) * vec2(-uv.y, uv.x);
    float t = TAU * fract(motion == 0.0 ? phase : time + phase);
    return scene(p, t);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
