#version 300 es
precision highp float;

uniform float particleDepth;
precision highp sampler2D;

// Billboard Deposit Vertex Shader - Scatter agents as billboard quads

uniform sampler2D xyzTex;
uniform sampler2D rgbaTex;
uniform sampler2D orderTex;
uniform vec2 fullResolution;
uniform vec2 resolution;
uniform vec2 tileOffset;
uniform float density;
uniform float pointSize;
uniform float sizeVariation;
uniform float rotationVar;
uniform float seed;
uniform int shapeMode;
const int blendMode = BLEND_MODE;
const int blurLayer = BLUR_LAYER;

// 3D view: the content's own transform, read through the program camera
const int viewMode = VIEW_MODE;
uniform vec3 rotation;              // radians (the host converts the parameter's degrees), about the content's centre, X then Y then Z
uniform vec3 translation;           // world units
uniform float zoom;                 // image scale about its centre
// Distances, in world units
uniform float sizeDistance;
uniform float brightnessDistance;
uniform float aperture;
uniform float focalDistance;

// The program camera's view globals
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform float viewTanHalfFov;
uniform float viewOrthoHeight;
uniform float aspect;

out vec4 vColor;
out vec2 vSpriteUV;
// Projected diameter in pixels, kernel expansion, defocus mix and iris mix.
flat out vec4 vOptics;

// Rotate about X, then Y, then Z (R = Rz * Ry * Rx), angles in radians.
vec3 rotateXYZ(vec3 p, vec3 a) {
    p = vec3(p.x, p.y * cos(a.x) - p.z * sin(a.x), p.y * sin(a.x) + p.z * cos(a.x));
    p = vec3(p.x * cos(a.y) + p.z * sin(a.y), p.y, -p.x * sin(a.y) + p.z * cos(a.y));
    return vec3(p.x * cos(a.z) - p.y * sin(a.z), p.x * sin(a.z) + p.y * cos(a.z), p.z);
}

// A point of the full image, in normalized device coordinates, as this
// target's clip position. The program camera's projection maps the plane at
// view depth 1 onto the full image, so the result carries a tile's
// sub-frustum and the backend's clip conversion. Depth is 0: particles write
// none, and clip by their own distances.
vec4 imageToClip(vec2 ndc) {
    vec4 clip = projectionMatrix * vec4(ndc.x * aspect * viewTanHalfFov, ndc.y * viewTanHalfFov, -1.0, 1.0);
    return vec4(clip.xy, 0.0, clip.w);
}

uint hash_uint(uint s) {
    uint state = s * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

float hash(uint bits) {
    return float(hash_uint(bits)) / 4294967295.0;
}

void main() {
    vOptics = vec4(0.0);
#if BLUR_LAYER == 1
    if (aperture <= 0.0) {
        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
        vColor = vec4(0.0);
        vSpriteUV = vec2(0.0);
        return;
    }
#endif
    // Each quad uses 6 vertices (2 triangles)
    int particleID = gl_VertexID / 6;
    int vertexInQuad = gl_VertexID % 6;
    
    // Get state size from xyz texture dimensions
    ivec2 texSize = textureSize(xyzTex, 0);
    int stateSize = texSize.x;
    int totalAgents = stateSize * stateSize;
    
    // Cull particles beyond texture size
    if (particleID >= totalAgents) {
        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
        vColor = vec4(0.0);
        vSpriteUV = vec2(0.0);
        return;
    }
    
    if (blendMode == 1 && viewMode != 0) {
        particleID = int(texelFetch(orderTex, ivec2(particleID % stateSize, particleID / stateSize), 0).g);
    }

    // Density-based culling
    float cullThreshold = density / 100.0;
    // Take the high bits before the float conversion. Multiplying large
    // slot IDs in floating point erases the fractional part.
    float particleRandom = float((uint(particleID) * 2654435769u) >> 8u) / 16777216.0;
    if (particleRandom >= cullThreshold) {
        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
        vColor = vec4(0.0);
        vSpriteUV = vec2(0.0);
        return;
    }
    
    // Calculate UV for this particle
    int x = particleID % stateSize;
    int y = particleID / stateSize;
    
    // Read particle position and color
    vec4 pos = texelFetch(xyzTex, ivec2(x, y), 0);
    vec4 col = texelFetch(rgbaTex, ivec2(x, y), 0);
    
    // Check if particle is alive (pos.w >= 0.5 means alive)
    if (pos.w < 0.5) {
        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
        vColor = vec4(0.0);
        vSpriteUV = vec2(0.0);
        return;
    }
    
    // The center in the full image's normalized device coordinates (same as pointsRender)
    vec2 ndc;
    float cameraDepth = 0.0;
    float cameraDistance = 0.0;
    float projectedScale = 1.0;

    if (viewMode == 0) {
        // 2D mode: positions are normalized 0..1 across the full image
        ndc = pos.xy * 2.0 - 1.0;
    } else {
        vec3 p = pos.xyz;

        bool is2DSystem = particleDepth <= 0.0 && viewMode == 1 && abs(p.z) < 1.0 && p.x >= 0.0 && p.x <= 1.0 && p.y >= 0.0 && p.y <= 1.0;

        // A volume occupies two world units across. Keep legacy planar framing.
        if (particleDepth > 0.0) {
            p = (p - vec3(0.5, 0.5, 0.0)) * 80.0;
        } else if (is2DSystem) {
            p.xy = p.xy - 0.5;
            p.z = 0.0;
        }

        // Content to world: agent units over 40, rotated about the content's
        // centre, then moved. Then into the program camera's view. The depth
        // terms read the view depth and distance, in world units, in every 3D mode.
        vec3 world = rotateXYZ(p / 40.0, rotation) + translation;
        vec3 v = (viewMatrix * vec4(world, 1.0)).xyz;
        cameraDepth = -v.z;
        cameraDistance = length(v);

        if (viewMode == 2) {
            // Perspective: cull at a view depth of 0.0025 world units, before division.
            if (cameraDepth <= 0.0025) {
                gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
                vColor = vec4(0.0);
                vSpriteUV = vec2(0.0);
                return;
            }
            ndc = v.xy / (cameraDepth * viewTanHalfFov * vec2(aspect, 1.0));
            // Point size is normalized to the size at 2 world units under a 60 degree view.
            projectedScale = 2.0 * zoom / (viewTanHalfFov * 1.732050808 * cameraDepth);
        } else {
            // Orthographic: aspect-correct, with the camera's height. A 2D
            // system projects at 140 times its view position.
            vec2 viewXY = is2DSystem ? v.xy * 140.0 : v.xy;
            ndc = 2.0 * viewXY / (viewOrthoHeight * vec2(aspect, 1.0));
        }
        ndc *= zoom;
    }

    // Per-particle size variation (seeded deterministic)
    float sizeNoise = hash(floatBitsToUint(float(particleID) + seed));
    float sizeMultiplier = 1.0 - (sizeVariation / 100.0) * (sizeNoise - 0.5);
    float sizeFade = 1.0;
    float brightnessFade = 1.0;
    float blurPixels = 0.0;
    if (viewMode != 0) {
        if (sizeDistance > 0.0) sizeFade = 1.0 - smoothstep(0.0, sizeDistance, cameraDistance);
        if (brightnessDistance > 0.0) brightnessFade = 1.0 - smoothstep(0.0, brightnessDistance, cameraDistance);
        blurPixels = min(32.0, aperture * abs(cameraDepth - focalDistance) / max(abs(cameraDepth), 0.0025));
    }
    float baseSize = pointSize * sizeMultiplier * projectedScale;
    float diameter = baseSize * sizeFade;
    float blurRadius = blurPixels / max(diameter, 0.001);
    // An opaque texture needs a wider normalized kernel than the procedural
    // shapes to keep peak coverage bounded. Finish the crossfade at that size.
    float fullBlur = shapeMode == 0 ? 0.62582015 : 0.5;
    // Only broad, fully softened additive footprints can use the smaller
    // target. Complementary weights prevent a focus transition from popping.
    float lowWeight = blendMode == 0 ? smoothstep(4.0, 8.0, blurPixels) * smoothstep(fullBlur, 1.0, blurRadius) : 0.0;
    float layerWeight = blurLayer == 1 ? lowWeight : 1.0 - lowWeight;
    if (diameter <= 0.0 || brightnessFade <= 0.0 || layerWeight <= 0.0) {
        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
        vColor = vec4(0.0);
        vSpriteUV = vec2(0.0);
        return;
    }
    float expansion = 1.0;
    float padding = 0.0;
    if (blurPixels > 0.0) {
        expansion = 1.0 + 2.0 * max(blurRadius, fullBlur);
        // Full texture node grid or the triangle's displaced centroid.
        padding = shapeMode == 0 ? 0.5 : (shapeMode == 5 ? 0.04 : 0.0);
        if (shapeMode == 1 || shapeMode == 7) expansion = max(expansion, 3.0 / max(diameter, 0.001));
    }
    float support = 0.5 * expansion + padding;
    if (shapeMode == 1) {
        // The pixel filter extends beyond the nominal quad for small discs.
        support = max(support, max(1.0, 0.45 * diameter + 0.6) / max(diameter, 0.001));
    }
    if (shapeMode == 7 && diameter < 5.0) {
        support = max(support, sqrt(0.458621 * diameter * diameter + 2.16) / max(diameter, 0.001));
    }
    // Keep unresolved highlights smooth on both sides of the layer handoff.
    float iris = 0.94 * smoothstep(0.42, 1.5, blurRadius) * smoothstep(14.0, 30.0, expansion * diameter);
    vOptics = vec4(diameter, expansion, smoothstep(0.0, fullBlur, blurRadius), iris);
    
    // Per-particle rotation (seeded deterministic)
    float rotationNoise = hash(floatBitsToUint(float(particleID) + 1234.5 + seed));
    // The disc is radial. Keep its subpixel filter on the screen axes.
    float spriteAngle = (shapeMode == 1 || shapeMode == 7) ? 0.0 : (rotationVar / 100.0) * rotationNoise * 6.283185;

    // Convert pixel size to the full image's normalized device units
    vec2 pixelToNdc = 2.0 / fullResolution;
    float halfSize = diameter * support;
    vec2 sizeNdc = halfSize * pixelToNdc;
    
    // Quad vertex offsets (two triangles: 0-1-2, 2-1-3)
    // Winding order for proper face culling
    vec2 offsets[6];
    offsets[0] = vec2(-1.0, -1.0); // bottom-left
    offsets[1] = vec2( 1.0, -1.0); // bottom-right
    offsets[2] = vec2(-1.0,  1.0); // top-left
    offsets[3] = vec2(-1.0,  1.0); // top-left
    offsets[4] = vec2( 1.0, -1.0); // bottom-right
    offsets[5] = vec2( 1.0,  1.0); // top-right
    
    vec2 offset = offsets[vertexInQuad];
    
    // Apply rotation to offset
    float cosR = cos(spriteAngle);
    float sinR = sin(spriteAngle);
    vec2 rotatedOffset = vec2(
        offset.x * cosR - offset.y * sinR,
        offset.x * sinR + offset.y * cosR
    );

    // Scale offset, add to center position, and place the corner on the target
    vec2 corner = ndc + rotatedOffset * sizeNdc;
    if (viewMode == 0) {
        // Flat mode takes a tiled export's tile as an image offset. Untiled,
        // the scale is exactly 1 and the shift exactly 0, so the corner is
        // written directly, with no projection round trip.
        vec2 tileScale = fullResolution / resolution;
        vec2 tileShift = (fullResolution - 2.0 * tileOffset - resolution) / resolution;
        gl_Position = vec4(corner * tileScale + tileShift, 0.0, 1.0);
    } else {
        gl_Position = imageToClip(corner);
    }
    // Decode pointsEmit's warning once, after all behaviors and diffuse overrides.
    float alive = pos.w > 1.5 ? pos.w - 1.0 : pos.w;
    vColor = col * (2.0 * alive - 1.0) * brightnessFade * layerWeight;
    
    vSpriteUV = offset * support + 0.5;
}
