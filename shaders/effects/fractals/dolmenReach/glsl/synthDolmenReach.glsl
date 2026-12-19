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
uniform float stoneFold;
uniform float archSpan;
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

float drHash(ivec2 cellId) {
    uint a = uint(cellId.x) * 1597334677u + uint(cellId.y) * 3812015801u;
    a = (a ^ (a >> 16u)) * 2246822519u;
    a = (a ^ (a >> 13u)) * 3266489917u;
    return float((a ^ (a >> 16u)) & 16777215u) * (1.0 / 16777216.0);
}

float drNoise(vec2 p) {
    ivec2 id = ivec2(floor(p));
    vec2 f = fract(p);
    vec2 u = f * f * (vec2(3.0) - 2.0 * f);
    float a = mix(drHash(id), drHash(id + ivec2(1, 0)), u.x);
    float b = mix(drHash(id + ivec2(0, 1)), drHash(id + ivec2(1)), u.x);
    return mix(a, b, u.y);
}

float drFbm(vec2 p) {
    vec2 q = p;
    float sum = 0.0;
    float weight = 0.53;
    for (int i = 0; i < 4; i++) {
        sum += weight * drNoise(q);
        q = vec2(1.78 * q.x - 1.13 * q.y, 1.13 * q.x + 1.78 * q.y) + vec2(3.8, 5.2);
        weight *= 0.5;
    }
    return sum;
}

// Three monoliths share the same folded stone. Shear sends the side
// formations deeper into the valley so they silhouette against the mist.
float drStone(vec3 p, float t) {
    float pressure = motion * sin(t - 0.672 * p.x + 0.928 * p.y);
    float hinge = 0.451 + 0.566 * (stoneFold - 0.5) + 0.098 * pressure;
    float side = max(0.0, abs(p.x) - 3.62);
    float x = abs(abs(p.x + 0.34 + 0.19 * (p.y - 1.7)) - 4.81) - 4.81;
    x = abs(x);
    float y = p.y - 2.15 - 0.114 * side;
    float z = p.z - 0.46 - 0.16 * p.x - 0.51 * side;
    float block = max(max(0.423 * y - 0.977, x * 0.308 - 1.0), abs(z) * 0.52 - 0.935);
    float arch = 0.533 + 0.437 * (archSpan - 0.5) + 0.122 * pressure - max(0.392 * x, 0.239 * x + 0.45 * y);
    float d = max(block, arch);
    if (d > 0.145) { return d * 1.29; }

    // Intersect successive folded cubes. Keep the most restrictive
    // surface at each scale, including the open vault under the lintel.
    vec3 q = vec3(0.294 * x, 0.413 * y, 0.49 * z);
    float level = 1.0;
    for (int i = 0; i < 4; i++) {
        vec3 r = abs(q);
        float hi = max(r.x, r.y);
        float lo = min(r.x, r.y);
        float big = max(hi, r.z);
        float mid = min(hi, max(lo, r.z));
        float small = min(lo, r.z);
        float twist = hinge + 0.026 * pressure * float(i) + float(i) * (detail - 0.46) * 0.114;
        q.x = 2.682 * big + twist * mid - 1.73;
        q.y = 2.682 * mid - twist * big - 1.59;
        q.z = 1.01 - abs(small * 2.72 - 1.01);
        level *= 2.78;
        vec3 cube = abs(q);
        float face = max(max(cube.x, cube.y), cube.z);
        d = max(d, (face - 1.064) / level);
    }
    return d * 1.31;
}

vec3 drNormal(vec3 pos, float e, float t) {
    vec3 d1 = vec3(e, -e, -e);
    vec3 d2 = vec3(-e, -e, e);
    vec3 d3 = vec3(-e, e, -e);
    vec3 d4 = vec3(e);
    vec3 g = d1 * drStone(pos + d1, t) + d2 * drStone(pos + d2, t);
    g += d3 * drStone(pos + d3, t) + d4 * drStone(pos + d4, t);
    return g * (1.0 / sqrt(max(1.0e-18, dot(g, g))));
}

vec3 drSky(vec3 ray, vec3 sun, vec2 drift) {
    vec2 sky = ray.xy / max(0.22, ray.z);
    float layer = drFbm(vec2(sky.x * 4.7, sky.y * 15.2) + drift * 0.51);
    float haze = 1.0 - smoothstep(0.07, 0.64, sky.y + 0.26 * (layer - 0.41));
    vec3 col = mix(vec3(0.024, 0.051, 0.111), vec3(0.471, 0.339, 0.292), haze);
    col += vec3(0.203, 0.112, 0.066) * layer * (0.37 + haze);
    float delta = length(ray - sun);
    float halo = 1.0 / (1.0 + 31.0 * delta * delta);
    col += vec3(1.14, 0.57, 0.224) * halo * (0.49 + 0.91 * lighting);
    float rim = 1.0 - smoothstep(0.073, 0.078 + 0.62 / fullResolution.y, delta);
    col += vec3(2.75, 2.79, 2.12) * rim * (0.38 + lighting);
    float ridge = 0.111 * drFbm(vec2(sky.x * 9.31, 1.96)) - 0.018;
    float mountain = 1.0 - smoothstep(ridge - 0.002, ridge + 0.004, sky.y);
    return mix(col, vec3(0.084, 0.107, 0.149) + vec3(0.53, 0.243, 0.096) * halo, 0.89 * mountain);
}

vec4 scene(vec2 p, float t) {
    vec2 drift = motion * vec2(sin(2.0 * t - 0.47), cos(t));
    vec3 eye = vec3(0.28, 1.613, -8.9088)
        + vec3(0.46,0.0,0.0) * (motion * (sin(t-0.21*sin(t))));
    vec3 forward = normalize(vec3(-0.24, 0.502, 9.64));
    vec3 right = normalize(vec3(forward.z, 0.0, -forward.x));
    vec3 up = cross(forward, right);
    vec3 ray = normalize(1.034 * forward + p.x * right + p.y * up);
    float rigSkip = 5.2;
    if (rigChanged()) {
        vec3 rigOriginal = eye;
        eye = rigOrigin(eye, right, up, forward, 9.64 / forward.z);
        vec3 rigAxial = forward * dot(ray, forward);
        ray = rigDirection(normalize(rigAxial + (ray - rigAxial) * rigFov()), right, up, forward);
        rigSkip = max(0.018, rigSkip - length(eye - rigOriginal));
    }
    vec3 sun = normalize(vec3(-0.043, 0.064 + 0.022 * drift.y, 1.0));
    vec3 lightDir = normalize(vec3(-0.59 + 0.23 * drift.x, 0.59 + 0.08 * drift.y, 0.57));
    float px = 1.0 / max(fullResolution.y, 1.0);
    float floorT = eye.y / max(0.0001, -ray.y);
    if (rigChanged()) {
        if (floorT <= 0.0) { floorT = 34.0; }
    }
    float limit = min(24.0, floorT);
    float dist = 5.2;
    if (rigChanged()) {
        dist = rigSkip;
    }
    float hit = 0.0;
    float eps = 0.001;
    float dust = 0.0;
    for (int i = 0; i < 75; i++) {
        if (dist >= limit) { break; }
        float sd = drStone(eye + ray * dist, t);
        eps = max(0.00085, min(0.00118, 0.243 * px) * dist);
        if (sd < eps) {
            hit = 1.0;
            break;
        }
        dust += min(0.028, 0.000158 / max(0.0007, sd));
        dist += sd;
    }
    vec3 col = vec3(0.0);
    float depth = 1.0;
    float bearing = max(dot(ray, sun), 0.0);
    float halo = 1.0 / (1.0 + 33.0 * (1.0 - bearing));
    if (hit > 0.5) {
        vec3 pos = eye + dist * ray;
        vec3 n = drNormal(pos, max(0.0014, eps * 0.81), t);
        float relief = drStone(pos + n * 0.163, t) * 4.76;
        relief += drStone(pos + n * 0.451, t) * 1.259;
        float ao = clamp(relief, 0.036, 1.0);
        float shade = clamp(drStone(pos + lightDir * 0.267, t) * 7.35, 0.0, 1.0);
        shade *= clamp(drStone(pos + lightDir * 1.17, t) * 3.19, 0.0, 1.0);
        float diffuse = max(0.0, dot(n, lightDir));
        float glint = 1.0 - clamp(dot(n, -ray), 0.0, 1.0);
        vec2 vein = vec2(pos.x + 0.57 * pos.z, pos.y + 0.38 * pos.z);
        float ore = drFbm(vein * vec2(6.1, 14.3));
        float fault = abs(fract(6.07 * vein.y + 0.69 * ore + 0.09 * vein.x) - 0.5);
        float seam = (1.0 - smoothstep(0.006, 0.086, fault)) * smoothstep(0.51, 0.79, ore);
        float pulse = 0.51 + 0.49 * motion * sin(t - 1.34 * pos.y + 0.35 * pos.x);
        vec3 basalt = mix(vec3(0.033, 0.063, 0.087), vec3(0.174, 0.249, 0.279), ore);
        basalt *= 0.81 + 0.45 * n.y + detail * (ore - 0.42);
        col = basalt * ao * 0.83;
        col += vec3(0.996, 0.528, 0.224) * diffuse * shade * (0.39 + lighting) * (0.41 + ore);
        col += vec3(0.152, 0.251, 0.327) * glint * glint * (0.23 + ao);
        col += vec3(1.41, 0.493, 0.133) * seam * pulse * detail * lighting;
        float fog = smoothstep(6.64, 17.82, dist);
        fog = clamp(fog + 0.27 * (1.0 - smoothstep(0.07, 1.21, pos.y)), 0.0, 0.91);
        col = mix(col, vec3(0.112, 0.148, 0.191) + vec3(0.57, 0.329, 0.156) * halo, fog);
        depth = clamp(dist / 20.0, 0.0, 1.0);
    } else if (floorT < 34.0) {
        vec3 bed = eye + floorT * ray;
        vec2 uv = bed.xz;
        float channel = abs(uv.x + 0.42 * sin(uv.y * 0.87) + 0.84);
        float ripple = drFbm(uv * vec2(3.87, 31.0) + vec2(0.21 * motion * sin(t - 1.11 * uv.y), 0.84 * motion * cos(2.0 * t + 1.79 * uv.x)));
        float silt = drFbm(uv * vec2(1.74, 2.14));
        float dry = smoothstep(0.45, 1.74, channel + 0.94 * (silt - 0.49));
        float wet = 1.0 - dry;
        float sparkle = smoothstep(0.46, 0.749, ripple + 0.161 * (silt - 0.5));
        float gleam = wet * (0.126 + 1.73 * sparkle) + 0.094 * dry * ripple;
        col = vec3(0.044, 0.091, 0.116) * (0.17 + silt + 0.34 * ripple);
        col += vec3(1.127, 0.569, 0.203) * gleam * (0.16 + 0.69 * lighting);
        col = mix(col, vec3(0.112, 0.148, 0.191) + vec3(0.53, 0.268, 0.099) * halo, smoothstep(6.34, 28.0, floorT));
        depth = clamp(floorT / 20.0, 0.0, 1.0);
    } else {
        col = drSky(ray, sun, drift);
    }
    col += vec3(0.623, 0.291, 0.119) * halo * (0.59 + lighting) * (0.061 + 0.48 * min(0.51, dust));
    float vignette = 1.0 - 0.287 * smoothstep(0.286, 1.053, length(p));
    vec3 exposed = max(vec3(0.0), col * (0.83 + 0.41 * lighting) * vignette);
    if (nmExtendedColor) { return vec4(sqrt(exposed / (vec3(0.847) + exposed)) + nmHighlight(exposed / 0.847), depth); }
    return vec4(sqrt(exposed / (vec3(0.847) + exposed)), depth);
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
