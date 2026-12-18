/*
 * Derivative-based edge detection
 * Computes image derivatives to highlight edges
 */

#ifdef GL_ES
precision highp float;
#endif

const bool nmExtendedColor = false;

uniform vec2 tileOffset;
uniform vec2 fullResolution;
uniform sampler2D inputTex;
uniform float amount;
uniform float renderScale;

out vec4 fragColor;

vec3 desaturate(vec3 color) {
    float avg = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
    return vec3(avg);
}

void main() {
    ivec2 texSize = textureSize(inputTex, 0);
    vec2 texelSize = 1.0 / vec2(texSize);
    vec2 localUV = gl_FragCoord.xy * texelSize;
    
    float radiusPixels = amount * renderScale;
    radiusPixels = min(radiusPixels, 256.0);
    
    vec4 color = texture(inputTex, localUV);
    vec3 center = desaturate(color.rgb);
    vec3 right = desaturate(texture(inputTex, localUV + vec2(radiusPixels, 0.0) * texelSize).rgb);
    vec3 bottom = desaturate(texture(inputTex, localUV + vec2(0.0, radiusPixels) * texelSize).rgb);
    
    vec3 dx = center - right;
    vec3 dy = center - bottom;
    
    vec3 dist = sqrt(dx * dx + dy * dy) * 2.5;
    
    fragColor = vec4((nmExtendedColor ? color.rgb * dist : clamp(color.rgb * dist, 0.0, 1.0)), color.a);
}