/*
 * Zoom/radial blur effect
 * Creates a radial blur emanating from the center
 */

#ifdef GL_ES
precision highp float;
#endif

#include "shared/hash.glsl"

uniform sampler2D inputTex;
uniform vec2 tileOffset;
uniform vec2 fullResolution;
uniform float strength;

out vec4 fragColor;

// Sample-offset hash: PCG3D over the fixed integer seed triple, so WebGL2
// and WebGPU agree bit-for-bit.
float sample_offset() {
    uvec3 r = nm_pcg3d(uvec3(12u, 78u, 151u));
    return float(r.x) / float(0xffffffffu);
}

void main() {
    vec2 globalCoord = gl_FragCoord.xy + tileOffset;
    ivec2 texSize = textureSize(inputTex, 0);
    vec2 tileDims = vec2(texSize);
    vec2 fullRes = fullResolution.x > 0.0 ? fullResolution : tileDims;
    vec2 uv = gl_FragCoord.xy / tileDims;
    vec2 globalUV = (gl_FragCoord.xy + tileOffset) / fullRes;

    vec3 color = vec3(0.0);
    float total = 0.0;
    vec2 toCenter = globalUV - 0.5;
    
    // Randomize the lookup values to hide the fixed number of samples
    float offset = sample_offset();
    
    for (float t = 0.0; t <= 40.0; t++) {
        float percent = (t + offset) / 40.0;
        float weight = 4.0 * (percent - percent * percent);
        vec4 tex = texture(inputTex, uv + toCenter * percent * strength);
        color += tex.rgb * weight;
        total += weight;
    }
    
    color /= total;
    
    fragColor = vec4(color, 1.0);
}
