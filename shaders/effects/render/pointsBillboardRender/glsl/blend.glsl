#version 300 es
precision highp float;
const bool nmExtendedColor = false;

uniform sampler2D inputTex;
uniform sampler2D trailTex;
uniform vec2 resolution;
uniform float inputIntensity;
uniform int blendMode;

out vec4 fragColor;

void main() {
    vec2 uv = gl_FragCoord.xy / resolution;

    vec4 inputColor = texture(inputTex, uv);
    vec4 trailColor = texture(trailTex, uv);

    float t = inputIntensity / 100.0;
    vec4 scaledInput = inputColor * t;

    vec3 outRGB;
    float outAlpha;

    if (blendMode == 1) {
        // Both inputs and the canvas are premultiplied. Dividing by
        // coverage here turns a faint defocus tail into an opaque rim.
        outAlpha = trailColor.a + scaledInput.a * (1.0 - trailColor.a);
        outRGB = trailColor.rgb + scaledInput.rgb * (1.0 - trailColor.a);
    } else {
        // Additive mode: clamp trail to [0,1] then screen-blend with input (avoids overflow).
        vec3 trail = clamp(trailColor.rgb, 0.0, 1.0);
        float trailPresence = max(max(trail.r, trail.g), trail.b);
        outRGB = trail + scaledInput.rgb * (1.0 - trail);
        if (nmExtendedColor) { outRGB = trailColor.rgb + scaledInput.rgb * (1.0 - trail); }
        outAlpha = trailPresence + scaledInput.a * (1.0 - trailPresence);
    }

    if (nmExtendedColor) { fragColor = vec4(outRGB, clamp(outAlpha, 0.0, 1.0)); return; }
    fragColor = clamp(vec4(outRGB, outAlpha), 0.0, 1.0);
}
