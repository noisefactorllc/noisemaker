#version 300 es
precision highp float;
const bool nmExtendedColor = false;

// Diffuse Pass - Decay existing trail (matches flow)

uniform sampler2D trailTex;
uniform vec2 resolution;
uniform float intensity;

out vec4 fragColor;

void main() {
    vec2 uv = gl_FragCoord.xy / resolution;
    
    // Sample the trail texture directly (no blur)
    vec4 trailColor = texture(trailTex, uv);
    
    // Apply intensity decay (persistence) - faithfully matches flow implementation
    // intensity=100 means no decay, intensity=0 means instant fade
    float decay = clamp(intensity / 100.0, 0.0, 1.0);
    fragColor = clamp(trailColor * decay, 0.0, 1.0);
    if (nmExtendedColor) fragColor.rgb = trailColor.rgb * decay;
}
