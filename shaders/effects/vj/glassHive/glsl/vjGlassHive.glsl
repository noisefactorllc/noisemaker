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

// Cast the program view into a layer at its authored distance from the rest eye.
// Bound the slope at grazing angles and keep the image upright through a dolly.
vec2 rigLayerUV(vec2 film, float lens, float depth) {
    vec3 right = vec3(1.0, 0.0, 0.0);
    vec3 up = vec3(0.0, 1.0, 0.0);
    vec3 ahead = vec3(0.0, 0.0, -1.0);
    vec3 eye = rigOrigin(vec3(0.0), right, up, ahead, 5.0);
    vec3 ray = rigDirection(vec3(film * rigFov(), -lens), right, up, ahead);
    float slope = lens / max(-ray.z, 0.12 * length(ray));
    return eye.xy * (lens / depth) + ray.xy * slope * max(0.12, 1.0 + eye.z / depth);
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

vec2 fold(vec2 v, float count) {
    float a = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2(cos(a), abs(sin(a)));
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

// Integer cell IDs keep the same lights in view when the camera reverses.
float seedAt(vec2 id) {
    uint x = uint(int(id.x)) * 1597334677u + uint(int(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

// Recessed wall panels, grilles, and travelling lights at successive depths.
vec3 gallery(vec2 uv, float t, float tint, float corners) {
    vec2 ray = rot(uv, 0.19 * sin(t));
    float a = atan(ray.y, ray.x + 0.000001);
    float sector = TAU / corners;
    float local = fract(a / sector + 0.5) - 0.5;
    float span = max(0.045, length(ray) * cos(sector * local));
    float travel = 2.6 / span + 0.77 * sin(t);
    vec2 panel = vec2((local + floor(a / sector + 0.5)) * 5.0, travel);
    vec2 id = floor(panel);
    id.x = fract(id.x / (5.0 * corners)) * (5.0 * corners);
    float depth = seedAt(floor(id + vec2(0.1)));
    vec2 seam = abs(fract(panel) - vec2(0.5));
    float gap = max(seam.x, seam.y);
    float light = ridge(cos(2.0 * travel - 5.0 * t));
    float gate = smoothstep(0.24, 0.84, span);
    float groove = bell(71.0 * (gap - 0.435));
    float slit = bell(131.0 * (seam.x - 0.33)) * step(0.68, depth);
    vec3 plate = pigment(tint + 0.27 * depth) * (0.046 + 0.28 * depth * depth) * (1.0 - smoothstep(0.43, 0.5, gap));
    plate += pigment(tint + 0.39) * (0.054 + 0.42 * light) * groove;
    plate += (pigment(tint + 0.17) + vec3(0.31)) * (0.21 + 1.84 * light) * slit;
    return plate * gate;
}

vec2 sculpture(vec3 pos, float t) {
    vec2 q = fold(rot(pos.xy, 0.201 * sin(t) + 0.158 * sin(3.0 * t)), 6.0);
    float warp = 0.169 * cos(2.0 * t - 1.81 * pos.z) + 0.11 * 0.18;
    float crown = q.x + abs(pos.z) * (0.431 + warp) - 0.691;
    crown = max(crown, abs(pos.z) - 0.559);
    float core = max(q.x - 0.262, abs(pos.z) - 0.776);
    vec2 cellUV = q - vec2(0.493, 0.0);
    float well = max(cellUV.y, dot(abs(cellUV), vec2(0.8660254,0.5)));
    float frame = max(crown, 0.144 + 0.051 * 0.24 - well);
    float rail = length(vec2(q.x - 0.73 - 0.13 * sin(2.0 * t + 1.83 * pos.y), pos.z)) - 0.061;
    return vec2(min(core, min(frame,rail)),min(q.x, well));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 windowUV = p;

    // A field of hexagonal baffles turns behind the growing cells.
    vec2 farCell = fold(rot(p, -0.33 * sin(2.0 * t)), 6.0);
    float depthUV = log(0.12 + farCell.x);
    float tier = cell(2.2 * depthUV + 4.0 * t / TAU);
    float edge = abs(farCell.y) / (farCell.x + 0.01);
    col += pigment(0.51) * (0.06 + 0.78 * bell(12.0 * tier)) * (0.12 + ridge(cos(11.0 * edge))) * smoothstep(0.38, 1.06, farCell.x);

    vec2 q = rot(p * (1.12 + 0.27 * cos(2.0 * t)), 0.46 * sin(t)) + vec2(0.077 * sin(t), 0.23 + 0.09 * cos(2.0 * t));
    float weight = 1.0;
    for (int i = 0; i < 7; i++) {
        float k = float(i);
        q = (1.7 + 0.18 * sin(2.0 * t - k)) * fold(q, 6.0) - vec2(1.0 + 0.13 * 0.18, 0.26);
        q = rot(q, 0.3 + 0.16 * 0.24 + 0.42 * sin(2.0 * t - 0.5 * k));
        vec2 v = abs(q);
        float d = max(v.y, dot(v, vec2(0.8660254, 0.5))) - 0.41;
        float s = angleOf(q);
        float tint = 0.13 * k + 0.122 * cos(s);
        float spark = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * 0.16) * neon(d, 0.026 + 0.021 * 0.16, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.16 + 0.63 * spark);
        col += weight * pigment(tint) * (1.0 - smoothstep(-0.025, 0.0, d)) * (0.09 + 0.22 * pulse(4.0 * q.x - t));
        float bezel = bell(47.0 * (d + 0.061));
        float cut = ridge(cos(6.0 * s + t + 0.4 * k));
        col += weight * pigment(tint - 0.13) * bezel * (0.13 + cut);
        weight *= 0.74 * (0.38 + 0.62 * smoothstep(0.031, 0.131, abs(d)));
    }

    col *= 0.76;
    float transmission = bell(4.5 * dot(col, vec3(0.28, 0.55, 0.17)));
    vec2 hallWindow = windowUV;
    if (rigChanged()) { hallWindow = rigLayerUV(windowUV, 2.83, 10.0); }
    col += gallery(rot(hallWindow, 0.35), t, 0.052, 6.0) * transmission;
    col *= 0.66;

    float yaw = 0.47 + 0.31 * cos(t);
    float pitch = 0.49 * sin(2.0 * t);
    vec3 eye = vec3(0.0, 0.0, 3.27);
    vec3 ray = normalize(vec3(p, -2.83));
    if (rigChanged()) {
        eye = rigOrigin(eye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0), 3.27);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0));
    }
    eye = vec3(rot(eye.xz, yaw).x, eye.y, rot(eye.xz, yaw).y);
    ray = vec3(rot(ray.xz, yaw).x, ray.y, rot(ray.xz, yaw).y);
    eye = vec3(eye.x, rot(eye.yz, pitch));
    ray = vec3(ray.x, rot(ray.yz, pitch));
    float depth = 1.69;
    float farDepth = 4.71;
    if (rigChanged()) {
        float eyeShift = length(eye) - 3.27;
        depth = max(0.001, depth + eyeShift);
        farDepth += eyeShift;
    }
    float w = max(0.00073, 1.58 / (resolution.y * zoom));
    if (rigChanged()) { w *= rigFov(); }
    float aura = 0.0;
    vec2 result = vec2(1.0);
    for (int i = 0; i < 50; i++) {
        result = sculpture(eye + ray * depth, t);
        if (depth > farDepth || result.x < 0.59 * w) { break; }
        float stride = 0.793 * result.x;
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
        vec2 q = fold(rot(hit.xy,0.201 * sin(t) + 0.158 * sin(3.0 * t)),6.0);
        float a = angleOf(hit.xy);
        float line = bell(12.14 * cell(7.0 * hit.z + 1.26 * q.x));
        float ridgeLight = bell(113.0 * (q.y - 0.58 * q.x));
        float tone = 0.23 + 0.131 * cos(6.0 * a + 3.1 * hit.z - 2.0 * t);
        vec3 glass = pigment(tone) * (0.047 + line * 0.193 + 0.231 * diffuse);
        float caustic = ridge(cos(6.0 * a - 4.0 * t + 11.1 * hit.z));
        vec3 polished = mix(0.526 * col,glass,0.39) + specular * (pigment(tone + 0.24) + vec3(0.33));
        polished += pigment(0.291) * rim * 0.74;
        vec3 internal = pigment(0.113 + 0.12 * hit.z) * (0.17 + caustic + 0.16) * (0.13 + ridgeLight + 0.31 * line);
        internal += pigment(0.391) * bell(81.0 * (result.y - 0.171)) * (0.23 + 0.77 * caustic);
        col = mix(col, polished * (0.31 + 0.69 * ao) + internal, 1.0 - smoothstep(0.53, 1.43, result.x / w));
    }
    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
