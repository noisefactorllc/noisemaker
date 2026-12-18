#version 300 es
precision highp float;

uniform float particleDepth;
precision highp sampler2D;
precision highp int;

uniform sampler2D xyzTex;
const int viewMode = VIEW_MODE;
uniform vec3 rotation;      // radians (the host converts the parameter's degrees), about the content's centre, X then Y then Z
uniform vec3 translation;   // world units
uniform mat4 viewMatrix;    // the program camera's view
out vec4 fragColor;

// Rotate about X, then Y, then Z (R = Rz * Ry * Rx), angles in radians.
vec3 rotateXYZ(vec3 p, vec3 a) {
    p = vec3(p.x, p.y * cos(a.x) - p.z * sin(a.x), p.y * sin(a.x) + p.z * cos(a.x));
    p = vec3(p.x * cos(a.y) + p.z * sin(a.y), p.y, -p.x * sin(a.y) + p.z * cos(a.y));
    return vec3(p.x * cos(a.z) - p.y * sin(a.z), p.x * sin(a.z) + p.y * cos(a.z), p.z);
}

void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    ivec2 dims = textureSize(xyzTex, 0);
    vec4 pos = texelFetch(xyzTex, coord, 0);
    vec3 p = pos.xyz;
    if (particleDepth > 0.0) {
        p = (p - vec3(0.5, 0.5, 0.0)) * 80.0;
    } else if (viewMode == 1 && abs(p.z) < 1.0 && p.x >= 0.0 && p.x <= 1.0 && p.y >= 0.0 && p.y <= 1.0) {
        p.xy -= 0.5;
        p.z = 0.0;
    }
    // The deposit's own transform: content to world, then into the view.
    vec3 world = rotateXYZ(p / 40.0, rotation) + translation;
    // The camera looks down its view -Z, so ascending view z gives
    // back-to-front draw order. Original slot breaks ties and retains
    // per-particle identity.
    float depth = (viewMatrix * vec4(world, 1.0)).z;
    // A non-finite key breaks the merge ordering and can duplicate valid IDs.
    float key = pos.w >= 0.5 && abs(depth) <= 3.402823466e38 ? depth : 3.402823466e38;
    fragColor = vec4(key, float(coord.y * dims.x + coord.x), 0.0, 1.0);
}
