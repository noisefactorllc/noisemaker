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

// Return the conservative step and the surface coordinate used by the moving inlay.
vec2 field(vec3 point, float t) {
    vec3 q = vec3(rot(point.xy, 0.19 * sin(t) + 0.83 * 0.24), point.z);
    q = vec3(q.x, rot(q.yz, 0.27 + 0.89 * sin(3.0 * t)));
    vec2 s = fold(q.xy, 13.0);
    float spiral = dot(q.xy, vec2(cos(2.0 * t), sin(3.0 * t)) * 0.79);
    float crest = 2.0 * spiral * spiral - dot(q.xy, q.xy);
    float globe = length(vec3(s - vec2(0.76 + 0.09 * crest, 0.0), q.z - 0.24 * spiral)) - 0.121 - 0.043 * 0.18 - 0.068 * spiral;
    float tube = length(vec2(length(q.xy) - 0.55 - 0.046 * sin(4.0 * t - 1.74 * q.x + 2.27 * q.y), q.z + 0.11 * crest)) - 0.048;
    float pearl = length(q) - 0.26 - 0.09 * 0.18 - 0.056 * sin(5.0 * t);
    float d = min(globe * 0.86, min(tube, pearl));
    float stripe = q.z - 0.76 * q.y + 0.42 * q.x;
    return vec2(d, stripe);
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

vec3 colonnade(vec3 sky, vec2 uv, float t, float tint) {
    vec3 eye = vec3(0.96 * cos(t), 0.113 * cos(2.0 * t), 0.39 * sin(2.0 * t));
    vec3 rd = vec3(uv, 1.62);
    if (rigChanged()) {
        eye = rigOrigin(eye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.3);
        rd = rigDirection(vec3(rd.xy * rigFov(), rd.z), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
        if (rd.z < 0.001) { return sky; }
    }
    vec2 dir = normalize(rd.xz);
    float pitch = 1.71;
    float nearest = 128.0;
    vec3 result = sky;
    for (int row = 0; row < 4; row++) {
        float layer = float(row);
        float z = 2.51 + 1.39 * layer;
        if (rigChanged() && z <= eye.z) { continue; }
        float x = eye.x + (z - eye.z) * rd.x / rd.z;
        float id = floor(x / pitch + 0.39 * layer);
        for (int j = 0; j < 2; j++) {
            float index = id + float(j);
            float seed = seedAt(vec2(index, layer + 13.1));
            vec2 centre = vec2((index - 0.39 * layer) * pitch, z);
            vec2 delta = centre - eye.xz;
            float radius = 0.23 + 0.146 * seed;
            float proj = dot(delta, dir);
            float radial = dot(delta, vec2(dir.y,-dir.x));
            float disc = radius * radius - radial * radial;
            if (disc <= 0.0) { continue; }
            float entry = (proj - sqrt(disc)) / length(rd.xz);
            if (entry >= nearest) { continue; }
            vec3 pos = eye + entry * rd;
            vec2 n = (pos.xz - centre) / radius;
            float a = atan(n.x, -n.y + 0.00001);
            float light = max(0.0, dot(n, vec2(-0.76, -0.649)));
            float spec = ridge(cos(a - 0.47 * sin(t + layer) + 0.52));
            float band = 0.5 + 0.5 * cos(3.19 * pos.y + 2.17 * index - 3.0 * t);
            float coral = vaporAt(vec2(3.1 * a, 2.7 * pos.y + 0.69 * sin(3.0 * a + t)));
            float scale = bell(29.0 * (coral - 0.517));
            vec3 stone = pigment(tint + 0.269 * coral) * (0.031 + 0.23 * light * coral);
            stone += pigment(0.193) * (0.063 + 0.587 * spec) * (0.319 + scale) * band;
            nearest = entry;
            result = mix(stone, sky, min(0.79, 0.07 + 0.166 * layer));
        }
    }
    return result;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;

    vec2 drift = vec2(0.47 * cos(t), 0.057 * sin(4.0 * t));
    p -= drift;
    float lens = 2.97 + 0.36 * sin(3.0 * t);
    vec3 ray = normalize(vec3(p, -lens));
    vec3 origin = vec3(0.0, 0.0, 3.55);
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0));
    }
    float reach = 1.38;
    float aim = -dot(origin, ray);
    float entry = reach * reach - dot(origin, origin) + aim * aim;
    float travel = aim - sqrt(max(0.0, entry));
    if (rigChanged()) { travel = max(0.001, travel); }
    float cone = 1.0 / (lens * zoom * resolution.y);
    float farDepth = 5.5;
    if (rigChanged()) {
        cone *= rigFov();
        farDepth = length(origin) + 1.95;
    }
    float closest = 1.0;
    float gapPixels = 1.55;
    float surfaceTravel = travel;
    vec2 surfaceHit = vec2(1.0);
    vec3 pos = origin;
    vec2 hit = vec2(1.0);
    for (int i = 0; i < 66; i++) {
        if (entry < 0.0) { break; }
        pos = origin + travel * ray;
        hit = field(pos, t);
        closest = min(closest, hit.x);
        // A grazing ray can enter the antialiasing band and leave it again.
        // Keep the field and depth of the same sample in screen space.
        float separation = hit.x / max(0.0005, cone * travel);
        if (separation < gapPixels) {
            gapPixels = separation;
            surfaceTravel = travel;
            surfaceHit = hit;
        }
        if (hit.x < max(0.00045, 0.56 * cone * travel) || travel > farDepth) { break; }
        travel += hit.x * 0.74;
    }
    travel = surfaceTravel;
    pos = origin + travel * ray;
    hit = surfaceHit;
    float pixel = max(0.0005, cone * travel);
    float radius = length(pos);
    float coverage = 1.0 - smoothstep(0.34, 1.55, gapPixels);
    // The orbital wake unwinds into a spiral of amber beads.
    vec2 wake = p + drift * 0.49;
    float ring = length(wake);
    float turn = angleOf(wake);
    float spiral = cell(2.22 * ring - (3.0 * turn + 5.0 * t) / TAU);
    float beads = ridge(cos(27.0 * turn + 7.0 * t - 8.0 * ring));
    float trace = bell(8.5 * spiral) * (0.23 + 0.82 * beads);
    col = pigment(0.54 + 0.089 * cos(turn)) * (0.077 + 0.4 * bell(ring - 1.05)) * (0.36 + trace);
    col += pigment(0.12) * (0.1 + 0.68 * trace) * smoothstep(0.3, 0.91, ring) * bell(1.4 * (ring - 0.94));
    col += pigment(0.048) * (0.24 + 0.42 * glow) * bell(5.0 * (ring - 0.37));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    // The nacre chambers turn in an underwater colonnade.
    vec2 stormWindow = vista;
    if (rigChanged()) { stormWindow = rigLayerUV(vista, 2.97 + 0.36 * sin(3.0 * t), 18.0); }
    float beams = vaporAt(vec2(3.1 * stormWindow.x + 1.24 * stormWindow.y + sin(2.0 * t - stormWindow.y), 0.26 * stormWindow.y + 0.74 * cos(t)));
    float shaftLight = smoothstep(-1.22, 1.52, stormWindow.y);
    vec3 grotto = pigment(0.468) * (0.11 + 2.6 * beams * beams * shaftLight);
    grotto += pigment(0.347) * 0.38 * bell(2.4 * (stormWindow.y + 0.41));
    grotto = colonnade(grotto, rot(vista, 0.316 * cos(t)), t, 0.37);
    col = grotto + col * 0.41;
    vec3 haze = col;
    if (coverage > 0.0) {
        // Resolve the front surface before shading the bevel.
        pos += 0.55 * hit.x * ray;
        hit = field(pos, t);
        vec2 e = vec2(1.0, -1.0) * clamp(1.44 * pixel, 0.0021, 0.012);
        vec3 grad = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        vec3 n = grad / max(length(grad), 0.000001);
        vec3 v = reflect(ray, n);
        float rim = 1.0 - clamp(dot(-ray, n), 0.0, 1.0);
        float s = v.y + 0.67 * v.z;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(3.4 * hit.y + 4.0 * t / TAU);
        float line = bell(cut / (0.019 + 0.048 * 0.16 + 3.4 * pixel));
        float shade = smoothstep(-0.97, 0.64, pos.z);
        float tint = 0.074 * hit.y + 0.032 * s + 0.34 * (1.0 - smoothstep(0.44, 0.52, radius));
        col = pigment(tint) * (0.19 + 0.78 * diffuse + 1.74 * sheen);
        col += pigment(tint + 0.25 + 0.06 * s) * (1.91 * rim * rim + (1.58 + 1.39 * 0.16) * line);
        col += vec3(1.86 * specular * specular + 0.48 * sheen * sheen + 0.26 * line * line);
        // Split the reflected light at grazing angles. Keep the recesses dark.
        float fresnel = 0.05 + 0.95 * rim * rim * rim * rim;
        float horizonLight = v.y + 0.13 * v.x + 0.18 * sin(2.0 * t) + 0.16 * pos.y;
        float aperture = 0.026 + 3.7 * pixel;
        vec3 dispersion = (vec3(horizonLight) + vec3(-0.022, 0.0, 0.031) * rim) / aperture;
        vec3 skylight = vec3(1.0) / (vec3(1.0) + dispersion * dispersion);
        float stripFlash = bell((v.x + 0.37 * v.z - 0.18) / aperture) * smoothstep(-0.39, 0.11, v.y);
        col *= 0.590 + 0.22 * diffuse;
        col += 0.820 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        float pearl = 1.0 - smoothstep(0.41, 0.5, radius);
        float iris = bell(16.0 * (length(pos.xy) - 0.16 - 0.04 * cos(5.0 * t)));
        col += pigment(0.47) * (2.53 * pearl * iris + 0.68 * rim);
        col += pigment(0.046) * 1.29 * ridge(cos(11.0 * hit.y + 5.0 * t)) * (0.46 + diffuse);
        // Layered nacre around the black iris.
        vec3 inner = refract(ray, n, 0.686);
        float depth = dot(inner, vec3(0.57, 0.61, -0.31));
        float band = hit.y * 9.0 + 1.81 * depth + 0.124 * sin(23.0 * pos.x + 2.0 * t);
        float nacre = bell(cell(band) / (0.102 + 11.0 * pixel));
        vec3 film = vec3(0.47) + 0.53 * cos(vec3(14.0, 18.0, 22.0) * (0.11 + rim + 0.19 * depth));
        col += film * nacre * (0.45 + 1.69 * sheen);
        col *= 1.0 - 0.87 * pearl * (1.0 - smoothstep(0.062, 0.114, length(pos.xy))) * (1.0 - specular);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.48 + 0.21 * nacre + 0.41 * pearl;
        col += pigment(0.39) * beams * (0.49 + 1.31 * rim + 0.59 * iris);
        col = mix(haze, col * 0.72, coverage);
    }


    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 nearWindow = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(windowUV, 2.97 + 0.36 * sin(3.0 * t), 2.9); }
    vec2 farWindow = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(windowUV, 2.97 + 0.36 * sin(3.0 * t), 4.35); }
    vec2 flowUV = nearWindow + vec2(0.23 * sin(t - 1.71 * nearWindow.y), 0.19 + 0.07 * cos(2.0 * t));
    float motes = 0.46 + 0.64 * 0.16 + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2(0.0, 0.26), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
