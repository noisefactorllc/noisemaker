#version 300 es
precision highp float;
precision highp sampler2D;

uniform float particleDepth;

// Deposit Vertex Shader - Scatter agents to trail texture

uniform sampler2D rgbaTex;
// Keep the color sampler at its default precision. Positions use RGBA32F.
precision highp sampler2D;
uniform sampler2D xyzTex;
uniform float density;

// 3D view: the content's own transform, read through the program camera
const int viewMode = VIEW_MODE;     // 0=flat, 1=orthographic, 2=perspective
uniform vec3 rotation;              // radians (the host converts the parameter's degrees), about the content's centre, X then Y then Z
uniform vec3 translation;           // world units
uniform float zoom;                 // image scale about its centre

// The program camera's view globals
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform float viewTanHalfFov;
uniform float viewOrthoHeight;
uniform float aspect;

out vec4 vColor;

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

void main() {
    // Get state size from xyz texture dimensions (inherited from pointsEmit)
    ivec2 texSize = textureSize(xyzTex, 0);
    int stateSize = texSize.x;
    int totalAgents = stateSize * stateSize;

    // Cull vertices beyond texture size
    if (gl_VertexID >= totalAgents) {
        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
        gl_PointSize = 0.0;
        vColor = vec4(0.0);
        return;
    }

    // Density-based culling
    float cullThreshold = density / 100.0;
    // Take the high bits before the float conversion. Multiplying large
    // slot IDs in floating point erases the fractional part.
    float particleRandom = float((uint(gl_VertexID) * 2654435769u) >> 8u) / 16777216.0;
    if (particleRandom >= cullThreshold) {
        // Cull this particle by placing it off-screen
        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
        gl_PointSize = 0.0;
        vColor = vec4(0.0);
        return;
    }

    // Calculate UV for this agent
    int x = gl_VertexID % stateSize;
    int y = gl_VertexID / stateSize;

    // Read agent position and color
    vec4 pos = texelFetch(xyzTex, ivec2(x, y), 0);
    vec4 col = texelFetch(rgbaTex, ivec2(x, y), 0);

    // Check if agent is alive (pos.w >= 0.5 means alive)
    if (pos.w < 0.5) {
        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
        gl_PointSize = 0.0;
        vColor = vec4(0.0);
        return;
    }

    vec2 ndc;

    if (viewMode == 0) {
        // 2D mode: positions are normalized 0..1 across the full image
        ndc = pos.xy * 2.0 - 1.0;
    } else {
        vec3 p = pos.xyz;

        // 2D systems have Z near 0 and XY in 0-1 range
        bool is2DSystem = particleDepth <= 0.0 && viewMode == 1 && abs(p.z) < 1.0 && p.x >= 0.0 && p.x <= 1.0 && p.y >= 0.0 && p.y <= 1.0;

        // A volume occupies two world units across. Keep legacy planar framing.
        if (particleDepth > 0.0) {
            p = (p - vec3(0.5, 0.5, 0.0)) * 80.0;
        } else if (is2DSystem) {
            // Center 2D coords around origin: 0-1 -> -0.5 to 0.5
            p.xy = p.xy - 0.5;
            p.z = 0.0;
        }

        // Content to world: agent units over 40, rotated about the content's
        // centre, then moved. Then into the program camera's view.
        vec3 world = rotateXYZ(p / 40.0, rotation) + translation;
        vec3 v = (viewMatrix * vec4(world, 1.0)).xyz;

        if (viewMode == 2) {
            // Perspective: cull at a view depth of 0.0025 world units, with no far plane.
            float depth = -v.z;
            if (depth <= 0.0025) {
                gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
                gl_PointSize = 0.0;
                vColor = vec4(0.0);
                return;
            }
            ndc = v.xy / (depth * viewTanHalfFov * vec2(aspect, 1.0));
        } else {
            // Orthographic: aspect-correct, with the camera's height and no
            // near or far plane. A 2D system projects at 140 times its view
            // position, the close-up view it has always had.
            vec2 viewXY = is2DSystem ? v.xy * 140.0 : v.xy;
            ndc = 2.0 * viewXY / (viewOrthoHeight * vec2(aspect, 1.0));
        }
        ndc *= zoom;
    }

    gl_Position = imageToClip(ndc);
    gl_PointSize = 1.0;
    // Decode pointsEmit's warning once, after all behaviors and diffuse overrides.
    float alive = pos.w > 1.5 ? pos.w - 1.0 : pos.w;
    vColor = col * (2.0 * alive - 1.0);
}
