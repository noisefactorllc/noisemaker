// Deposit Shader - Scatter particle deposits to density texture

struct Uniforms {
    resolution: vec2<f32>,
    depositAmount: f32,
    particleDepth: f32,
}

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) moment: vec2f,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var xyzTex: texture_2d<f32>;

@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
    var out: VertexOutput;

    out.moment = vec2f(0.0);

    // Get state size from xyz texture dimensions
    let texSize = textureDimensions(xyzTex, 0);
    let stateSize = i32(texSize.x);
    let totalAgents = stateSize * stateSize;

    // Cull vertices beyond texture size
    if (i32(vertexIndex) >= totalAgents) {
        out.position = vec4<f32>(2.0, 2.0, 0.0, 1.0);
        return out;
    }

    // Calculate UV for this agent
    let x = i32(vertexIndex) % stateSize;
    let y = i32(vertexIndex) / stateSize;

    // Read agent position
    let pos = textureLoad(xyzTex, vec2<i32>(x, y), 0);

    // Check if agent is alive
    if (pos.w < 0.5) {
        out.position = vec4<f32>(2.0, 2.0, 0.0, 1.0);
        return out;
    }

    // Convert position (0..1) to clip space (-1..1), matching WebGL point projection.
    let clipPos = vec2<f32>(pos.x * 2.0 - 1.0, 1.0 - pos.y * 2.0);

    out.position = vec4<f32>(clipPos, 0.0, 1.0);
    // Store the first circular moment so the depth seam has no discontinuity.
    if (u.particleDepth > 0.0) {
        let phase = (pos.z / u.particleDepth) * 6.28318530718;
        out.moment = vec2f(cos(phase), sin(phase));
    }
    return out;
}

@fragment
fn fragmentMain(in: VertexOutput) -> @location(0) vec4<f32> {
    return vec4f(u.depositAmount, in.moment * u.depositAmount, 1.0);
}
