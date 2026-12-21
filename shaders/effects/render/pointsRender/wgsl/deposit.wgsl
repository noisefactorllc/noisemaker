// Deposit Shader - Scatter agents to trail texture

struct Uniforms {
    particleDepth: f32,
    density: f32,
    // 3D view: the content's own transform, read through the program camera
    rotation: vec3<f32>,     // radians (the host converts the parameter's degrees), about the content's centre, X then Y then Z
    translation: vec3<f32>,  // world units
    zoom: f32,               // image scale about its centre
    // The program camera's view globals
    viewMatrix: mat4x4<f32>,
    projectionMatrix: mat4x4<f32>,
    viewTanHalfFov: f32,
    viewOrthoHeight: f32,
    aspect: f32,
};

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) color: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var xyzTex: texture_2d<f32>;
@group(0) @binding(2) var rgbaTex: texture_2d<f32>;

// Rotate about X, then Y, then Z (R = Rz * Ry * Rx), angles in radians.
fn rotateXYZ(q: vec3<f32>, a: vec3<f32>) -> vec3<f32> {
    var p = vec3<f32>(q.x, q.y * cos(a.x) - q.z * sin(a.x), q.y * sin(a.x) + q.z * cos(a.x));
    p = vec3<f32>(p.x * cos(a.y) + p.z * sin(a.y), p.y, -p.x * sin(a.y) + p.z * cos(a.y));
    return vec3<f32>(p.x * cos(a.z) - p.y * sin(a.z), p.x * sin(a.z) + p.y * cos(a.z), p.z);
}

// A point of the full image, in normalized device coordinates, as this
// target's clip position. The program camera's projection maps the plane at
// view depth 1 onto the full image, so the result carries a tile's
// sub-frustum and the backend's clip conversion. Depth is 0: particles write
// none, and clip by their own distances.
fn imageToClip(ndc: vec2<f32>) -> vec4<f32> {
    let clip = u.projectionMatrix * vec4<f32>(ndc.x * u.aspect * u.viewTanHalfFov, ndc.y * u.viewTanHalfFov, -1.0, 1.0);
    return vec4<f32>(clip.xy, 0.0, clip.w);
}

@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
    var out: VertexOutput;

    // Get state size from xyz texture dimensions (inherited from pointsEmit)
    let texSize = textureDimensions(xyzTex, 0);
    let stateSize = i32(texSize.x);
    let totalAgents = stateSize * stateSize;

    // Cull vertices beyond texture size
    if (i32(vertexIndex) >= totalAgents) {
        out.position = vec4<f32>(2.0, 2.0, 0.0, 1.0);
        out.color = vec4<f32>(0.0);
        return out;
    }

    // Density-based culling
    let cullThreshold = u.density / 100.0;
    // Take the high bits before the float conversion. Multiplying large
    // slot IDs in floating point erases the fractional part.
    let particleRandom = f32((u32(vertexIndex) * 2654435769u) >> 8u) / 16777216.0;
    if (particleRandom >= cullThreshold) {
        out.position = vec4<f32>(2.0, 2.0, 0.0, 1.0);
        out.color = vec4<f32>(0.0);
        return out;
    }

    // Calculate UV for this agent
    let x = i32(vertexIndex) % stateSize;
    let y = i32(vertexIndex) / stateSize;

    // Read agent position and color
    let pos = textureLoad(xyzTex, vec2<i32>(x, y), 0);
    let col = textureLoad(rgbaTex, vec2<i32>(x, y), 0);

    // Check if agent is alive (pos.w >= 0.5 means alive)
    if (pos.w < 0.5) {
        out.position = vec4<f32>(2.0, 2.0, 0.0, 1.0);
        out.color = vec4<f32>(0.0);
        return out;
    }

    var ndc: vec2<f32>;

    if (VIEW_MODE == 0) {
        // 2D mode: positions are normalized 0..1 across the full image
        ndc = pos.xy * 2.0 - 1.0;
    } else {
        var p = pos.xyz;

        // 2D systems have Z near 0 and XY in 0-1 range
        let is2DSystem = u.particleDepth <= 0.0 && VIEW_MODE == 1 && abs(p.z) < 1.0 && p.x >= 0.0 && p.x <= 1.0 && p.y >= 0.0 && p.y <= 1.0;

        // A volume occupies two world units across. Keep legacy planar framing.
        if (u.particleDepth > 0.0) {
            p = (p - vec3f(0.5, 0.5, 0.0)) * 80.0;
        } else if (is2DSystem) {
            // Center 2D coords around origin: 0-1 -> -0.5 to 0.5
            p = vec3<f32>(p.x - 0.5, p.y - 0.5, 0.0);
        }

        // Content to world: agent units over 40, rotated about the content's
        // centre, then moved. Then into the program camera's view.
        let world = rotateXYZ(p / 40.0, u.rotation) + u.translation;
        let v = (u.viewMatrix * vec4<f32>(world, 1.0)).xyz;

        if (VIEW_MODE == 2) {
            // Perspective: cull at a view depth of 0.0025 world units, with no far plane.
            let depth = -v.z;
            if (depth <= 0.0025) {
                out.position = vec4<f32>(2.0, 2.0, 0.0, 1.0);
                out.color = vec4<f32>(0.0);
                return out;
            }
            ndc = v.xy / (depth * u.viewTanHalfFov * vec2<f32>(u.aspect, 1.0));
        } else {
            // Orthographic: aspect-correct, with the camera's height and no
            // near or far plane. A 2D system projects at 140 times its view
            // position, the close-up view it has always had.
            let viewXY = select(v.xy, v.xy * 140.0, is2DSystem);
            ndc = 2.0 * viewXY / (u.viewOrthoHeight * vec2<f32>(u.aspect, 1.0));
        }
        ndc = ndc * u.zoom;
    }

    out.position = imageToClip(ndc);
    // Decode pointsEmit's warning once, after all behaviors and diffuse overrides.
    let alive = select(pos.w, pos.w - 1.0, pos.w > 1.5);
    out.color = col * (2.0 * alive - 1.0);
    return out;
}

@fragment
fn fragmentMain(in: VertexOutput) -> @location(0) vec4<f32> {
    return in.color;
}
