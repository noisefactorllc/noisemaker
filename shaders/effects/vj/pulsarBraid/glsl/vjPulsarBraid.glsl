#version 300 es
precision highp float;
precision highp sampler2D;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float bass;
uniform float mid;
uniform float treble;
uniform float hue;
uniform float glow;
uniform sampler2D pathTex;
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
    vec2 lane = rot(uv, 0.33 + 0.19 * cos(t)) + vec2(0.13 * sin(t), 0.06 * cos(t));
    float folds = vaporAt(lane * vec2(1.6, 2.7) + vec2(cos(t), sin(t)) * 0.47);
    float strand = lane.y + 1.31 * (folds - 0.48) - 0.21 * sin(2.5 * lane.x + t);
    float gas = vaporAt(lane * vec2(4.7, 8.1) + vec2(3.0 * folds, strand));
    float rim = bell(8.1 * strand) * smoothstep(0.27, 0.83, gas);
    vec3 light = pigment(tint + 0.27 * folds) * (0.093 + 1.38 * rim) * gas;
    light += pigment(tint - 0.28) * bell(14.0 * (strand + 0.12)) * (0.18 + gas * gas);
    light += pinlights(lane, 27.0, t, tint, 0.0) * (0.81 - 0.6 * gas);
    light *= 0.16 + 0.84 * smoothstep(0.18, 0.55, gas);
    light += pinlights(starUV + vec2(0.34 * cos(t), 0.12 * sin(t)), 8.0, t, tint + 0.31, 0.007);
    return light;
}

// Oblique light exposes only a sliver of the marbled satellite.
vec3 satellite(vec3 sky, vec2 uv, float t, float tint) {
    float r = length(uv);
    float z = sqrt(max(0.0, 1.0 - r * r));
    vec3 n = vec3(uv, z);
    float sun = dot(n, vec3(-0.77, 0.53, -0.27));
    float light = smoothstep(-0.11, 0.74, sun);
    float lat = uv.y + 0.28 * uv.x + 0.059 * cos(4.75 * uv.x + 6.28 * z + t);
    float grain = 0.5 + 0.5 * cos(24.0 * lat + 2.5 * sin(11.0 * lat + sin(1.7 * uv.x + t)));
    vec3 rock = pigment(tint - 0.11 + 0.18 * grain) * (0.021 + light * (0.37 + 0.64 * grain));
    float air = bell(18.0 * (r - 1.0)) + 0.37 * bell(5.1 * (r - 1.0));
    float glare = 0.14 + 1.82 * smoothstep(-0.6, 1.0, sun);
    return mix(sky, rock, 1.0 - smoothstep(0.984, 1.006, r)) + pigment(tint + 0.086) * air * glare;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;

    vec2 drift = vec2(0.267 * sin(2.0 * t), 0.05 * cos(3.0 * t));
    p = rot(p - drift, 0.37 * sin(2.0 * t));
    vec2 sky = p + 0.81 * drift;
    float beat = ridge(cos(5.0 * t));
    float r = length(p);
    float ring = r - 0.211 - 0.064 * beat;
    float eclipse = smoothstep(-0.008, 0.016, ring);
    float wave = ridge(cos(19.0 * length(sky) - 7.0 * t));
    float beam = bell(12.0 * (p.y + 0.21 * p.x));
    col = pigment(0.81) * (0.085 + 0.23 * wave + 0.47 * beam) * eclipse;
    col += pigment(0.65) * (0.29 + beat + glow) * bell(9.0 * ring) * eclipse;
    col += vec3(1.14 * bell(47.0 * ring));
    col += pigment(0.57) * (0.18 + 2.49 * beat) * bell(8.0 * (r - 0.28)) * beam;
    // A plasma eclipse seen across a binary star system.
    vec2 binary = rot(vista, -0.34);
    vec2 cloudWindow = windowUV;
    if (rigChanged()) { cloudWindow = rigLayerUV(windowUV, 3.3, 54.0); }
    vec2 starWindow = windowUV;
    if (rigChanged()) { starWindow = rigLayerUV(windowUV, 3.3, 11.0); }
    vec3 orbitSky = nebula(rot(cloudWindow, 0.94), t, 0.02, rot(starWindow, 0.94));
    orbitSky = satellite(orbitSky, (binary - vec2(1.47 + 0.13 * cos(t), -0.33)) / 0.79, t, -0.079);
    orbitSky = satellite(orbitSky, (binary + vec2(1.18, -0.01 + 0.22 * sin(t))) / 0.31, t, -0.38);
    float wake = length(vec2(binary.x - 1.43, (binary.y + 0.33) * 4.21));
    float grit = densityAt(57.0 * binary + vec2(3.0 * sin(t), 0.0));
    float belt = bell(9.0 * (wake - 1.02)) * (0.47 + 0.54 * cos(wake * 61.0));
    orbitSky += pigment(-0.19) * 2.31 * grit * belt * smoothstep(-0.44, -0.61 + 0.45, -binary.y);
    col = 0.88 * col + orbitSky * smoothstep(0.21, 0.39, r);

    if (rigChanged() || length(p) < 1.45) {
        // Resolve the projected tube once per pixel. Depth breaks ties at crossings.
        float aura = 0.0;
        float nearest = 1000.0;
        float radial = 10.0;
        float span = 1.0;
        float z = 0.0;
        float flow = 0.0;
        vec2 local = vec2(0.0);
        vec2 tangent = vec2(1.0, 0.0);
        float strand = 0.0;
        for (int j = 0; j < 2; j++) {
            float side = float(j);
            vec3 prev = texelFetch(pathTex, ivec2(0, j), 0).xyz;
            for (int i = 1; i <= 67; i++) {
                float u = float(i) / 67.0;
                vec3 next = texelFetch(pathTex, ivec2(i, j), 0).xyz;
                vec2 axis = next.xy - prev.xy;
                // Skip spans outside the support of the widest halo.
                vec2 gapToBox = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
                if (max(gapToBox.x, gapToBox.y) < 0.313) {
                    float along = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                    vec3 samplePos = mix(prev, next, along);
                    vec2 offset = p - samplePos.xy;
                    float d = length(offset);
                    float f = (float(i - 1) + along) / 67.0;
                    float width = 1.27 * (0.043 + 0.013 * bass) * (1.0 + 0.4 * samplePos.z);
                    if (rigChanged()) { width = max(0.0001, width / rigFov()); }
                    float gap = d - width;
                    float falloff = 1.0 / (1.0 + 75.0 * dot(offset, offset));
                    aura += max(0.0, falloff * falloff - 0.0144) * length(axis);
                    float score = gap - 0.071 * (1.0 - smoothstep(-0.014, 0.0, gap)) * max(0.0, 1.11 + samplePos.z);
                    // Make a shared endpoint choose the same tangent on both backends.
                    if (score + 0.000001 < nearest) {
                        nearest = score;
                        radial = d / width;
                        span = width;
                        z = samplePos.z;
                        flow = f;
                        local = offset / width;
                        tangent = axis;
                        strand = side;
                    }
                }
                prev = next;
            }
        }
        float pixel = 2.0 / (resolution.y * zoom);
        float aa = max(0.018, 0.68 * pixel / span);
        float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
        float front = sqrt(max(0.0, 1.0 - radial * radial));
        float key = max(0.0, 0.76 * front + dot(local, vec2(-0.35 + 0.146 * sin(3.0 * t), 0.51)));
        float specular = ridge(min(1.0, key));
        float pulseLight = ridge(cos(TAU * flow * 7.0 + 0.5 * TAU * strand - 9.0 * t));
        float tint = strand * 0.61 + 0.074 * sin(TAU * flow + 3.0 * t) + 0.056 * z;
        float weight = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
        float grain = ridge(cos(TAU * flow * 14.0 + 4.0 * t + 2.0 * local.y));
        float edge = bell((radial - 0.9) / max(aa, 0.086));
        vec3 tube = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
        tube += pigment(tint + 0.179) * (0.47 + 1.4 * treble) * pulseLight;
        tube += vec3(1.38 * specular * specular + 0.74 * pulseLight * front);
        tube += pigment(tint + 0.079) * grain * (0.54 + beat);
        tube += vec3(0.46 * grain * front + 0.89 * beat * pulseLight);
        float bank = dot(local, vec2(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
        float polish = max(0.058, 0.74 * pixel / span);
        float ribbon = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
        float lip = bell((bank - 0.71) / (0.67 * polish));
        tube *= 0.33 + 0.36 * front + 0.16 * specular;
        tube += vec3(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
        tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
        float spin = sin(TAU * flow * 21.0 + 6.0 * t + 2.1 * bank);
        float coils = bell(spin / (0.14 + polish));
        tube += pigment(tint + 0.33) * (0.37 + 1.49 * beat) * coils;
        tube += vec3(0.81 * pulseLight * coils);
        tube *= 0.15 + 0.46 * coils + 0.27 * grain;
        tube += pigment(tint + 0.051) * 1.29 * lip * pulseLight;
        col = mix(col, weight * tube, cover);
        col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
        // The halo integrates over arc length, so it remains continuous across joints.
        col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;
        col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));
    }

    // Scatter a second, inclined belt in front of and behind the braid.
    vec3 sight = normalize(vec3(vista, 1.67));
    vec3 skyEye = vec3(0.0);
    if (rigChanged()) {
        skyEye = rigOrigin(skyEye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.0);
        sight = rigDirection(normalize(vec3(sight.xy * rigFov(), sight.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    float nearZ = 20.0;
    for (int i = 0; i < 17; i++) {
        float k = float(i);
        float angle = t + k * 2.4;
        vec3 centre = vec3(2.087 * sin(angle), 1.413 * cos(angle), 2.31 + sin(angle + k));
        if (rigChanged()) { centre -= skyEye; }
        float z = dot(sight, centre);
        if (rigChanged() && z <= 0.0) { continue; }
        float r = 0.041 + 0.028 * sin(31.29 * k);
        vec3 gap = sight * z - centre;
        float disc = r * r - dot(gap, gap);
        if (disc <= 0.0 || z >= nearZ) { continue; }
        nearZ = z;
        vec3 n = (gap - sight * sqrt(disc)) / r;
        float iridescence = ridge(abs(dot(n, sight)));
        float hueShift = 0.11 * sin(6.0 * n.x + t);
        col = pigment(0.253 + hueShift) * (0.71 + 0.46 * n.y) + vec3(0.81 * iridescence);
    }

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 nearWindow = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(windowUV, 3.3, 2.9); }
    vec2 farWindow = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(windowUV, 3.3, 4.35); }
    vec2 flowUV = nearWindow + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2(0.57 * sin(t), 0.26 * cos(t)), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
