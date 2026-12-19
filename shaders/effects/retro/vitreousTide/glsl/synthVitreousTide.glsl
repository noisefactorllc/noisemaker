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
uniform float waveHeight;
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

vec2 vtSpin(vec2 p, vec2 axis) {
    return vec2(dot(p, axis), p.y * axis.x - p.x * axis.y);
}

float vtHash(ivec2 id) {
    uint n = uint(id.x) * 1597334677u + uint(id.y) * 3812015801u;
    n = (n ^ (n >> 16u)) * 2246822519u;
    n = (n ^ (n >> 13u)) * 3266489917u;
    return float((n ^ (n >> 16u)) & 16777215u) * (1.0 / 16777216.0);
}

float vtNoise(vec2 p) {
    ivec2 id = ivec2(floor(p));
    vec2 r = fract(p);
    vec2 u = r * r * (vec2(3.0) - 2.0 * r);
    float a = mix(vtHash(id), vtHash(id + ivec2(1, 0)), u.x);
    float b = mix(vtHash(id + ivec2(0, 1)), vtHash(id + ivec2(1)), u.x);
    return mix(a, b, u.y);
}

float vtPow4(float a) {
    float x = a * a;
    return x * x;
}

vec3 vtDome(vec3 ray, vec3 sun, vec2 tide) {
    float alt = max(0.0, ray.y);
    vec2 u = 1.61 * ray.xz / (0.161 + alt);
    u += 0.79 * tide;
    float cloud = 0.523 * vtNoise(u);
    cloud += 0.287 * vtNoise(u * 2.18 + vec2(4.9, 29.7) + 0.326 * tide);
    cloud += 0.134 * vtNoise(u * 4.62 - tide * 0.634);
    cloud += 0.066 * vtNoise(u * 9.93);
    float veil = smoothstep(0.386, 0.81, cloud) * smoothstep(0.024, 0.2, alt);
    float warm = 1.0 - smoothstep(0.0, 0.27, alt);
    vec3 air = mix(vec3(0.208, 0.101, 0.49), vec3(1.0, 0.365, 0.201), warm);
    air = mix(air, vec3(0.048, 0.102, 0.356), smoothstep(0.21, 0.59, alt));
    air += vec3(0.126, 0.389, 0.405) * (1.0 - smoothstep(0.0, 0.093, alt));
    float d = length(ray - sun);
    float glow = 1.0 / (1.0 + 19.4 * d * d);
    air += vec3(1.17, 0.48, 0.183) * glow * lighting;
    vec3 vapor = vec3(0.231, 0.146, 0.486) + vec3(0.869, 0.471, 0.29) * glow;
    vapor += vec3(0.896, 0.486, 0.354) * (1.0 - smoothstep(0.31, 0.69, cloud));
    air = mix(air, vapor, 0.816 * veil);
    float disc = 1.0 - smoothstep(0.095, 0.098 + 0.73 / fullResolution.y, d);
    air += vec3(2.05, 1.71, 1.01) * disc * (1.0 - 0.79 * veil);
    air += vec3(0.342, 0.161, 0.168) / (1.0 + 163.0 * d * d);
    return air;
}

// Angular stratified terrain, opening into a channel in front of the sun.
float vtGround(vec2 p) {
    vec2 q = p * vec2(0.376, 0.294);
    float low = vtNoise(q);
    vec2 nextQ = vec2(1.73 * q.x + 0.94 * q.y, 1.73 * q.y - 0.94 * q.x);
    float ridge = 1.0 - abs(2.0 * vtNoise(nextQ) - 1.0);
    float seam = vtNoise(nextQ * 2.21 + vec2(0.23 * ridge));
    float jagged = low * low + 0.39 * ridge * ridge + 0.281 * seam * detail;
    float valley = smoothstep(0.41, 6.28, abs(p.x + 0.232 * p.y + 0.73));
    float bank = smoothstep(3.0, 8.96, p.y + 0.46 * abs(p.x));
    return bank * (0.436 + 3.76 * valley) * (0.102 + jagged) - 0.341;
}

vec3 vtOrb(vec2 tide) {
    return vec3(0.857 + 0.198 * tide.x, 1.286 + 0.369 * tide.y, 1.034 - 0.223 * tide.x);
}

vec3 vtPearl(vec2 tide) {
    return vec3(-0.17 - 0.58 * tide.y, 2.536 + 0.371 * tide.x, 2.193 + 0.86 * tide.x);
}

float vtBall(vec3 p, vec3 ray, float r) {
    float b = dot(p, ray);
    float c = dot(p, p) - r * r;
    float disc = b * b - c;
    if (disc < 0.0 || b >= 0.0) { return 64.0; }
    return max(0.0, c / max(0.00001, -b + sqrt(disc)));
}

// Clip the ray against opposite faces of each of four diagonal slabs.
float vtCut(vec3 origin, vec3 ray, vec2 axis, float sizeG) {
    vec2 xz = vtSpin(origin.xz, axis);
    vec2 dxz = vtSpin(ray.xz, axis);
    vec3 o = vec3(xz.x, origin.y * 0.903, xz.y);
    vec3 v = vec3(dxz.x, ray.y * 0.903, dxz.y);
    float lo = 0.001;
    float hi = 64.0;
    for (int i = 0; i < 4; i++) {
        float f = float(i);
        vec3 n = vec3(4.0 * fract(f * 0.5) - 1.0, 2.0 * floor(f * 0.5) - 1.0, 1.0);
        float u = dot(n, o);
        float s = dot(n, v);
        if (abs(s) > 0.000001) {
            float a = (-sizeG - u) / s;
            float b = (sizeG - u) / s;
            lo = max(lo, min(a, b));
            hi = min(hi, max(a, b));
        } else if (abs(u) > sizeG) {
            return 64.0;
        }
    }
    if (lo > hi) { return 64.0; }
    return lo;
}

vec2 vtTrace(vec3 origin, vec3 ray, vec2 tide, vec2 axis) {
    vec2 found = vec2(49.0, 0.0);
    if (ray.y < -0.00001 && origin.y > 0.0) {
        float water = -origin.y / ray.y;
        if (water < found.x) { found = vec2(water, 1.0); }
    }
    float ball = vtBall(origin - vtOrb(tide), ray, 1.048);
    if (ball < found.x) { found = vec2(ball, 3.0); }
    float pearl = vtBall(origin - vtPearl(tide), ray, 0.326);
    if (pearl < found.x) { found = vec2(pearl, 4.0); }
    float gem = vtCut(origin - vec3(-1.754, 1.101, 2.114), ray, axis, 1.519);
    if (gem < found.x) { found = vec2(gem, 5.0); }
    float twin = vtCut(origin - vec3(4.54, 0.516, 4.61), ray, vec2(axis.y, -axis.x), 1.239);
    if (twin < found.x) { found = vec2(twin, 6.0); }
    if (ray.z > 0.0001) {
        float d = max(0.0, (2.999 - origin.z) / ray.z);
        float prev = d;
        for (int i = 0; i < 34; i++) {
            if (d > found.x || d > 34.0) { break; }
            vec3 loc = origin + ray * d;
            if (loc.y > 7.33 && ray.y > 0.0) { break; }
            float gap = loc.y - vtGround(loc.xz);
            if (gap <= 0.0) {
                for (int j = 0; j < 4; j++) {
                    float t = 0.5 * (prev + d);
                    vec3 probe = origin + ray * t;
                    if (probe.y > vtGround(probe.xz)) { prev = t; } else { d = t; }
                }
                found = vec2(d, 2.0);
                break;
            }
            prev = d;
            d = min(found.x, d + clamp(0.47 * gap, 0.17, 1.14));
            if (d <= prev) { break; }
        }
    }
    return found;
}

vec3 vtNormal(vec3 q, float id, vec2 tide, vec2 axis, float distanceToEye) {
    if (id == 1.0) {
        float smallWave = 1.0 - smoothstep(6.0, 17.0, distanceToEye);
        vec2 uv = q.xz;
        float swell = vtNoise(uv * vec2(1.71, 6.66) + 0.92 * tide);
        float gust = vtNoise(uv * vec2(3.27, 21.0) + 1.42 * tide);
        vec2 v = uv - vtOrb(tide).xz;
        float r = length(v);
        float ring = sin(25.2 * r - 6.81 * tide.x) / (1.0 + 0.93 * r * r);
        vec2 ns = v * (0.149 * ring / max(0.001, r));
        ns += vec2(0.063 * (swell - 0.5), 0.061 * (gust - 0.5) + 0.023 * sin(uv.y * 7.1 + tide.x * 2.7));
        float dent = 0.096 * (vtNoise(uv * vec2(8.7, 42.1) + tide * 2.49) - 0.5);
        ns.y += detail * smallWave * dent;
        ns *= 2.0 * waveHeight;
        return normalize(vec3(ns.x, 1.0, ns.y));
    }
    if (id == 2.0) {
        float e = 0.016 + distanceToEye / fullResolution.y * 0.247;
        vec2 x = vec2(e, 0.0);
        vec2 z = vec2(0.0, e);
        float nx = vtGround(q.xz - x) - vtGround(q.xz + x);
        float nz = vtGround(q.xz - z) - vtGround(q.xz + z);
        return normalize(vec3(nx, 2.0 * e, nz));
    }
    if (id == 3.0) { return normalize(q - vtOrb(tide)); }
    if (id == 4.0) { return normalize(q - vtPearl(tide)); }
    vec2 spin = axis;
    vec3 pivot = vec3(-1.754, 1.101, 2.114);
    if (id == 6.0) {
        pivot = vec3(4.54, 0.516, 4.61);
        spin = vec2(axis.y, -axis.x);
    }
    vec3 pos = q - pivot;
    vec2 s = vtSpin(sign(vtSpin(pos.xz, spin)), vec2(spin.x, -spin.y));
    return normalize(vec3(s.x, sign(pos.y) * 0.903, s.y));
}

vec3 vtBase(vec3 q, vec3 ray, vec3 n, float id, vec3 sun, vec2 tide) {
    vec3 key = normalize(vec3(sun.x - 0.37, 0.834, -0.25));
    float lit = max(dot(key, n), 0.0);
    vec3 reflected = reflect(ray, n);
    float spot = vtPow4(vtPow4(max(0.0, dot(reflected, sun))));
    vec3 col = vec3(0.0);
    if (id == 1.0) {
        float under = length(q.xz - vtOrb(tide).xz);
        float port = length(q.xz - vec2(-1.754, 2.114));
        float shade = smoothstep(0.21, 1.74, min(under, port));
        col = mix(vec3(0.019, 0.049, 0.146), vec3(0.09, 0.389, 0.449), shade);
        col += vec3(1.21, 0.639, 0.167) * spot * spot;
    } else if (id == 2.0) {
        vec2 st = vec2(q.x + 0.28 * q.z, q.y + 0.064 * q.z);
        float seam = vtNoise(st * vec2(6.1, 21.4));
        float stripe = 0.5 + 0.5 * sin(23.9 * st.y + 2.37 * seam);
        float cap = smoothstep(2.07, 4.599, q.y + 0.795 * n.y + 0.321 * stripe);
        vec3 rock = mix(vec3(0.136, 0.07, 0.251), vec3(0.669, 0.212, 0.326), lit);
        rock *= 0.669 + 0.194 * stripe + 0.391 * seam;
        col = mix(rock, vec3(0.469, 0.607, 0.94), cap);
        col *= 0.41 + 1.191 * lit * lighting;
    } else if (id < 5.0) {
        col = vtDome(reflected, sun, tide);
        if (reflected.y < 0.0) {
            col = mix(vec3(0.014, 0.087, 0.146), vec3(0.219, 0.439, 0.519), 1.0 + reflected.y);
        }
        if (id == 4.0) { col *= vec3(1.441, 0.668, 0.251); }
    } else {
        vec3 tint = vec3(0.789, 0.094, 0.24);
        if (id == 6.0) { tint = vec3(0.253, 0.82, 0.677); }
        float seam = 0.021 * (0.5 + 0.5 * cos(35.0 * q.y));
        col = tint * (0.191 + lit * 0.881 + seam);
        col += vec3(0.54, 0.31, 0.23) * spot;
    }
    float fog = 1.0 - 1.0 / (1.0 + 0.00097 * dot(q, q));
    return mix(col, vec3(0.813, 0.361, 0.349), fog);
}

vec4 scene(vec2 p, float t) {
    vec2 tide = motion * vec2(sin(t), cos(t));
    float spin = -0.516 + 0.717 * tide.x + 0.136 * tide.x * tide.y;
    vec2 axis = vec2(cos(spin), sin(spin));
    vec3 eye = vec3(0.393 + 0.396 * tide.y, 1.566 + 0.186 * tide.x, -5.324 + 0.27 * tide.x);
    vec3 aim = vec3(0.0, 1.297, 1.18);
    vec3 forward = normalize(aim - eye);
    vec3 right = normalize(vec3(forward.z, 0.0, -forward.x));
    vec3 up = cross(forward, right);
    vec3 ray = normalize(1.073 * forward + right * p.x + up * p.y);
    if (rigChanged()) {
        eye = rigOrigin(eye, right, up, forward, length(aim - eye));
        vec3 rigAxial = forward * dot(ray, forward);
        ray = rigDirection(normalize(rigAxial + (ray - rigAxial) * rigFov()), right, up, forward);
    }
    vec3 sun = normalize(vec3(-0.382 + (sunPosition - 0.5) * 1.102 + 0.075 * tide.y, 0.23 + 0.036 * tide.x, 1.0));
    vec2 best = vtTrace(eye, ray, tide, axis);
    float depth = 1.0;
    vec3 col = vec3(0.0);
    if (best.y < 0.5) {
        col = vtDome(ray, sun, tide);
    } else {
        vec3 q = eye + best.x * ray;
        vec3 n = vtNormal(q, best.y, tide, axis, best.x);
        if (best.y != 3.0 && best.y != 4.0) { col = vtBase(q, ray, n, best.y, sun, tide); }
        depth = clamp(best.x / 14.2, 0.0, 1.0);
        if (best.y != 2.0) {
            vec3 reflected = reflect(ray, n);
            if (best.y == 1.0) { reflected.y = abs(reflected.y); }
            vec3 start = q + n * 0.0024;
            vec2 nextHit = vtTrace(start, reflected, tide, axis);
            vec3 bounce = vec3(0.0);
            if (nextHit.y < 0.5) {
                bounce = vtDome(reflected, sun, tide);
            } else {
                vec3 targetPos = start + nextHit.x * reflected;
                vec3 nextN = vtNormal(targetPos, nextHit.y, tide, axis, nextHit.x);
                bounce = vtBase(targetPos, reflected, nextN, nextHit.y, sun, tide);
                if (nextHit.y == 1.0) {
                    vec3 waterSky = vtDome(reflect(reflected, nextN), sun, tide);
                    float grazing = vtPow4(1.0 - clamp(-reflected.y, 0.0, 1.0));
                    bounce = mix(bounce, waterSky, 0.17 + 0.64 * grazing);
                }
            }
            float fresnel = vtPow4(1.0 - clamp(dot(n, -ray), 0.0, 1.0));
            if (best.y == 1.0) {
                col = mix(col, bounce * vec3(0.89, 0.984, 1.064), 0.402 + 0.518 * fresnel);
            } else if (best.y < 5.0) {
                if (best.y == 4.0) { bounce *= vec3(1.479, 0.641, 0.292); }
                col = bounce * 0.984;
                col += vec3(0.32, 0.314, 0.26) * fresnel;
            } else {
                col = mix(col, bounce * vec3(1.22, 0.679, 0.926), 0.173 + 0.39 * fresnel);
            }
        }
    }
    float vignette = 1.0 - 0.191 * smoothstep(0.394, 1.024, length(p));
    col = max(vec3(0.0), col * vignette * (0.516 + 0.766 * lighting));
    vec3 mapped = sqrt(col / (vec3(0.666) + col));
    if (nmExtendedColor) { return vec4(max((mapped - vec3(0.336)) * 1.27 + vec3(0.29), vec3(0.0)) + nmHighlight(col / 0.666), depth); }
    return vec4(clamp((mapped - vec3(0.336)) * 1.27 + vec3(0.29), vec3(0.0), vec3(1.0)), depth);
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
