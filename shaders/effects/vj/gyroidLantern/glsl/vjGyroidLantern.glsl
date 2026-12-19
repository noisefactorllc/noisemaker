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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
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

// Return the conservative step and the surface coordinate used by the moving inlay.
vec2 field(vec3 point, float t) {
    vec3 q = vec3(rot(point.xy, 0.18 * sin(2.0 * t) + 0.73 * 0.24), point.z);
    q = vec3(q.x, rot(q.yz, 0.84 * cos(3.0 * t) + 0.28));
    vec3 w = q * (5.05 + 0.81 * sin(4.0 * t)) + vec3(t, -2.0 * t, 2.0 * t + 0.84 * sin(t + 1.36 * q.y));
    float pore = dot(sin(w), cos(w.yzx));
    float d = max(length(q) - 0.89, (abs(pore) - 0.39 + 0.19 * 0.18 + 0.127 * sin(3.0 * t - 3.73 * q.z + 1.6 * q.x)) / 11.6) - 0.012;
    float stripe = q.y + 0.33 * q.x + 0.19 * sin(w.z + w.y);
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

vec3 fissures(vec3 sky, vec2 uv, float t, float tint) {
    vec3 eye = vec3(0.26 * sin(2.0 * t), 0.137 * cos(2.0 * t), -0.21 - 0.14 * cos(t));
    vec3 rd = vec3(rot(uv, 0.31 * cos(t)), 1.7);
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
            float peak = 0.63 + 1.19 * seed + 0.16 * sin(3.0 * t + 4.1 * seed);
            vec3 root = vec3(id - 0.43 * layer, 0.716 * wing * z, z);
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
    windowUV.x = windowUV.x * 1.38;
    p *= 1.13;

    vec2 drift = vec2(0.33 * sin(2.0 * t), 0.06 * sin(3.0 * t));
    p -= drift;
    float lens = 3.15 + 0.33 * sin(3.0 * t + 0.7);
    vec3 ray = normalize(vec3(p, -lens));
    vec3 origin = vec3(0.0, 0.0, 3.55);
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0));
    }
    float reach = 1.24;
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
    // Wavering light through the membrane pools behind the openings.
    vec2 deep = p + 0.74 * drift;
    float beam = deep.x + 0.47 * deep.y + 0.28 * cos(2.0 * deep.y + 2.0 * t);
    float caustic = sin(6.0 * beam - 2.0 * t) + 0.42 * sin(12.0 * beam + deep.y + 3.0 * t);
    float water = bell(0.94 * deep.x) * smoothstep(-1.49, 1.35, deep.y);
    col = pigment(0.11 + 0.078 * deep.x) * (0.072 + water * (0.34 + 0.36 * ridge(0.69 * caustic)));
    col += pigment(-0.045) * (0.08 + 0.23 * glow) * water * bell(3.4 * caustic);
    float flare = length(p - vec2(0.18 * cos(3.0 * t), 0.22 * sin(4.0 * t)));
    col += pigment(0.45) * (1.19 + 0.86 * glow) * bell(3.7 * flare) + vec3(1.41 * bell(13.0 * flare));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    // A glowing membrane in the hollow beneath the reef.
    vec2 cavity = rot(vista, 0.14 * sin(t));
    float shaft = vaporAt(cavity * vec2(3.94, 0.93) + vec2(0.66 * cos(t + 1.31 * cavity.y), 0.56 * sin(2.0 * t - 1.71 * cavity.x)));
    float shoal = smoothstep(-0.51, 1.12, cavity.y - 0.18 * cavity.x);
    vec3 seaGlow = pigment(0.011) * (0.14 + 1.77 * shaft * shaft) * shoal;
    seaGlow += pigment(0.18) * 0.48 * bell(2.1 * cavity.y);
    col = fissures(seaGlow, vista * vec2(1.12, 1.21), -t, 0.089) + 0.54 * col;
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
        float s = v.x + 0.4 * v.y;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(hit.y * 1.8 - 4.0 * t / TAU);
        float line = bell(cut / (0.019 + 0.048 * 0.16 + 3.4 * pixel));
        float shade = smoothstep(-0.97, 0.64, pos.z);
        float tint = 0.084 * s + 0.071 * pos.y + 0.043 * sin(3.0 * t);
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
        col *= 0.460 + 0.22 * diffuse;
        col += 1.050 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        float lip = smoothstep(0.872, 0.897, radius);
        float fire = ridge(cos(17.0 * hit.y + 4.0 * t));
        col += pigment(0.46) * (0.63 + 1.88 * 0.16 + 2.25 * fire) * lip * (0.29 + rim);
        col += pigment(0.425) * (1.0 - contact) * (0.35 + 2.17 * fire);
        // A second membrane glows through the chromed skin.
        vec3 bent = refract(ray, n, 0.695);
        vec3 inner = pos + bent * (0.074 + 0.115 * (1.0 - rim));
        vec3 filament = 19.0 * inner + vec3(3.0 * t, -2.0 * t, t);
        float grain = dot(sin(filament), cos(filament.zxy));
        float mesh = bell(grain / (0.093 + 26.0 * pixel));
        float scaleLight = 0.21 + 0.79 * ridge(cos(8.4 * hit.y - 4.0 * t));
        col += pigment(-0.12) * mesh * (0.39 + 2.5 * scaleLight) * (1.0 - lip);
        col += vec3(0.78 * mesh * scaleLight * line);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.63 + 0.36 * lip;
        col += pigment(0.026) * (1.08 * shaft + 0.31 * shoal) * (rim + mesh);
        col = mix(haze, col * 0.72, coverage);
    }


    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 nearWindow = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2(windowUV.x / 1.38, windowUV.y), 3.15 + 0.33 * sin(3.0 * t + 0.7), 2.9) * vec2(1.38, 1.0); }
    vec2 farWindow = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2(windowUV.x / 1.38, windowUV.y), 3.15 + 0.33 * sin(3.0 * t + 0.7), 4.35) * vec2(1.38, 1.0); }
    vec2 flowUV = nearWindow + vec2(0.23 * sin(t - 1.71 * nearWindow.y), 0.19 + 0.07 * cos(2.0 * t));
    float motes = 0.46 + 0.64 * 0.16 + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2(0.0, 0.26), -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
