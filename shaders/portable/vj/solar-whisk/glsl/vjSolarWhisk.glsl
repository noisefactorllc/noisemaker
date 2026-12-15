#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float bass;
uniform float mid;
uniform float treble;
uniform float hue;
uniform float glow;
uniform float backdrop;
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

vec3 pathPoint(float a, float t) {
    float h = 7.0 * a + t;
    vec2 arms = rot(vec2((0.682 + 0.146 * bass) * cos(h), 0.258), a + mid);
    vec3 q = vec3(arms, 0.464 * sin(h));
    q = vec3(q.x, rot(q.yz, 0.572 + 0.414 * sin(t)));
    float perspective = 3.3 / (3.3 - q.z);
    return vec3(q.xy * perspective, q.z);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    float sun = length(p);
    col = pigment(0.048) * 0.8 * bell(6.0 * sun) + vec3(1.82 * bell(14.0 * sun));
    col += enamel(sun - 0.146, 0.022, 0.024, t + 7.0 * p.x);

    // Resolve the projected tube once per pixel. Depth breaks ties at crossings.
    float aura = 0.0;
    float nearest = 1000.0;
    float radial = 10.0;
    float span = 1.0;
    float z = 0.0;
    float flow = 0.0;
    vec2 local = vec2(0.0);
    vec3 prev = pathPoint(0.0, t);
    for (int i = 1; i <= 103; i++) {
        float u = float(i) / 103.0;
        vec3 next = pathPoint(TAU * u, t);
        vec2 axis = next.xy - prev.xy;
        // Skip spans outside the support of the widest halo.
        vec2 gapToBox = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
        if (max(gapToBox.x, gapToBox.y) < 0.313) {
            float along = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
            vec3 samplePos = mix(prev, next, along);
            vec2 offset = p - samplePos.xy;
            float d = length(offset);
            float f = (float(i - 1) + along) / 103.0;
            float width = (0.028 + 0.015 * bass) * (1.0 + 0.29 * samplePos.z);
            float gap = d - width;
            float falloff = 1.0 / (1.0 + 75.0 * dot(offset, offset));
            aura += max(0.0, falloff * falloff - 0.0144) * length(axis);
            float score = gap - (0.013 + 0.056 * (1.0 - smoothstep(-0.014, 0.0, gap))) * samplePos.z;
            if (score < nearest) {
                nearest = score;
                radial = d / width;
                span = width;
                z = samplePos.z;
                flow = f;
                local = offset / width;
            }
        }
        prev = next;
    }
    float pixel = 2.0 / (resolution.y * zoom);
    float aa = max(0.018, 0.68 * pixel / span);
    float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
    float front = sqrt(max(0.0, 1.0 - radial * radial));
    float key = max(0.0, 0.74 * front + dot(local, vec2(-0.41, 0.53)));
    float specular = ridge(min(1.0, key));
    float pulseLight = ridge(cos(TAU * flow * 7.0 - 2.0 * t));
    float tint = 0.064 * sin(TAU * flow) + 0.051 * z;
    float weight = 0.19 + 0.92 * smoothstep(-0.69, 0.4, z);
    vec3 tube = pigment(tint) * (0.51 + 0.77 * front + 1.32 * specular);
    tube += pigment(tint + 0.177) * (0.54 + 1.41 * treble) * pulseLight;
    tube += vec3(0.91 * specular + 0.54 * pulseLight * front);
    col = mix(col, weight * tube, cover);
    col += weight * pigment(tint + 0.066) * (0.32 + 0.54 * glow) * bell((radial - 1.0) / max(aa, 0.13));
    // A continuous halo follows arc length across strand boundaries.
    col += pigment(0.13 + 0.081 * sin(t + 3.0 * p.x)) * (0.21 + 1.24 * glow) * aura;
    col += pigment(tint) * (0.24 + 0.41 * glow) * (0.21 + pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha);
}
