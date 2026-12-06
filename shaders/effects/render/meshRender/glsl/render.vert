#version 300 es
precision highp float;

// Mesh Render Vertex Shader
// Reads vertex data from mesh textures and projects through the program camera

uniform sampler2D meshPositions;
uniform sampler2D meshNormals;
uniform vec2 resolution;
uniform float aspect;

// Mesh model transform uniforms
uniform float meshScale;
uniform vec3 meshOffset;
uniform vec3 rotation;
uniform vec3 translation;
uniform float zoom;

// Program camera view globals (VIEW_GLOBALS)
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform float viewNear;
uniform float viewFar;
uniform float viewTanHalfFov;
uniform float viewOrthoHeight;

// Output to fragment shader
out vec3 vNormal;
out vec2 vUV;
out vec3 vPosition;
out vec3 vViewDir;

// Prevent FMA contraction and algebraic reassociation across backends.
float pin(float x) {
    float bound = 1e30 * resolution.x;
    return min(max(x, -bound), bound);
}

vec3 pin3(vec3 v) {
    vec3 bound = vec3(1e30 * resolution.x);
    return min(max(v, -bound), bound);
}

// Sine and cosine of an angle in degrees, matching across GLSL and WGSL.
vec2 sinCosDegrees(float degrees) {
    float q = floor(pin(degrees * 0.011111111111111112) + 0.5);
    float x = pin(pin(degrees - pin(q * 90.0)) * 0.017453292519943295);
    float z = pin(x * x);
    float p = pin(pin(-1.9515295891e-4 * z) + 8.3321608736e-3);
    p = pin(pin(p * z) - 1.6666654611e-1);
    float s = pin(pin(p * pin(z * x)) + x);
    p = pin(pin(2.443315711809948e-5 * z) - 1.388731625493765e-3);
    p = pin(pin(p * z) + 4.166664568298827e-2);
    float c = pin(pin(pin(p * pin(z * z)) - pin(0.5 * z)) + 1.0);
    int quarter = int(q) - 4 * int(floor(q * 0.25));
    if (quarter == 1) return vec2(c, -s);
    if (quarter == 2) return vec2(-s, -c);
    if (quarter == 3) return vec2(-c, s);
    return vec2(s, c);
}

// Right-handed Euler rotation about X, then Y, then Z (R = Rz * Ry * Rx), in degrees.
vec3 rotateXYZ(vec3 p, vec3 deg) {
    vec2 ax = sinCosDegrees(deg.x);
    vec2 ay = sinCosDegrees(deg.y);
    vec2 az = sinCosDegrees(deg.z);
    vec3 s = vec3(ax.x, ay.x, az.x);
    vec3 c = vec3(ax.y, ay.y, az.y);
    p = pin3(vec3(p.x, pin(p.y * c.x) - pin(p.z * s.x), pin(p.y * s.x) + pin(p.z * c.x)));
    p = pin3(vec3(pin(p.x * c.y) + pin(p.z * s.y), p.y, pin(p.z * c.y) - pin(p.x * s.y)));
    return pin3(vec3(pin(p.x * c.z) - pin(p.y * s.z), pin(p.x * s.z) + pin(p.y * c.z), p.z));
}

void main() {
    // Get texture dimensions to compute texel coordinates
    ivec2 texSize = textureSize(meshPositions, 0);
    int texWidth = texSize.x;

    // Compute texel coordinate from vertex ID
    int x = gl_VertexID % texWidth;
    int y = gl_VertexID / texWidth;

    // Read vertex data from textures
    vec4 posData = texelFetch(meshPositions, ivec2(x, y), 0);
    vec4 normalData = texelFetch(meshNormals, ivec2(x, y), 0);

    // Model transform: scale, pre-rotation offset, right-handed object rotation, world translation
    vec3 position = posData.xyz * meshScale + meshOffset;
    vec3 worldPos = rotateXYZ(position, rotation) + translation;
    vec3 worldNormal = rotateXYZ(normalData.xyz, rotation);

    // Transform into the program camera's view space
    vec3 viewPos = (viewMatrix * vec4(worldPos, 1.0)).xyz;

    // Orthographic projection using the program camera's height, aspect and zoom,
    // routed through projectionMatrix for tiled sub-frustum and backend clip conversion.
    vec2 ndc = (2.0 * viewPos.xy / (max(viewOrthoHeight, 0.0001) * vec2(aspect, 1.0))) * zoom;
    vec4 tileXY = projectionMatrix * vec4(ndc.x * aspect * viewTanHalfFov, ndc.y * viewTanHalfFov, -1.0, 1.0);
    float zGL = (-2.0 * viewPos.z - (viewFar + viewNear)) / max(viewFar - viewNear, 0.0001);
    float clipZ = nmClipFromGL(vec4(0.0, 0.0, zGL, 1.0)).z;

    gl_Position = vec4(tileXY.xy, clipZ * tileXY.w, tileXY.w);
    vNormal = worldNormal;
    vUV = vec2(float(x) / float(texWidth), float(y) / float(texSize.y));
    vPosition = worldPos;
    vViewDir = normalize(vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]));
}
