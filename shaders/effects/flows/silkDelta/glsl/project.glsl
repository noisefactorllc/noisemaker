#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D velocityTex;
uniform sampler2D pressureTex;
out vec4 fragColor;

vec4 renderAt(vec2 coord) {
    ivec2 p = ivec2(coord);
    ivec2 hi = textureSize(pressureTex, 0) - ivec2(1);
    float here = texelFetch(pressureTex, p, 0).x;
    float right = texelFetch(pressureTex, min(p + ivec2(1, 0), hi), 0).x;
    float above = texelFetch(pressureTex, min(p + ivec2(0, 1), hi), 0).x;
    vec2 v = texelFetch(velocityTex, p, 0).xy - vec2(right - here, above - here);
    return vec4(v, here, 1.0);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
