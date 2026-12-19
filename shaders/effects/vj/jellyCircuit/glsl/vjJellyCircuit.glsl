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

float densityAt(vec2 p) {
    vec2 a = floor(p);
    vec2 uv = fract(p);
    vec2 u = uv * uv * (vec2(3.0) - 2.0 * uv);
    float b = mix(seedAt(a), seedAt(a + vec2(1.0, 0.0)), u.x);
    float c = mix(seedAt(a + vec2(0.0, 1.0)), seedAt(a + vec2(1.0)), u.x);
    return mix(b, c, u.y);
}

float vaporAt(vec2 p) {
    vec2 q = p;
    float density = 0.0;
    float scale = 0.53;
    for (int j = 0; j < 5; j++) {
        density += scale * densityAt(q);
        q = vec2(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

// Glints remain inside their cells. The two planes share a camera and drift at different depths.
vec3 pinlights(vec2 uv, float scale, float t, float tint, float defocus) {
    vec2 q = uv * scale;
    vec2 id = floor(q);
    float depth = seedAt(id);
    float orbit = TAU * seedAt(id + vec2(11.0, 27.0));
    vec2 center = vec2(0.17) + 0.66 * vec2(seedAt(id + vec2(97.0, 0.0)), seedAt(id - vec2(23.0, 79.0)));
    vec2 wind = vec2(cos(orbit + t), sin(orbit + 2.0 * t));
    vec2 delta = fract(q) - center - 0.076 * wind;
    float d = length(delta);
    float dotSize = 0.013 + 0.012 * depth;
    float aperture = max(dotSize + defocus * depth, 1.23 * scale / (resolution.y * zoom));
    float normalized = d / aperture;
    float transmission = dotSize / aperture;
    float glint = 0.36 + 0.64 * ridge(cos(orbit - 2.0 * t));
    float brightness = 8.0 * depth * depth * depth * glint * transmission * transmission;
    float light = bell(normalized) * (1.0 - smoothstep(0.035, 0.092, d));
    float rays = bell(110.0 * delta.x) + bell(110.0 * delta.y);
    light += 0.092 * rays * bell(21.0 * d) * smoothstep(0.8, 1.0, depth);
    return (pigment(tint + 0.21 * depth) + vec3(0.32)) * light * brightness;
}

// Fold a glowing dust lane back into shadow before adding the nearer stars.
vec3 nebula(vec2 uv, float t, float tint, vec2 starUV) {
    vec2 lane = rot(uv, 0.52) + vec2(0.11 * sin(t - 1.73 * uv.y), 0.06);
    float folds = vaporAt(lane * vec2(1.6, 2.7) + vec2(cos(2.0 * t - 1.71 * lane.y), sin(t + 1.13 * lane.x)) * 0.47);
    float strand = lane.y + 1.31 * (folds - 0.48) - 0.21 * sin(2.5 * lane.x + t);
    float gas = vaporAt(lane * vec2(4.7, 8.1) + vec2(3.0 * folds, strand));
    float rim = bell(8.1 * strand) * smoothstep(0.27, 0.83, gas);
    vec3 light = pigment(tint + 0.27 * folds) * (0.093 + 1.38 * rim) * gas;
    light += pigment(tint - 0.28) * bell(14.0 * (strand + 0.12)) * (0.18 + gas * gas);
    light += pinlights(lane, 27.0, t, tint, 0.0) * (0.81 - 0.6 * gas);
    light *= 0.16 + 0.84 * smoothstep(0.18, 0.55, gas);
    light += pinlights(starUV + vec2(0.34, 0.0), 8.0, t, tint + 0.31, 0.007);
    return light;
}

// A spherical surface with a moving band of reflected light and a dark limb.


void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 windowUV = p;

    vec2 lens = p - vec2((0.31 + 0.18 * 0.24) * cos(t), 0.087 * sin(2.0 * t));
    vec2 q = rot(lens, 0.21 * sin(2.0 * t - 2.41 * length(lens))) * (0.78 + 0.13 * cos(3.0 * t));
    float weight = 1.0;
    for (int i = 0; i < 9; i++) {
        float k = float(i);
        q = abs(q) / max(0.16, dot(q, q)) - vec2(0.94 + 0.21 * 0.18, 0.79 + 0.19 * 0.24);
        q = rot(q, 0.29 * sin(2.0 * t + k));
        float d = length(q) - 0.43;
        float s = q.y * 2.0 + t;
        float tint = k * 0.13 + 0.125 * cos(s);
        float spark = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * 0.16) * neon(d, 0.012 + 0.011 * 0.16, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += weight * 0.84 * enamel(d, 0.073, tint + 0.07, s + t);
        weight *= 0.68 * (0.47 + 0.53 * smoothstep(0.0, 0.13, abs(d)));
    }
    col *= 0.38;
    vec3 ray = normalize(vec3(lens, 2.831));
    vec3 rayEye = vec3(0.0);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 2.831);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    float best = 12.0;
    vec3 foremost = vec3(0.0);
    float opacity = 0.0;
    for (int i = 0; i < 27; i++) {
        float k = float(i);
        float orbit = k * 2.399963 + 0.77 * sin(t - 0.87 * k);
        float radial = 0.27 * sqrt(k);
        float incline = 0.63 * sin(2.0 * t + 0.47 * radial);
        vec2 limb = rot(vec2(radial * sin(orbit), 0.42 * cos(k * 1.31 + 2.0 * t)),incline);
        vec3 centre = vec3(radial * cos(orbit), limb.x, 2.839 + limb.y);
        float size = 0.134 + 0.166 * (0.5 + 0.5 * cos(k * 3.91 + 2.0 * t + 0.88 * cos(t - k))) + 0.063 * 0.18;
        if (i == 0) { size = 0.384 + 0.124 * 0.18; }
        if (rigChanged()) { centre -= rayEye; }
        float along = dot(centre,ray);
        if (rigChanged() && along <= 0.0) { continue; }
        vec3 delta = along * ray - centre;
        float disc = size * size - dot(delta,delta);
        if (disc > 0.0) {
            float h = sqrt(disc);
            vec3 n = (delta - h * ray) / size;
            vec3 mirror = reflect(ray,n);
            float rim = 1.0 - h / size;
            float tint = 0.133 + 0.27 * sin(0.871 * k + t);
            float spark = ridge(dot(mirror, normalize(vec3(-0.39,0.43,-0.71))));
            float current = 3.0 * t - 0.85 * k + 2.1 * limb.y;
            float filament = bell(18.7 * (n.y + 0.11 * sin(7.0 * n.x + 2.37 * n.z - current)));
            float arc = mirror.x + 0.36 * mirror.y + 0.41 * mirror.z - 0.29 * sin(2.41 * mirror.y - current);
            float ribbon = bell(12.1 * arc) * (0.26 + 0.74 * smoothstep(0.06, 0.69, -mirror.z));
            vec3 glass = pigment(tint) * (0.091 + 1.319 * rim * rim + 0.519 * filament);
            glass += (pigment(tint + 0.231) + vec3(0.34)) * (1.49 * spark + 0.971 * ribbon);
            glass *= smoothstep(0.0, 0.038, h);
            if (along - h < best) {
                col += foremost * 0.263;
                foremost = glass;
                best = along - h;
                opacity = (0.171 + 0.73 * rim) * smoothstep(0.0, 0.024, h);
            } else { col += glass * 0.261; }
        }
    }
    col = col * (1.0 - opacity) + foremost;

    col *= 0.76;
    float transmission = bell(4.5 * dot(col, vec3(0.28, 0.55, 0.17)));
    vec2 cloudWindow = windowUV;
    if (rigChanged()) { cloudWindow = rigLayerUV(windowUV, 2.831, 54.0); }
    vec2 starWindow = windowUV;
    if (rigChanged()) { starWindow = rigLayerUV(windowUV, 2.831, 11.0); }
    col += nebula(rot(cloudWindow, 4.23), t, 0.14, rot(starWindow, 4.23)) * transmission;

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 nearWindow = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(windowUV, 2.831, 2.9); }
    vec2 farWindow = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(windowUV, 2.831, 4.35); }
    vec2 flowUV = nearWindow + vec2(0.23 * sin(t - 1.71 * nearWindow.y), 0.19 + 0.07 * cos(2.0 * t));
    float motes = 0.46 + 0.64 * 0.16 + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2(0.0, 0.26), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
