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
vec3 nebula(vec2 uv, float t, float tint) {
    vec2 lane = rot(uv, 0.33 + 0.19 * cos(t)) + vec2(0.13 * sin(t), 0.06 * cos(t));
    float folds = vaporAt(lane * vec2(1.6, 2.7) + vec2(cos(t), sin(t)) * 0.47);
    float strand = lane.y + 1.31 * (folds - 0.48) - 0.21 * sin(2.5 * lane.x + t);
    float gas = vaporAt(lane * vec2(4.7, 8.1) + vec2(3.0 * folds, strand));
    float rim = bell(8.1 * strand) * smoothstep(0.27, 0.83, gas);
    vec3 light = pigment(tint + 0.27 * folds) * (0.093 + 1.38 * rim) * gas;
    light += pigment(tint - 0.28) * bell(14.0 * (strand + 0.12)) * (0.18 + gas * gas);
    light += pinlights(lane, 27.0, t, tint, 0.0) * (0.81 - 0.6 * gas);
    light *= 0.16 + 0.84 * smoothstep(0.18, 0.55, gas);
    light += pinlights(uv + vec2(0.34 * cos(t), 0.12 * sin(t)), 8.0, t, tint + 0.31, 0.007);
    return light;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 windowUV = p;

    // Turbulent flame tongues and diffraction on the moving corona.
    vec2 drift = vec2(0.42 * cos(2.0 * t), 0.058 * sin(3.0 * t));
    p -= drift;
    float sun = length(p);
    float wind = atan(p.y, p.x + 0.000001);
    float flare = ridge(cos(4.0 * t));
    float fire = 0.125 * sin(7.0 * wind + 3.4 * sun - 4.0 * t) + 0.061 * sin(11.0 * wind - 7.0 * sun + 3.0 * t);
    float corona = sun - 0.78 - fire - 0.116 * sin(4.0 * t);
    float rays = ridge(cos(19.0 * wind + 6.0 * fire + 3.0 * t));
    float limb = 0.158 + 0.055 * flare + 0.017 * sin(7.0 * wind + 4.0 * t);
    float solar = 1.0 - smoothstep(limb - 0.021, limb + 0.018, sun);
    col = pigment(-0.27) * (0.093 + 0.21 * bell(3.0 * corona));
    col += pigment(-0.038) * (0.19 + 0.66 * rays) * bell(2.4 * corona);
    col += pigment(0.069) * (1.21 + 0.72 * glow) * bell(5.0 * sun) + vec3(1.91 * solar);
    col += enamel(sun - limb, 0.019, 0.049, 4.0 * t + 7.0 * p.x);
    col += pigment(0.106) * (0.084 + 0.87 * flare) * bell(28.0 * (p.y + 0.08 * p.x));
    col = 0.79 * col + 1.04 * nebula(rot(windowUV, 1.88), t, -0.12);

    if (length(p) < 1.39) {
        // Resolve the projected tube once per pixel. Depth breaks ties at crossings.
        float aura = 0.0;
        float nearest = 1000.0;
        float radial = 10.0;
        float span = 1.0;
        float z = 0.0;
        float flow = 0.0;
        vec2 local = vec2(0.0);
        vec2 tangent = vec2(1.0, 0.0);
        vec3 prev = texelFetch(pathTex, ivec2(0, 0), 0).xyz;
        for (int i = 1; i <= 103; i++) {
            float u = float(i) / 103.0;
            vec3 next = texelFetch(pathTex, ivec2(i, 0), 0).xyz;
            vec2 axis = next.xy - prev.xy;
            // Skip spans outside the support of the widest halo.
            vec2 gapToBox = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
            if (max(gapToBox.x, gapToBox.y) < 0.313) {
                float along = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                vec3 samplePos = mix(prev, next, along);
                vec2 offset = p - samplePos.xy;
                float d = length(offset);
                float f = (float(i - 1) + along) / 103.0;
                float width = (0.032 + 0.018 * bass) * (1.0 + 0.49 * samplePos.z);
                float gap = d - width;
                float falloff = 1.0 / (1.0 + 75.0 * dot(offset, offset));
                aura += max(0.0, falloff * falloff - 0.0144) * length(axis);
                float score = gap - (0.013 + 0.056 * (1.0 - smoothstep(-0.014, 0.0, gap))) * samplePos.z;
                // Make a shared endpoint choose the same tangent on both backends.
                if (score + 0.000001 < nearest) {
                    nearest = score;
                    radial = d / width;
                    span = width;
                    z = samplePos.z;
                    flow = f;
                    local = offset / width;
                    tangent = axis;
                }
            }
            prev = next;
        }
        float pixel = 2.0 / (resolution.y * zoom);
        float aa = max(0.018, 0.68 * pixel / span);
        float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
        float front = sqrt(max(0.0, 1.0 - radial * radial));
        float key = max(0.0, 0.76 * front + dot(local, vec2(-0.35 + 0.146 * sin(3.0 * t), 0.51)));
        float specular = ridge(min(1.0, key));
        float pulseLight = ridge(cos(TAU * flow * 7.0 + 4.0 * t));
        float tint = 0.039 * sin(TAU * flow + 2.0 * t) + 0.064 * z;
        float weight = 0.16 + 1.03 * smoothstep(-0.62, 0.46, z);
        float grain = ridge(cos(TAU * flow * 14.0 + 8.0 * t + front));
        float edge = bell((radial - 0.9) / max(aa, 0.086));
        vec3 tube = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
        tube += pigment(tint + 0.083) * (0.47 + 1.4 * treble) * pulseLight;
        tube += vec3(1.38 * specular * specular + 0.74 * pulseLight * front);
        tube += pigment(-0.089) * (0.62 + 1.66 * grain) * (0.35 + flare);
        tube += vec3(0.94 * grain * front + 0.43 * pulseLight);
        float bank = dot(local, vec2(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
        float polish = max(0.058, 0.74 * pixel / span);
        float ribbon = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
        float lip = bell((bank - 0.71) / (0.67 * polish));
        tube *= 0.33 + 0.36 * front + 0.16 * specular;
        tube += vec3(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
        tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
        float sparks = ridge(cos(TAU * flow * 28.0 + 2.4 * bank + 5.0 * t));
        tube += pigment(0.028) * (0.35 + 1.85 * flare) * sparks;
        tube += vec3(0.83 * sparks * front);
        col = mix(col, weight * tube, cover);
        col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
        // The halo integrates over arc length, so it remains continuous across joints.
        col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.21 + 1.17 * glow) * aura;
        col += pigment(tint) * (0.22 + 0.42 * glow) * (0.17 + 1.12 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));
    }

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 flowUV = windowUV + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
