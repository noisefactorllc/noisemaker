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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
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
    vec3 q = vec3(rot(point.xy, 0.39 * sin(t) + 0.24 * 0.67), point.z);
    q = vec3(q.x, rot(q.yz, 0.73 * cos(3.0 * t) + 0.53));
    vec3 a = abs(q);
    if (a.y > a.x) { a = a.yxz; }
    if (a.z > a.y) { a = a.xzy; }
    if (a.y > a.x) { a = a.yxz; }
    float bloom = 0.5 + 0.5 * sin(3.0 * t - 1.41 * q.y + 0.91 * sin(t + q.z));
    vec3 v = abs(a - vec3(0.53 + 0.19 * bloom, 0.26 + 0.105 * sin(3.0 * t - 2.38 * q.z), 0.137 + 0.08 * cos(5.0 * t)));
    float petal = (v.x + v.y + v.z - 0.285 + 0.128 * bloom - 0.088 * 0.18) * 0.57735 - 0.029;
    float seed = (a.x + a.y + a.z - 0.44) * 0.57735 - 0.01;
    float d = min(petal, seed);
    float stripe = a.x - 2.0 * a.z + 0.43 * v.y;
    return vec2(d, stripe);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
float seedAt(vec2 id) {
    uint x = uint(int(id.x)) * 1597334677u + uint(int(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

// Fractures in the obsidian pavement catch glancing light from above.
vec3 tessellate(vec3 sky, vec2 uv, float t, float tint, float lamp) {
    float z = 1.0 / (max(-uv.y, 0.0) + 0.17);
    vec2 p = vec2(uv.x * z + 0.61 * sin(t), 1.52 * z + 0.45 * cos(2.0 * t));
    vec2 id = floor(p);
    float v = seedAt(id);
    vec2 gap = fract(p) - vec2(0.5);
    float cut = abs(gap.y - (v * 1.36 - 0.68) * gap.x - 0.17 * v);
    float d = min(0.5 - max(abs(gap.x), abs(gap.y)), cut);
    float aa = max(0.013, 1.32 * z * z / (resolution.y * zoom));
    float groove = bell(d / aa) * min(1.0, 0.037 / aa);
    float spec = bell(4.3 * (uv.x - lamp + 0.28 * (v - 0.5)));
    float wave = ridge(cos(3.56 * length(p) - 5.0 * t));
    float shine = 0.04 + 0.47 * spec + 0.37 * wave;
    vec3 glass = pigment(tint - 0.162 + 0.12 * v) * (0.035 + 0.4 * spec + 0.18 * v * v);
    glass += pigment(tint) * (0.28 + 2.01 * shine) * groove;
    glass += (vec3(0.18) + pigment(tint + 0.09)) * shine * bell(47.0 * (d - 0.056));
    return mix(sky, glass, smoothstep(0.0, 0.127, -uv.y));
}

vec3 fissures(vec3 sky, vec2 uv, float t, float tint) {
    vec3 eye = vec3(0.19 * sin(2.0 * t), 0.137 * cos(3.0 * t), -0.26 - 0.09 * cos(t));
    vec3 rd = vec3(rot(uv, 0.16 * sin(t)), 1.7);
    if (rigChanged()) {
        eye = rigOrigin(eye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.3);
        rd = rigDirection(vec3(rd.xy * rigFov(), rd.z), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
        if (rd.z < 0.001) { return sky; }
    }
    float best = 99.0;
    vec3 result = sky;
    for (int row = 0; row < 4; row++) {
        float layer = float(row);
        float z = 2.69 + 1.36 * layer;
        if (rigChanged() && z <= eye.z) { continue; }
        float x = eye.x + (z - eye.z) * rd.x / rd.z;
        for (int site = 0; site < 2; site++) {
            float id = floor(x + 0.43 * layer) + float(site);
            float seed = seedAt(vec2(id,layer));
            float wing = 2.0 * step(0.0, rd.y) - 1.0;
            float bend = 2.41 * seed + 0.52 * sin(t + layer);
            float peak = 0.65 + 1.61 * seed + 0.16 * sin(3.0 * t + 4.1 * seed);
            vec3 root = vec3(id - 0.43 * layer, 0.799 * wing * z, z);
            peak = min(peak, abs(root.y) - 0.283);
            vec3 origin = eye - root;
            vec3 localRay = vec3(rot(rd.xz, bend), rd.y);
            vec3 localEye = vec3(rot(origin.xz, bend), origin.y);
            float first = 0.0;
            float flank = 0.0;
            float last = best;
            vec3 n = vec3(0.0);
            // Each mineral is a square pyramid pointing back into the fault.
            for (int k = 0; k < 4; k++) {
                vec2 normal = rot(vec2(1.0, 0.0), float(k) * TAU * 0.25);
                vec3 axis = vec3(normal, -wing * 0.297 / peak);
                float den = dot(localRay, axis);
                float num = 0.297 - dot(localEye, axis);
                if (den < 0.0) {
                    float enter = num / min(-0.00001, den);
                    if (enter > first) {
                        flank = first;
                        first = enter;
                        n = axis;
                    } else { flank = max(flank, enter); }
                } else { last = min(last, num / max(0.00001, den)); }
            }
            if (first < last && first > 0.0) {
                best = first;
                vec3 pos = localEye + first * localRay;
                vec3 mirror = reflect(normalize(localRay), normalize(n));
                float seam = bell(37.0 * (first - flank)) + bell(36.0 * (last - first));
                float amber = ridge(cos(3.4 * mirror.x - 4.2 * mirror.y + t));
                float inclusions = bell(14.0 * cell(3.91 * pos.z + 3.471 * pos.x + 1.937 * pos.y));
                vec3 base = pigment(tint + 0.17 * n.y + 0.19 * seed);
                vec3 crystal = base * (0.087 + 0.28 * inclusions + 0.51 * amber);
                crystal += (vec3(0.28) + pigment(tint + 0.32)) * (0.27 + 1.37 * amber + 0.16) * seam;
                result = mix(crystal, sky, min(0.74, 0.149 * layer + 0.07));
            }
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

    vec2 drift = vec2(0.29 * sin(2.0 * t), 0.044 * cos(4.0 * t));
    p -= drift;
    float lens = 2.62 + 0.18 * cos(3.0 * t);
    vec3 ray = normalize(vec3(p, -lens));
    vec3 origin = vec3(0.0, 0.0, 3.55);
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0));
    }
    float reach = 1.49;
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
    // Refractions in a second layer of turning facets.
    vec2 wall = abs(rot(p + 0.62 * drift, -0.29 * sin(3.0 * t) + 0.49));
    vec2 facet = abs(wall - vec2(1.0 + 0.18 * sin(2.0 * t), 0.48));
    float prism = max(facet.x, facet.y) + 0.24 * abs(facet.x - facet.y);
    float band = cell(2.61 * prism - 3.0 * t / TAU);
    float flash = ridge(cos(3.8 * prism + 4.0 * t));
    col = pigment(0.52 + 0.18 * prism) * (0.086 + 0.34 * flash + 0.15 * cos(TAU * band));
    col += pigment(-0.083) * (0.067 + 0.66 * flash) * bell(11.0 * band);
    col += pigment(0.095) * 0.78 * bell(4.1 * length(p));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    vec2 glacier = vista + vec2(0.113 * sin(t), 0.52);
    float refraction = sin(9.2 * glacier.x + t) + 0.49 * sin(37.5 * glacier.x + 2.0 * t);
    col = 0.23 * col + pigment(0.64) * (0.28 + 0.11 * refraction) * bell(1.5 * (glacier.y - 0.59));
    col += pigment(0.42) * bell(2.6 * length(glacier - vec2(0.76, 0.55)));
    col = fissures(col, vista, t, 0.49);
    col = tessellate(col, glacier + vec2(0.0, 0.267), t, 0.43, 0.76);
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
        float s = v.y + v.x * 0.36;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(1.8 * hit.y - 3.0 * t / TAU);
        float line = bell(cut / (0.019 + 0.048 * 0.16 + 3.4 * pixel));
        float shade = smoothstep(-0.97, 0.64, pos.z);
        float tint = 0.075 * s + 0.127 * n.y - 0.17 * abs(n.x) + 0.083 * sin(4.0 * t);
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
        col *= 0.310 + 0.22 * diffuse;
        col += 1.530 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        float chroma = bell(27.0 * cell(2.92 * hit.y + 0.088 * s));
        float seed = 1.0 - smoothstep(0.33, 0.5, radius);
        col += pigment(0.5) * (1.77 * chroma + 1.85 * seed);
        col += vec3(1.19 * chroma * diffuse + 2.3 * seed * specular);
        // Bent rays expose a second set of inclusions under the facets.
        vec3 inside = refract(ray, n, 0.629);
        vec3 back = abs(pos + inside * (0.157 + 0.161 * rim));
        float seam = min(abs(back.x - back.y), min(abs(back.y - back.z), abs(back.x - back.z)));
        float planes = bell(seam / (0.008 + 1.4 * pixel));
        float fault = cell((back.x + back.y - back.z) * 4.51);
        float glacial = bell(fault / (0.04 + 6.0 * pixel));
        float prismLight = ridge(cos(6.4 * hit.y + 3.0 * t));
        col *= 0.52 + 0.42 * diffuse;
        col += pigment(0.473) * (2.79 * planes + 0.42 * glacial) * (0.45 + prismLight);
        col += vec3(0.46 * planes + 0.87 * glacial * stripFlash + 2.3 * specular * specular);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.47 + 0.35 * diffuse;
        col += pigment(0.62) * (0.13 + 0.92 * rim) * bell(23.0 * (abs(n.y) - 0.47));
        col = mix(haze, col * 0.72, coverage);
    }


    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
