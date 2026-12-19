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
uniform float spiralPitch;
uniform float ribWidth;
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

// A fluted bore exposes recursive vaults at successively finer scales.
// The same folded coordinates drive both the relief and the metal inlay.
vec2 vaultDistance(vec3 point, vec2 hinge) {
    float axial = length(point.xy);
    if (axial < 0.58) { return vec2(0.694 - axial, 1.0); }
    float surge = motion * sin(hinge.x - 1.12 * point.z);
    float twist = point.z * (0.197 + 0.947 * (spiralPitch - 0.5)) + 0.096 * surge;
    float sector = TAU / 7.0;
    vec2 folded = point.xy * cos(twist) + vec2(-point.y, point.x) * sin(twist);
    folded.y = abs(folded.y);
    vec2 b1 = vec2(0.974927912, -0.222520934);
    vec2 b2 = vec2(-0.781831482, 0.623489802);
    vec2 b3 = vec2(-0.433883739, 0.900968868);
    folded -= 2.0 * min(0.0, dot(b1, folded)) * b1;
    folded -= 2.0 * max(0.0, dot(b2, folded)) * b2;
    folded -= 2.0 * max(0.0, dot(b3, folded)) * b3;
    float chord = folded.y / axial;
    float a = chord * (1.0 + chord * chord * (0.16666667 + 0.085 * chord * chord));
    float z = point.z + 0.118 * surge;
    float arc = a * 1.14;
    float swell = cos(4.2 * z + 0.5 * surge);
    float pillar = 1.217 - 0.109 * swell - 0.148 * surge + 0.073 * sin(14.0 * a) * sin(14.0 * a);
    float rim = length(vec2(0.887 * arc, axial - pillar)) - (0.236 + 0.255 * (ribWidth - 0.5));
    float d = min(rim, 1.61 - axial - 0.158 * swell);
    vec2 cell = vec2(arc / (1.14 * sector), 4.2 * z / TAU);
    float trap = 0.41;
    float units = 1.0;
    for (int i = 0; i < 4; i++) {
        vec2 u = abs(fract(cell + vec2(0.5)) - vec2(0.5));
        float s = length((u - vec2(0.218, 0.254)) * vec2(1.0, 1.27));
        float ring = abs(s - 0.181);
        float bay = (0.12 + 0.056 * surge - s) * units;
        float bevel = 0.074 * units;
        float high = 0.028 * units * (0.37 + detail);
        float blend = max(bevel - abs(bay - d), 0.0);
        d = max(min(bay, 2.17 - axial), d) + 0.25 * blend * blend / bevel;
        d -= high * (1.0 - smoothstep(0.017, 0.081, ring));
        trap = min(trap, ring + 0.043 * float(i));
        units *= 0.323;
        cell = cell * 3.0 + vec2(0.0, 0.316);
    }
    float arch = abs(fract(z * 4.2 / TAU + 0.5) - 0.5);
    float flank = axial - (1.12 + 0.206 * cos(a * 7.0));
    float bond = length(vec2(arch * 1.49, flank)) - 0.083;
    float blend = max(0.079 - abs(bond - d), 0.0);
    d = min(d, bond) - 3.164 * blend * blend;
    return vec2(max(0.727 - axial, 0.73 * d), trap);
}

vec3 vaultNormal(vec3 p, vec2 hinge, float e) {
    vec2 h = vec2(e, -e);
    vec3 n = h.xyy * vaultDistance(p + h.xyy, hinge).x
           + h.yyx * vaultDistance(p + h.yyx, hinge).x
           + h.yxy * vaultDistance(p + h.yxy, hinge).x
           + h.xxx * vaultDistance(p + h.xxx, hinge).x;
    return n / max(0.00000001, length(n));
}

vec4 scene(vec2 p, float t) {
    vec2 wind = vec2(t, motion * sin(t - 0.58));
    vec3 eye = vec3(0.274, 0.0, -1.897)
        + vec3(0.0,0.024,0.15) * (motion * (1.0-cos(t+0.35*sin(t))));
    vec3 aim = normalize(vec3(-0.1544, 0.067, 1.0));
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), aim));
    vec3 ray = normalize(aim * 0.801 + right * p.x + cross(aim, right) * p.y);
    vec3 lamp = vec3(-0.053, 0.037, 2.21 + 0.569 * wind.y);
    if (rigChanged()) {
        eye = rigOrigin(eye, right, cross(aim, right), aim, length(lamp - eye));
        vec3 rigAxial = aim * dot(ray, aim);
        ray = rigDirection(normalize(rigAxial + (ray - rigAxial) * rigFov()), right, cross(aim, right), aim);
    }
    float s = 0.11;
    float epsilon = 0.0004;
    vec2 hit = vec2(0.0);
    for (int i = 0; i < 103; i++) {
        hit = vaultDistance(eye + s * ray, wind);
        epsilon = max(0.00038, s * 0.51 / (zoom * fullResolution.y));
        if (hit.x < epsilon || s > 9.8) { break; }
        s += 0.943 * hit.x;
    }
    vec3 q = eye + s * ray;
    float halo = max(0.0, dot(ray, normalize(lamp - eye)));
    float flame = pow(halo, 14.0);
    vec3 ember = vec3(1.0, 0.344, 0.059) * (0.677 + 1.104 * lighting);
    vec3 haze = vec3(0.043, 0.024, 0.039) + ember * (0.22 + 0.568 * flame + 5.0 * pow(halo, 128.0));
    vec3 color = haze;
    if (s < 9.8) {
        vec3 normal = vaultNormal(q, wind, epsilon * 1.44);
        vec3 l = normalize(lamp - q);
        float ao = 0.0;
        float shadow = 1.0;
        for (int i = 0; i < 5; i++) {
            float testD = epsilon * 1.61 + 0.006 * exp2(float(i));
            float clearance = vaultDistance(q + normal * testD, wind).x;
            ao += 0.2 * clamp(clearance / testD, 0.0, 1.0);
            shadow = min(shadow, clamp(vaultDistance(q + normal * epsilon * 2.0 + l * testD * 2.6, wind).x * 2.73 / testD, 0.0, 1.0));
        }
        vec3 bounce = reflect(ray, normal);
        float diffuse = max(0.0, dot(l, normal));
        float edge = pow(clamp(1.0 + dot(ray, normal), 0.0, 1.0), 3.0);
        float glint = pow(max(0.0, dot(l, bounce)), 22.0);
        float gold = 1.0 - smoothstep(0.027, 0.112, hit.y);
        vec3 stone = mix(vec3(0.046, 0.156, 0.152), vec3(0.593, 0.228, 0.072), gold);
        float light = (0.32 + 3.4 * diffuse + 4.19 * glint) * (0.061 + 0.939 * shadow);
        vec3 blue = vec3(0.175, 0.661, 0.959) * (0.261 + 1.73 * pow(max(0.0, bounce.y), 7.0));
        vec3 relief = (0.167 * stone + (stone + vec3(0.154)) * blue + (stone + vec3(0.151)) * light * ember + 0.237 * edge * blue) * (0.104 + 1.446 * ao);
        color = mix(relief, haze, 1.0 - exp(-0.0071 * s * s));
    }
    if (nmExtendedColor) { return vec4(sqrt(vec3(1.0) - exp(-1.28 * color)) + nmHighlight(1.28 * color), clamp(s * 0.126 + 0.129, 0.0, 1.0)); }
    color = sqrt(vec3(1.0) - exp(-1.28 * color));
    return vec4(color, clamp(s * 0.126 + 0.129, 0.0, 1.0));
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
