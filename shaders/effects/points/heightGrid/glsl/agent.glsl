#version 300 es
precision highp float;
precision highp sampler2D;
precision highp int;

uniform float particleDepth;

uniform sampler2D xyzTex;
uniform sampler2D velTex;
uniform sampler2D heightTex;
uniform sampler2D diffuseTex;
uniform float gridScale;
uniform float heightScale;
uniform float heightOffset;
uniform float aspectInv;

layout(location = 0) out vec4 outXYZ;
layout(location = 1) out vec4 outVel;
layout(location = 2) out vec4 outRGBA;

void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    ivec2 stateSize = textureSize(xyzTex, 0);
    // pointsEmit allocates a square state texture: one grid vertex per slot.
    vec2 uv = (vec2(coord) + 0.5) / vec2(stateSize);
    vec3 heightColor = texture(heightTex, uv).rgb;
    float elevation = dot(heightColor, vec3(0.2126, 0.7152, 0.0722));
    // The grid is gridScale wide, and as deep as the frame's shape makes it.
    // Every surface has the frame's shape, so what is drawn on the grid keeps
    // its proportions. aspectInv is the frame's height over its width. It is
    // computed outside the shader, so both backends multiply by one value,
    // and on a square frame it is exactly 1.
    float gridDepth = gridScale * aspectInv;
    // The image's top row lies at -Z, so a view from above along -Y with
    // screen right on +X shows the image as authored, not mirrored.
    vec3 point = vec3((uv.x - 0.5) * gridScale, elevation * heightScale + heightOffset, (0.5 - uv.y) * gridDepth);
    vec3 frame = particleDepth > 0.0 ? point * vec3(1.0, 1.0, particleDepth) / 80.0 + vec3(0.5, 0.5, 0.0) : point;
    outXYZ = vec4(frame, 1.0);
    outVel = vec4(0.0, 0.0, 0.0, texelFetch(velTex, coord, 0).w);
    // The state texture is rgba8, and a render target's float-to-unorm8
    // rounding of the 127.5 halfway value differs per driver (measured 128 on
    // SwiftShader, 127 on ANGLE D3D11). Quantize to the state grid here with
    // the deterministic round-half-up idiom, so every driver stores the same
    // byte and the sampled 8-bit value round-trips exactly.
    outRGBA = floor(texture(diffuseTex, uv) * 255.0 + 0.5) / 255.0;
}
