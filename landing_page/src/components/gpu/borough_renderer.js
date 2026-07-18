const renderBoroughWGSL = `

struct Uniforms { // 112 bytes
    mvp: mat4x4<f32>, // 64
    heatmapMinColor: vec4<f32>, // 16
    heatmapMaxColor: vec4<f32>, // 16
    heatmapMin: f32, // 4
    heatmapMax: f32, // 4
    scale: f32, // 4
    numUnits: f32 // 4
};

struct VOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) colorMixValue: f32
};

@group(0) @binding(0) var<uniform> uniforms: Uniforms;


@vertex
fn vs( @location(0) pos: vec3<f32> ) -> VOut {

    var out: VOut;

    // Scale must be applied to the position BEFORE the MVP/perspective transform.
    // Scaling the full clip-space vec4 (including w) is a no-op after the GPU's
    // perspective divide, since both x/y/z and w get multiplied by the same factor.
    out.pos = uniforms.mvp * vec4<f32>(pos * uniforms.scale, 1.0);

    let range = max(uniforms.heatmapMax - uniforms.heatmapMin, 0.0001);
    out.colorMixValue = clamp((uniforms.numUnits - uniforms.heatmapMin) / range, 0.0, 1.0);

    return out;

}

@fragment
fn fs( in: VOut ) -> @location(0) vec4<f32> {
    
    return mix(uniforms.heatmapMinColor, uniforms.heatmapMaxColor, in.colorMixValue);
    
}

`


class BoroughRenderer {
    constructor(gpu, vertices) {
        this.gpu = gpu;
        const device = this.gpu.device;
        this.device = device; 

        const vertexF32 = vertices instanceof Float32Array ? vertices : new Float32Array(vertices);

        this.vertexCount = vertexF32.length / 3;
        
        this.vertexBuffer = device.createBuffer({
            size: vertexF32.byteLength,
            usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
        });
        device.queue.writeBuffer(this.vertexBuffer, 0, vertexF32);

        this.uniformBuffer = device.createBuffer({
            size: 112,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        });

        this.layout = device.createBindGroupLayout({
            label: "borough renderer layout",
            entries: [
                { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } }
            ]
        });

        const shaderModule = device.createShaderModule({
            label: "borough renderer shader module",
            code: renderBoroughWGSL
        });

        this.pipeline = device.createRenderPipeline({
            label: "borough renderer pipeline",
            layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
            vertex: {
                module: shaderModule,
                entryPoint: "vs",
                buffers: [
                    {
                        arrayStride: 12,
                        attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }]
                    }
                ]
            }, 
            fragment: {
                module: shaderModule,
                entryPoint: "fs",
                targets: [{ format: navigator.gpu.getPreferredCanvasFormat() }]
            },
            primitive: {
                topology: "triangle-list",
                cullMode: "back"
            },
            depthStencil: {
                depthWriteEnabled: true,
                depthCompare: "less",
                format: "depth24plus"
            }
        });

        this.uniformBG = device.createBindGroup({
            layout: this.pipeline.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }]
        });
    }

    uploadUniform(data) {
        this.device.queue.writeBuffer(this.uniformBuffer, 0, data);
    }

    record(pass) {
        if (this.vertexBuffer && this.vertexCount > 0) {
            pass.setPipeline(this.pipeline);
            pass.setBindGroup(0, this.uniformBG);
            pass.setVertexBuffer(0, this.vertexBuffer);
            pass.draw(this.vertexCount);
        }
    }
}


export default BoroughRenderer;