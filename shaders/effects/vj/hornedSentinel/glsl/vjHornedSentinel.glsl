#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float hue;
uniform float glow;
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


const float TAU = 6.28318530718;

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

float angleOf(vec2 v) {
    return atan(v.y, v.x + 0.000001);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float segment(vec2 v, vec2 a, vec2 b) {
    vec2 axis = b - a;
    float h = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float pulse(float t) {
    return 0.5 + 0.5 * cos(t);
}

float ridge(float x) {
    float v = max(0.0, x);
    float v2 = v * v;
    return v2 * v2 * v2;
}

vec3 pigment(float tint) {
    vec3 dye = vec3(0.5) + 0.5 * cos(TAU * (vec3(hue + tint) + vec3(0.0, 0.67, 0.33)));
    return dye * dye + vec3(0.016, 0.008, 0.028);
}

// Pixel footprint controls the core. The wider optical halo stays in field units.
vec3 neon(float d, float width, float tint) {
    float span = max(width, 0.55 * fwidth(d));
    float core = bell(d / span) * (width / span);
    float halo = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3(0.55 * core * core);
}

// Signed profile of a rounded band with a moving reflection and two cut edges.
vec3 enamel(float d, float width, float tint, float light) {
    float v = d / width;
    float aa = max(fwidth(v), 0.001);
    float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    float sheen = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    vec3 metal = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
}

// Smooth lattice field. Integer corner products stay inside exact float range.
float grit(vec2 p) {
    vec2 base = floor(p);
    vec2 f = fract(p);
    f = f * f * (vec2(3.0) - 2.0 * f);
    vec4 u = vec4(base.x) + vec4(0.0, 1.0, 0.0, 1.0);
    vec4 v = vec4(base.y) + vec4(0.0, 0.0, 1.0, 1.0);
    u -= 251.0 * floor(u / 251.0);
    v -= 241.0 * floor(v / 241.0);
    vec4 z = (u + vec4(57.0)) * (v + vec4(83.0)) + u * u + v * v;
    z -= 257.0 * floor(z / 257.0);
    z = fract(z * z / 263.0);
    return mix(mix(z.x, z.y, f.x), mix(z.z, z.w, f.x), f.y);
}

float relief(vec2 p) {
    vec2 q = vec2(1.69 * p.x - 1.34 * p.y, 1.34 * p.x + 1.69 * p.y);
    return 0.56 * grit(p) + 0.29 * grit(q) + 0.15 * grit(5.17 * p);
}

vec2 sculpture(vec3 pos, float t) {
    vec3 q = vec3(abs(pos.x), pos.yz);
    float beat = 0.37 * sin(3.0 * t) + 0.18;
    vec3 v = q - vec3(0.0, 0.017, 0.0);
    float shell = (length(v * vec3(1.29, 1.46, 1.71)) - 1.0) * 0.573;
    float cheek = max(v.x + 0.37 * v.z - 0.747, -v.y + 0.72 * v.x - 0.708);
    shell = max(shell, cheek);
    vec2 orbit = rot(vec2(q.x - 0.311, q.y - 0.06), -0.37);
    float socket = length(vec3(orbit.x, orbit.y * 1.53, q.z - 0.578)) - 0.251;
    shell = max(shell, -0.681 * socket);
    float eye = length(vec3(orbit.x, orbit.y * 1.29, q.z - 0.397)) - 0.143;
    float brow = length(vec3(orbit.x, (orbit.y - 0.17) * 3.7, (q.z - 0.438) * 1.89)) - 0.276;
    shell = min(shell, brow * 0.269);
    float crest = max(abs(q.y + 0.03) - 0.59, length(vec2(q.x, q.z - 0.493 + 0.41 * q.y * q.y)) - 0.111);
    shell = min(shell, 0.82 * crest);
    float hinge = 0.178 * beat + 0.124 * sin(2.0 * t - 1.16 * q.y + 0.77 * sin(t - q.y));
    vec2 axis = rot(q.xy - vec2(0.58, 0.37), -hinge) - vec2(0.217, 0.549);
    float arc = length(axis) - 0.531;
    float radius = max(0.025, 0.159 - 0.137 * (axis.x + 0.173));
    float horn = length(vec2(arc, q.z + 0.142 * axis.x)) - radius;
    horn = max(horn, max(-axis.x - 0.361, axis.y - 0.122 - 0.083 * beat));
    vec3 plate = q - vec3(0.638, -1.037 + 0.051 * beat, -0.196);
    float mantle = (length(plate * vec3(1.023, 1.86, 1.53)) - 0.853) * 0.51;
    // The inset neck continues behind the lower edge of the mask.
    vec3 joint = q - vec3(0.0, -0.71, -0.114);
    float band = cos(39.0 * joint.y + 0.55 * beat);
    float collar = length(joint.xz) - 0.391 + 0.102 * joint.y + 0.013 * band;
    mantle = min(mantle, 0.83 * max(collar, abs(joint.y) - 0.321));
    float distanceToSkin = min(shell, mantle);
    float part = 2.0 * step(mantle, shell);
    if (horn < distanceToSkin) { part = 1.0; distanceToSkin = horn; }
    if (eye < distanceToSkin) { part = 3.0; distanceToSkin = eye; }
    return vec2(distanceToSkin, part);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Hot gilded smoke inside a field of broken, counterturning temple rings.
    float sun = length(p);
    float theta = angleOf(p);
    float sigil = cell(sun * 4.2 - 2.0 * t / TAU + 0.14 * sin(9.0 * theta + t));
    float occult = ridge(sin(12.0 * theta + 5.0 * t + 3.0 * sin(3.0 * theta - t)));
    col = (pigment(0.54) * (0.3 + 0.61 * occult) * bell(3.0 * (sun - 0.81)) + pigment(0.68) * (0.08 + 0.88 * occult) * bell(25.0 * sigil));
    // The far vault refracts the central light through successive layers of vapour.
    float radial = length(p);
    float bearing = angleOf(p);
    float spiralFlow = 0.43 * radial + t + 0.238 * sin(3.0 * bearing - 2.0 * t);
    vec2 sootUV = 3.7 * (cos(spiralFlow) * p + sin(spiralFlow) * vec2(-p.y, p.x));
    float soot = relief(sootUV);
    float patina = relief(4.86 * sootUV + vec2(1.29 * soot));
    float fume = bell(13.5 * (soot + 0.26 * patina - 0.71));
    float beam = ridge(cos(7.0 * bearing - 3.0 * t + 2.3 * soot + 0.71 * patina));
    vec3 bronze = mix(pigment(0.583), vec3(1.0, 0.95, 0.66), 0.18);
    vec3 indigo = mix(pigment(0.129), vec3(0.86, 0.91, 1.0), 0.083);
    float descent = bell(1.79 * (radial - 1.123));
    vec3 vault = indigo * (0.073 + 0.312 * soot + 0.293 * fume * patina);
    vault += bronze * (0.17 * fume + 0.21 * beam) * (soot + patina * 0.39);
    col = (0.74 + 0.61 * patina) * col + vault * descent;
    float yaw = 0.29 * sin(t) + 0.074 * sin(3.0 * t);
    float pitch = 0.147 * cos(2.0 * t) - 0.049;
    vec3 eye = vec3(0.0, 0.0, 3.27);
    vec3 ray = normalize(vec3(p, -2.798));
    if (rigChanged()) {
        eye = rigOrigin(eye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0), 3.27);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0));
    }
    eye = vec3(rot(eye.xz, yaw).x, eye.y, rot(eye.xz, yaw).y);
    ray = vec3(rot(ray.xz, yaw).x, ray.y, rot(ray.xz, yaw).y);
    eye = vec3(eye.x, rot(eye.yz, pitch));
    ray = vec3(ray.x, rot(ray.yz, pitch));
    float depth = 1.62;
    float farDepth = 4.87;
    if (rigChanged()) {
        float eyeShift = length(eye) - 3.27;
        depth = max(0.001, depth + eyeShift);
        farDepth += eyeShift;
    }
    float w = max(0.00073, 1.58 / (resolution.y * zoom));
    if (rigChanged()) { w *= rigFov(); }
    float aura = 0.0;
    vec2 result = vec2(1.0);
    for (int i = 0; i < 61; i++) {
        result = sculpture(eye + ray * depth, t);
        if (depth > farDepth || result.x < 0.59 * w) { break; }
        float stride = 0.79 * result.x;
        aura += bell(21.1 * result.x) * stride;
        depth += stride;
    }
    col += pigment(0.139) * (0.48 + glow) * aura;
    if (depth < farDepth && result.x < 1.43 * w) {
        vec3 hit = eye + ray * depth;
        vec2 e = vec2(1.0, -1.0) * max(0.0018, w);
        vec3 grad = e.xyy * sculpture(hit + e.xyy, t).x + e.yyx * sculpture(hit + e.yyx, t).x
            + e.yxy * sculpture(hit + e.yxy, t).x + e.xxx * sculpture(hit + e.xxx, t).x;
        vec3 n = grad / max(length(grad), 0.000001);
        vec3 lamp = normalize(vec3(-0.57 + 0.34 * sin(2.0 * t), 0.74, 0.59));
        float ao = clamp(0.47 * sculpture(hit + 0.09 * n, t).x / 0.09 + 0.53 * sculpture(hit + 0.047 * n, t).x / 0.047, 0.0, 1.0);
        float occlusion = smoothstep(0.0, 0.13, sculpture(hit + 0.039 * n + 0.21 * lamp,t).x);
        vec3 mirror = reflect(ray, n);
        float rim = 1.0 - clamp(dot(n, -ray), 0.0, 1.0);
        float shine = ridge(dot(mirror, lamp));
        float strip = bell(13.8 * (mirror.x + 0.31 * mirror.y + 0.19 * cos(t)));
        float specular = (2.61 * shine * shine + 0.54 * strip) * (0.18 + 0.82 * occlusion);
        float diffuse = 0.11 + 1.17 * max(0.0, dot(n, lamp)) * occlusion;
        vec3 q = vec3(abs(hit.x), hit.yz);
        float grain = relief(18.2 * (q.xy + 0.61 * q.zz));
        float crestLine = bell(82.0 * (q.x - 0.074));
        float mark = cell(7.31 * q.y - 4.5 * q.x + 0.251 * cos(7.1 * q.x + 1.63 * q.z));
        float engraving = bell(13.0 * mark) * smoothstep(0.073, 0.361, q.x);
        vec3 body = indigo * (0.076 + 0.16 * grain) + bronze * 0.37 * engraving;
        vec3 internal = bronze * (0.371 + 1.348 * ridge(cos(7.32 * q.y - 3.0 * t))) * crestLine;
        if (result.y == 1.0) {
            float curl = angleOf(q.xy - vec2(0.797, 0.919));
            float groove = bell(5.27 * sin(17.0 * curl + 0.17 * grain));
            body = bronze * (0.176 + 0.73 * groove + 0.16 * grain);
            internal = pigment(0.47) * groove * (0.29 + 0.16) * ridge(cos(3.0 * curl - 4.0 * t));
        }
        if (result.y == 2.0) {
            float plates = bell(7.0 * sin(31.0 * q.y + 4.9 * q.x + 2.3 * q.z));
            body = bronze * (0.091 + 0.63 * plates);
            internal = indigo * (0.02 + plates * 0.131);
        }
        if (result.y == 3.0) {
            vec2 iris = hit.xy - vec2(sign(hit.x) * 0.311 + 0.057 * sin(t + 1.37 * 0.24), 0.065 + 0.039 * cos(2.0 * t));
            float pupil = length(iris * vec2(1.82, 0.89));
            float blink = 0.951 - 0.37 * smoothstep(0.36, 1.0, -cos(4.0 * t + 1.23 * sin(t)));
            internal = pigment(0.33) * smoothstep(0.028, 0.052, pupil) * blink * (1.36 + 0.16);
            internal += vec3(2.41 * bell(116.0 * (pupil - 0.071)));
        }
        vec3 polished = body * diffuse + (bronze + vec3(0.329)) * specular + indigo * (0.36 + 0.48 * grain) * rim * rim;
        col = mix(col, polished * (0.31 + 0.69 * ao) + internal, 1.0 - smoothstep(0.53, 1.43, result.x / w));
    }
    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
