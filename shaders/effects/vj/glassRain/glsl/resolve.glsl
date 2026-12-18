#version 300 es
precision highp float;
precision highp sampler2D;
const bool nmExtendedColor = false;

// Extend the highlight shoulder smoothly above diffuse white.
vec3 nmHighlight(vec3 light) {
    vec3 excess = max(light - vec3(1.0), vec3(0.0));
    return sqrt(vec3(1.0) + excess * (excess / (vec3(1.0) + excess))) - vec3(1.0);
}

uniform float glow;
uniform float backdrop;
uniform sampler2D sceneTex;
uniform sampler2D veilTex;
out vec4 fragColor;

vec4 fetchPixel(highp sampler2D tex, vec2 p, vec2 dims) {
    return texelFetch(tex, ivec2(clamp(p, vec2(0.0), dims - vec2(1.0))), 0);
}

void main() {
    vec2 screen = vec2(textureSize(sceneTex, 0));
    vec2 uv = gl_FragCoord.xy / screen;
    vec4 surface = fetchPixel(sceneTex, floor(gl_FragCoord.xy), screen);
    // Reconstruct the scattered light continuously across the reduced buffer.
    vec2 dims = vec2(textureSize(veilTex, 0));
    vec2 coords = uv * dims - vec2(0.5);
    vec2 base = floor(coords);
    vec2 weight = fract(coords);
    vec4 a = mix(fetchPixel(veilTex, base, dims), fetchPixel(veilTex, base + vec2(1.0, 0.0), dims), weight.x);
    vec4 b = mix(fetchPixel(veilTex, base + vec2(0.0, 1.0), dims), fetchPixel(veilTex, base + vec2(1.0), dims), weight.x);
    vec4 veil = mix(a, b, weight.y);
    // Divide after spreading both light and coverage. A sparse, faint source
    // cannot illuminate a solid neighbor as strongly as an opaque emitter.
    vec3 haze = veil.rgb / max(0.000001, max(veil.a, surface.a));
    vec3 source = surface.rgb;
    vec2 fieldUV = uv * 2.0 - vec2(1.0);
    float vignette = 1.0 - 0.22 * smoothstep(0.41, 1.91, dot(fieldUV, fieldUV));
    // An isolated specular glint carries farther than an evenly lit panel.
    float head = max(source.r, max(source.g, source.b));
    float ambient = max(haze.r, max(haze.g, haze.b));
    if (nmExtendedColor) { head = max(0.0, head); ambient = max(0.0, ambient); }
    float glint = head / (0.35 + head + 5.0 * ambient);
    vec3 col = vignette * (source * (0.9 + 0.69 * glint) + glow * haze * (0.93 + 0.58 * glint));
    if (nmExtendedColor) {
        vec3 energy = abs(col);
        float peak = max(energy.r, max(energy.g, energy.b));
        float white = 1.0 - exp(-0.82 * peak);
        float roll = 0.29 * smoothstep(1.3, 6.2, peak);
        float alpha = mix(mix(1.0 - exp(-1.12 * peak), white, roll), 1.0, backdrop);
        vec3 mapped = sign(col) * (vec3(1.0) - exp(-1.12 * energy));
        vec3 rgb = mix(mapped, vec3(white), roll) + sign(col) * nmHighlight(1.12 * energy);
        fragColor = vec4(rgb, alpha) * surface.a;
        return;
    }
    // Keep shadow separation and reserve the white shoulder for the brightest emitters.
    float level = max(col.r, max(col.g, col.b));
    vec3 rgb = vec3(1.0) - exp(-1.12 * col);
    rgb = mix(rgb, vec3(1.0 - exp(-0.82 * level)), 0.29 * smoothstep(1.3, 6.2, level));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha) * surface.a;
}
