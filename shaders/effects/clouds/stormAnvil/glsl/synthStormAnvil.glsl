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
uniform float windShear;
uniform float lightning;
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

vec4 stormHash(uvec4 key) {
    uvec4 x = (key ^ (key >> uvec4(16u))) * 2246822519u;
    x = (x ^ (x >> uvec4(13u))) * 3266489917u;
    return vec4((x ^ (x >> uvec4(16u))) & uvec4(65535u)) * (1.0 / 65535.0);
}

// Wrapping the two adjacent Z planes independently lets rising eddies
// travel through a whole period without reversing direction.
float stormNoise(vec3 q, uint maskZ) {
    uvec3 id = uvec3(ivec3(floor(q)));
    uint key = id.x * 1597334677u + id.y * 3812015801u;
    uvec4 plane = uvec4(key, key + 1597334677u, key + 3812015801u, key + 1114383182u);
    uint z0 = (id.z & maskZ) * 2798796415u;
    uint z1 = ((id.z + 1u) & maskZ) * 2798796415u;
    vec3 f = fract(q);
    vec3 w = f * f * (vec3(3.0) - 2.0 * f);
    vec4 a = mix(stormHash(plane + uvec4(z0)), stormHash(plane + uvec4(z1)), w.z);
    vec2 b = mix(a.xy, a.zw, w.y);
    return mix(b.x, b.y, w.x);
}

float stormJitter(uvec2 id) {
    uint key = id.x * 1597334677u + id.y * 3812015801u;
    key = (key ^ (key >> 16u)) * 2246822519u;
    return float((key ^ (key >> 13u)) & 65535u) / 65535.0;
}

float stormDome(vec3 v, vec3 scale, float radius) {
    vec3 d = v * scale;
    return radius - length(d);
}

// A rising turret punches through a sheared ice shelf. Smaller towers
// break out in front of the column and merge at the condensation level.
float stormHull(vec3 q) {
    float shaft = stormDome(q - vec3(-0.154, 0.421, 0.082), vec3(1.0, 0.76, 0.94), 0.238);
    float top = stormDome(q - vec3(-0.115, 0.664, 0.092), vec3(1.0, 0.94, 0.94), 0.173);
    float wing = stormDome(q - vec3(0.17, 0.644, 0.133), vec3(0.286, 1.14, 0.55), 0.146);
    float flank = stormDome(q - vec3(-0.393, 0.318, 0.047), vec3(1.07, 0.90, 0.87), 0.166);
    float tower = stormDome(q - vec3(0.051, 0.387, -0.079), vec3(1.04, 0.83, 0.93), 0.155);
    float base = stormDome(q - vec3(-0.055, 0.19, 0.04), vec3(0.231, 1.07, 0.51), 0.144);
    float bank = max(max(flank, tower), max(shaft, top));
    float body = max(bank, max(base, wing));
    return min(body, min(2.0 * (q.y - 0.119), 1.7 * (0.859 - q.y)));
}

vec3 stormShear(vec3 q, vec3 wind) {
    float height = smoothstep(0.16, 0.83, q.y);
    float spread = 1.0 - 0.28 * height;
    float drift = height * height * (0.116 + 0.442 * (windShear - 0.5) + 0.084 * wind.x);
    return vec3(q.x - drift - 0.047 * wind.z, q.y * (1.0 - 0.049 * wind.y), q.z + 0.041 * wind.x * spread);
}

float stormCloud(vec3 q, vec3 wind, float rise, bool shade) {
    float hull = stormHull(q);
    if (hull < -0.274) { return 0.0; }
    vec3 lump = vec3(0.8 * q.x - 0.6 * q.z, 0.6 * q.x + 0.8 * q.z, q.y);
    float dome = stormNoise(lump * 6.09 + 0.42 * wind + vec3(0.45, 1.6, 2.03), 255u);
    float body = hull + 0.246 * (dome - 0.49);
    if (body < -0.149) { return 0.0; }
    vec3 roll = vec3(q.x + 0.109 * q.y, q.z, q.y);
    float tuft = stormNoise(roll * 12.18 + vec3(1.94, 0.25, -rise), 3u);
    body += (0.135 * motion) * (tuft - 0.49);
    if (shade) { return smoothstep(-0.024, 0.079, body); }
    if (body < -0.080) { return 0.0; }
    vec3 edge = vec3(lump.x, 0.8 * lump.y - 0.6 * lump.z, 0.6 * lump.y + 0.8 * lump.z);
    float puff = stormNoise(edge * 23.2 + 1.47 * wind, 255u);
    body += 0.067 * (puff - 0.52);
    if (detail > 0.16) {
        float curl = stormNoise(lump * 44.6 + vec3(0.4, 2.19, -4.0 * rise), 15u);
        body += (0.034 * motion) * (curl - 0.5);
    }
    if (detail > 0.46) {
        body += 0.019 * (stormNoise(roll * 84.2 - 3.1 * wind, 255u) - 0.51);
    }
    return smoothstep(-0.019, 0.069, body);
}

// The two charge regions scatter through the cloud medium. Each pulse
// has a short attack and an overlapping afterglow around the same time in each cycle.
float stormPulse(float t, float delay) {
    float first = exp(118.0 * (cos(t - delay) - 1.0));
    float echo = exp(60.0 * (cos(t - delay - 0.205) - 1.0));
    return first + 0.51 * echo;
}

float stormLight(vec3 q, vec2 flash) {
    vec3 a = (q - vec3(-0.207, 0.467, -0.085)) * vec3(5.6, 7.4, 6.2);
    vec3 b = (q - vec3(0.149, 0.241, -0.064)) * vec3(4.1, 8.3, 7.8);
    vec2 falloff = vec2(1.0) / (vec2(1.0) + vec2(dot(a, a), dot(b, b)));
    return dot(falloff * falloff, flash);
}

// Distant veils of precipitation descend toward a nearly black plain.
vec4 stormSky(vec2 p, vec3 wind, vec2 flash, float rise) {
    float y = p.y;
    float x = p.x;
    float ridge = 0.014 * stormNoise(vec3(7.0 * x, 1.54, 3.0), 255u);
    ridge += 0.005 * stormNoise(vec3(24.0 * x, 2.8, 9.2), 255u);
    ridge += 0.002 * stormNoise(vec3(91.0 * x, 7.1, 3.9), 255u);
    float edge = 1.12 / fullResolution.y;
    float plain = 1.0 - smoothstep(ridge - edge, ridge + edge, y);
    float dawn = exp(-3.9 * (x + 0.632) * (x + 0.632));
    float upper = smoothstep(0.028, 0.82, y);
    vec3 sky = mix(vec3(0.048, 0.103, 0.287), vec3(0.0037, 0.0124, 0.069), upper);
    sky += mix(vec3(0.075, 0.046, 0.038), vec3(0.801, 0.251, 0.115), dawn) * exp(-9.8 * max(0.0, y));
    vec3 streak = vec3(2.9 * x - wind.x, 38.1 * y - 3.47 * x, 0.44 * wind.y);
    float veil = stormNoise(streak, 255u) + 0.42 * stormNoise(2.17 * streak, 255u);
    sky += vec3(0.035, 0.029, 0.064) * smoothstep(0.73, 1.27, veil) * (1.0 - upper);
    float slant = x - 0.204 * y - 0.04 * wind.z;
    float rain = stormNoise(vec3(slant * 15.0, wind.z, y * 2.0 + rise), 3u);
    rain += 0.54 * stormNoise(vec3(slant * 48.0, 1.12 + wind.z, y * 4.8 + 2.0 * rise), 7u);
    float shaft = exp(-7.1 * (slant + 0.045) * (slant + 0.045)) * (1.0 - smoothstep(0.116, 0.264, y));
    vec3 mist = vec3(0.023, 0.034, 0.081) + vec3(0.018, 0.03, 0.069) * (flash.x + flash.y);
    sky = mix(sky, mist, shaft * clamp(0.673 + 0.225 * rain, 0.0, 0.987));
    float dust = stormNoise(vec3(8.0 * x, y * 126.0, 1.78), 255u);
    float haze = exp(27.0 * min(0.0, y - ridge));
    vec3 ground = vec3(0.001, 0.0014, 0.0043) + vec3(0.006, 0.0062, 0.012) * haze * (0.44 + dust);
    ground += vec3(0.009, 0.003, 0.001) * haze * dawn;
    return vec4(mix(sky, ground, plain), mix(0.963, 0.36 + 0.46 * haze, plain));
}

vec4 scene(vec2 p, float t) {
    vec3 wind = motion * vec3(sin(t - 0.39 * cos(t)), 0.61 * cos(2.0 * t - 0.24), sin(2.0 * t + 1.63));
    float rise = 4.0 * t / TAU;
    vec2 flash = vec2(stormPulse(t, 0.14), 0.78 * stormPulse(t, 3.78));
    flash = (vec2(0.078, 0.045) + (2.3 * lightning * motion) * flash) * (0.45 + 0.84 * lighting);
    vec2 view = vec2(p.x, p.y + 0.389);
    vec3 sun = normalize(vec3(-0.83, 0.28 + 0.16 * lighting, 0.49));
    vec3 ray = vec3(0.52 * view, 1.0);
    vec3 rigEye = vec3(0.0, 0.0, -1.0 / 0.52);
    float rigEntry = 0.0;
    float rigScale = 1.0;
    float rigRayLength = 1.0;
    bool rigMarch = view.y > 0.0;
    if (rigChanged()) {
        vec3 rigRight = vec3(1.0, 0.0, 0.0);
        vec3 rigUp = vec3(0.0, 1.0, 0.0);
        vec3 rigAhead = vec3(0.0, 0.0, 1.0);
        rigEye = rigOrigin(rigEye, rigRight, rigUp, rigAhead, 1.0 / 0.52);
        vec2 rigFilm = p * rigFov() + vec2(0.0, 0.389);
        rigRayLength = length(vec3(0.52 * rigFilm, 1.0));
        ray = rigDirection(normalize(vec3(0.52 * rigFilm, 1.0)), rigRight, rigUp, rigAhead);
        view = ray.xy / (0.52 * max(0.4, abs(ray.z)));
        vec3 rigInv = (2.0 * step(vec3(0.0), ray) - vec3(1.0)) / max(abs(ray), vec3(0.000001));
        vec3 rigLow = (vec3(-1.3, -0.1, -0.514) - rigEye) * rigInv;
        vec3 rigHigh = (vec3(1.5, 1.1, 0.676) - rigEye) * rigInv;
        vec3 rigNear = min(rigLow, rigHigh);
        vec3 rigFar = max(rigLow, rigHigh);
        rigEntry = max(0.0, max(rigNear.x, max(rigNear.y, rigNear.z)));
        float rigExit = min(rigFar.x, min(rigFar.y, rigFar.z));
        rigMarch = rigExit > rigEntry;
        rigScale = max(0.0, rigExit - rigEntry) / 1.19;
    }
    vec4 background = stormSky(view, wind, flash, rise);
    float cosSun = max(0.0, dot(normalize(ray), sun));
    float directional = 0.76 + 0.78 * cosSun * cosSun;
    float sliceWidth = 1.19 / (33.0 + floor(detail * 26.0));
    float stepLength = sliceWidth * length(ray);
    if (rigChanged()) {
        stepLength = sliceWidth * rigScale;
    }
    float z = -0.514 + (0.18 + 0.64 * stormJitter(uvec2(ivec2(floor(p * fullResolution.y))))) * sliceWidth;
    float trans = 1.0;
    vec3 radiance = vec3(0.0);
    float depth = 0.0;
    if (rigMarch) {
        for (int i = 0; i < 59; i++) {
            if (trans < 0.005 || z >= 0.676) { break; }
            vec3 world = vec3(view, 0.0) + ray * z;
            float rigDepth = z;
            if (rigChanged()) {
                float rigTravel = rigEntry + (z + 0.514) * rigScale;
                world = rigEye + ray * rigTravel;
                rigDepth = rigTravel / rigRayLength - 1.0 / 0.52;
            }
            vec3 q = stormShear(world, wind);
            float rho = stormCloud(q, wind, rise, false);
            if (rho > 0.001) {
                // Integrate optical depth in widening intervals toward the low sun.
                float nearD = stormCloud(stormShear(world + sun * 0.034, wind), wind, rise, true);
                float midD = stormCloud(stormShear(world + sun * 0.113, wind), wind, rise, true);
                float farD = stormCloud(stormShear(world + sun * 0.259, wind), wind, rise, true);
                float tau = 27.7 * (0.011 * rho + 0.051 * nearD + 0.115 * midD + 0.184 * farD);
                float beam = exp(-tau);
                float bounce = exp(-0.265 * tau);
                float up = smoothstep(0.115, 0.77, q.y);
                vec3 ambient = mix(vec3(0.009, 0.012, 0.033), vec3(0.102, 0.129, 0.236), up);
                vec3 lit = ambient * (0.46 + 0.74 * bounce);
                vec3 direct = mix(vec3(1.0, 0.371, 0.217), vec3(1.0, 0.764, 0.679), up);
                lit += direct * ((0.58 + 1.23 * lighting) * directional * beam + 0.21 * bounce);
                lit += vec3(0.547, 0.671, 1.0) * stormLight(q, flash) * (0.78 + 0.48 * rho);
                float loss = 1.0 - exp(-31.6 * rho * stepLength);
                float weight = trans * loss;
                radiance += weight * lit;
                depth += weight * (0.513 + 0.461 * rigDepth);
                trans *= 1.0 - loss;
            }
            z += sliceWidth;
        }
    }
    radiance += background.rgb * trans;
    vec3 color = sqrt(vec3(1.0) - exp(-radiance * (1.19 + 0.42 * lighting)));
    if (nmExtendedColor) { return vec4(color + nmHighlight(radiance * (1.19 + 0.42 * lighting)), clamp(depth + background.a * trans, 0.0, 1.0)); }
    return vec4(clamp(color, vec3(0.0), vec3(1.0)), clamp(depth + background.a * trans, 0.0, 1.0));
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
