// Mesh Render Shader - Combined vertex and fragment
// Blinn-Phong lighting with diffuse, specular, ambient, and rim

const nmExtendedColor: bool = false;

struct Uniforms {
    resolution: vec2<f32>,
    aspect: f32,
    meshScale: f32,
    meshOffset: vec3<f32>,
    zoom: f32,
    rotation: vec3<f32>,
    viewNear: f32,
    translation: vec3<f32>,
    viewFar: f32,
    lightDirection: vec3<f32>,
    viewTanHalfFov: f32,
    diffuseColor: vec3<f32>,
    viewOrthoHeight: f32,
    specularColor: vec3<f32>,
    diffuseIntensity: f32,
    ambientColor: vec3<f32>,
    specularIntensity: f32,
    meshColor: vec3<f32>,
    shininess: f32,
    rimIntensity: f32,
    rimPower: f32,
    wireframe: i32,
    viewMatrix: mat4x4<f32>,
    projectionMatrix: mat4x4<f32>,
};

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) @interpolate(perspective, center) normal: vec3<f32>,
    @location(1) @interpolate(perspective, center) uv: vec2<f32>,
    @location(2) @interpolate(perspective, center) worldPos: vec3<f32>,
    @location(3) @interpolate(perspective, center) viewDir: vec3<f32>,
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var meshPositions: texture_2d<f32>;
@group(0) @binding(2) var meshNormals: texture_2d<f32>;

// Prevent FMA contraction and algebraic reassociation across backends.
fn pin(x: f32) -> f32 {
    let bound = 1e30 * u.resolution.x;
    return min(max(x, -bound), bound);
}

fn pin3(v: vec3<f32>) -> vec3<f32> {
    let bound = vec3<f32>(1e30 * u.resolution.x);
    return min(max(v, -bound), bound);
}

// Sine and cosine of an angle in degrees, matching across GLSL and WGSL.
fn sinCosDegrees(degrees: f32) -> vec2<f32> {
    let q = floor(pin(degrees * 0.011111111111111112) + 0.5);
    let x = pin(pin(degrees - pin(q * 90.0)) * 0.017453292519943295);
    let z = pin(x * x);
    var p = pin(pin(-1.9515295891e-4 * z) + 8.3321608736e-3);
    p = pin(pin(p * z) - 1.6666654611e-1);
    let s = pin(pin(p * pin(z * x)) + x);
    p = pin(pin(2.443315711809948e-5 * z) - 1.388731625493765e-3);
    p = pin(pin(p * z) + 4.166664568298827e-2);
    let c = pin(pin(pin(p * pin(z * z)) - pin(0.5 * z)) + 1.0);
    let quarter = i32(q) - 4 * i32(floor(q * 0.25));
    if (quarter == 1) { return vec2<f32>(c, -s); }
    if (quarter == 2) { return vec2<f32>(-s, -c); }
    if (quarter == 3) { return vec2<f32>(-c, s); }
    return vec2<f32>(s, c);
}

// Right-handed Euler rotation about X, then Y, then Z (R = Rz * Ry * Rx), in degrees.
fn rotateXYZ(input: vec3<f32>, deg: vec3<f32>) -> vec3<f32> {
    let ax = sinCosDegrees(deg.x);
    let ay = sinCosDegrees(deg.y);
    let az = sinCosDegrees(deg.z);
    let s = vec3<f32>(ax.x, ay.x, az.x);
    let c = vec3<f32>(ax.y, ay.y, az.y);
    var p = pin3(vec3<f32>(input.x, pin(input.y * c.x) - pin(input.z * s.x), pin(input.y * s.x) + pin(input.z * c.x)));
    p = pin3(vec3<f32>(pin(p.x * c.y) + pin(p.z * s.y), p.y, pin(p.z * c.y) - pin(p.x * s.y)));
    return pin3(vec3<f32>(pin(p.x * c.z) - pin(p.y * s.z), pin(p.x * s.z) + pin(p.y * c.z), p.z));
}

@vertex
fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
    var out: VertexOutput;

    // Get texture dimensions
    let texSize = textureDimensions(meshPositions, 0);
    let texWidth = i32(texSize.x);

    // Compute texel coordinate from vertex ID
    let vertexID = i32(vertexIndex);
    let x = vertexID % texWidth;
    let y = vertexID / texWidth;

    // Read vertex data
    let posData = textureLoad(meshPositions, vec2<i32>(x, y), 0);
    let normalData = textureLoad(meshNormals, vec2<i32>(x, y), 0);

    // Model transform: scale, pre-rotation offset, right-handed object rotation, world translation
    let position = posData.xyz * u.meshScale + u.meshOffset;
    let worldPos = rotateXYZ(position, u.rotation) + u.translation;
    let worldNormal = rotateXYZ(normalData.xyz, u.rotation);

    // Transform into the program camera's view space
    let viewPos = (u.viewMatrix * vec4<f32>(worldPos, 1.0)).xyz;

    // Orthographic projection using the program camera's height, aspect and zoom,
    // routed through projectionMatrix for tiled sub-frustum and backend clip conversion.
    let ndc = (2.0 * viewPos.xy / (max(u.viewOrthoHeight, 0.0001) * vec2<f32>(u.aspect, 1.0))) * u.zoom;
    let tileXY = u.projectionMatrix * vec4<f32>(ndc.x * u.aspect * u.viewTanHalfFov, ndc.y * u.viewTanHalfFov, -1.0, 1.0);
    let zGL = (-2.0 * viewPos.z - (u.viewFar + u.viewNear)) / max(u.viewFar - u.viewNear, 0.0001);
    let clipZ = (zGL + 1.0) * 0.5;

    out.position = vec4<f32>(tileXY.xy, clipZ * tileXY.w, tileXY.w);
    out.normal = worldNormal;
    out.uv = vec2<f32>(f32(x) / f32(texWidth), f32(y) / f32(i32(texSize.y)));
    out.worldPos = worldPos;
    out.viewDir = normalize(vec3<f32>(u.viewMatrix[0][2], u.viewMatrix[1][2], u.viewMatrix[2][2]));

    return out;
}

@fragment
fn main(in: VertexOutput) -> @location(0) vec4<f32> {
    // Measure the interpolated normal before normalization, in uniform control flow.
    let normalEdge = length(dpdx(in.normal)) + length(dpdy(in.normal));

    // Normalize inputs
    let normal = normalize(in.normal);
    var lightDir = vec3<f32>(0.0, 1.0, 0.0);
    if (dot(u.lightDirection, u.lightDirection) > 0.000001) {
        lightDir = normalize(u.lightDirection);
    }

    // View direction from the program camera (pointing toward the camera)
    let viewDir = normalize(in.viewDir);

    // Ambient lighting
    let ambient = u.ambientColor * u.meshColor;

    // Diffuse lighting (Lambertian)
    let diffuseFactor = max(dot(normal, lightDir), 0.0);
    let diffuse = u.diffuseColor * diffuseFactor * u.meshColor * u.diffuseIntensity;

    // Specular lighting (Blinn-Phong)
    let halfVec = lightDir + viewDir;
    var specularFactor = 0.0;
    if (dot(halfVec, halfVec) > 0.000001) {
        let specAngle = max(dot(normalize(halfVec), normal), 0.0);
        if (specAngle > 0.0) {
            specularFactor = pow(specAngle, u.shininess);
        }
    }
    let specular = u.specularColor * specularFactor * u.specularIntensity;

    // Fresnel rim lighting
    let rimBase = max(1.0 - max(dot(normal, viewDir), 0.0), 0.0);
    var rim = 0.0;
    if (rimBase > 0.0) {
        rim = pow(rimBase, u.rimPower);
    }
    let rimLight = vec3<f32>(rim) * u.rimIntensity;

    // Combine lighting
    var color = ambient + diffuse + specular + rimLight;

    // Wireframe mode: draw edges only
    if (u.wireframe == 1) {
        if (normalEdge < 0.1) {
            discard;
        }
        color = u.meshColor;
    }

    // Gamma correction
    if (nmExtendedColor) {
        color = sign(color) * pow(abs(color), vec3<f32>(1.0 / 2.2));
    } else {
        color = pow(max(color, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
    }

    return vec4<f32>(color, 1.0);
}
