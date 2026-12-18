#version 300 es
precision highp float;
const bool nmExtendedColor = false;

uniform sampler2D inputTex;
uniform sampler2D trailTex;
uniform vec2 resolution;
uniform float inputIntensity;
uniform float matteOpacity;

out vec4 fragColor;

void main() {
    vec2 uv = gl_FragCoord.xy / resolution;
    
    vec4 inputColor = texture(inputTex, uv);
    vec4 trailColor = texture(trailTex, uv);
    
    // Additive blend: trail + scaled input
    // inputIntensity 0 = black, 100 = trail + full input
    float t = inputIntensity / 100.0;
    float matteAlpha = matteOpacity;
    
    // Background contribution is scaled by matte opacity (premultiplied)
    // Trail contribution is NOT affected by matte opacity
    vec3 rgb = trailColor.rgb + inputColor.rgb * t * matteAlpha;
    
    // Cover the summed light even on a partially transparent matte.
    float alpha = max(max(rgb.r, max(rgb.g, rgb.b)), matteAlpha);
    
    if (nmExtendedColor) { fragColor = vec4(rgb, clamp(alpha, 0.0, 1.0)); return; }
    fragColor = clamp(vec4(rgb, alpha), 0.0, 1.0);
}
