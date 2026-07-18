import BoroughRenderer from "./borough_renderer.js";
import { Camera } from "./camera.js";
import GPU from "./gpu.js";
import { mat4 } from 'wgpu-matrix';

// Bounding-box center of a borough's raw STL vertices, in the same world
// space the renderer draws in. Used as the anchor point for in-scene labels.
function computeBoundsCenter(vertices) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < vertices.length; i += 3) {
        const x = vertices[i], y = vertices[i + 1], z = vertices[i + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    return [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
}

class State {
    constructor(gpu, boroughsData) {
        this.gpu = gpu;
        this.device = gpu.device;

        const width = gpu.canvas.width;
        const height = gpu.canvas.height;
        this.camera = new Camera(width, height);

        this.renderers = {};
        this.boroughCentroids = {};
        for (const [name, vertices] of Object.entries(boroughsData)) {
            if (vertices) {
                this.renderers[name] = new BoroughRenderer(this.gpu, vertices);
                this.boroughCentroids[name] = computeBoundsCenter(vertices);
            }
        }

        this._heatmapMinColor = [0.0, 0.0, 1.0, 1.0]; 
        this._heatmapMaxColor = [1.0, 0.0, 0.0, 1.0]; 
        this._heatmapMin = 1.0;
        this._heatmapMax = 20.0;

        this.boroughScales = { bronx: 1.0, brooklyn: 1.0, manhattan: 1.0, queens: 1.0, statenisland: 1.0 };
        this.boroughUnits = { bronx: 4.0, brooklyn: 8.0, manhattan: 20.0, queens: 3.0, statenisland: 1.0 };
        this.recomputeHeatmapRange();

        this.pickingIds = { bronx: 1, brooklyn: 2, manhattan: 3, queens: 4, statenisland: 5 };
        this.pickingNames = [null, "bronx", "brooklyn", "manhattan", "queens", "statenisland"];

        this.isPicking = false;

        this.initPickingResources();
    }

    static async create(canvas, boroughsData) {
        const gpu = await GPU.create(canvas);
        return new State(gpu, boroughsData);
    }

    getMinColor() { return this._heatmapMinColor; }
    setMinColor(r, g, b, a = 1.0) { this._heatmapMinColor = [r, g, b, a]; }

    getMaxColor() { return this._heatmapMaxColor; }
    setMaxColor(r, g, b, a = 1.0) { this._heatmapMaxColor = [r, g, b, a]; }

    getHeatmapRange() { return { min: this._heatmapMin, max: this._heatmapMax }; }
    setHeatmapRange(min, max) { this._heatmapMin = min; this._heatmapMax = max; }

    // Keeps the heatmap's color range matched to whatever unit counts are
    // currently entered, instead of a fixed 1-20 window that could clip or
    // wash out colors once someone types in a value outside it.
    recomputeHeatmapRange() {
        const values = Object.values(this.boroughUnits);
        if (values.length === 0) return;
        let min = Math.min(...values);
        let max = Math.max(...values);
        if (min === max) {
            // Avoid a zero-width range (which the shader would otherwise have
            // to guard against) when every borough currently has equal units.
            min -= 1;
            max += 1;
        }
        this._heatmapMin = min;
        this._heatmapMax = max;
    }

    getBoroughScale(name) { return this.boroughScales[name] || 1.0; }
    setBoroughScale(name, scale) { if (name in this.boroughScales) this.boroughScales[name] = scale; }

    getBoroughUnits(name) { return this.boroughUnits[name] || 0.0; }
    setBoroughUnits(name, units) {
        if (name in this.boroughUnits) {
            this.boroughUnits[name] = units;
            this.recomputeHeatmapRange();
        }
    }

    initPickingResources() {
        this.pickingTexture = this.device.createTexture({
            size: [1, 1],
            format: this.gpu.format, // must match the BoroughRenderer pipeline's color target format
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC
        });

        this.pickingDepthTexture = this.device.createTexture({
            size: [1, 1],
            format: "depth24plus",
            usage: GPUTextureUsage.RENDER_ATTACHMENT
        });

        this.pickingReadBuffer = this.device.createBuffer({
            size: 4,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
        });
    }

    resize(width, height) {
        this.gpu.resize(width, height);
        this.camera.resize(width, height);
    }

    getCanvasSize() {
        return { width: this.gpu.canvas.width, height: this.gpu.canvas.height };
    }

    // Projects a world-space point through the current camera to CSS-pixel
    // screen coordinates (top-left origin), or null if it's behind the camera.
    worldToScreen(worldPos) {
        const mvp = this.camera.matrix();
        const [x, y, z] = worldPos;
        const clipW = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
        if (clipW <= 1e-4) return null;
        const clipX = mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12];
        const clipY = mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13];
        const ndcX = clipX / clipW;
        const ndcY = clipY / clipW;
        const { width, height } = this.getCanvasSize();
        return {
            x: (ndcX * 0.5 + 0.5) * width,
            y: (1 - (ndcY * 0.5 + 0.5)) * height
        };
    }

    getBoroughScreenPosition(name) {
        const centroid = this.boroughCentroids[name];
        if (!centroid) return null;
        return this.worldToScreen(centroid);
    }

    async getBoroughAtPointer(canvasX, canvasY) {
        if (this.isPicking) return null;
        this.isPicking = true;

        try {
            const rect = this.gpu.canvas.getBoundingClientRect();
            const x = Math.floor(((canvasX - rect.left) / rect.width) * this.gpu.canvas.width);
            const y = Math.floor(((canvasY - rect.top) / rect.height) * this.gpu.canvas.height);

            if (x < 0 || x >= this.gpu.canvas.width || y < 0 || y >= this.gpu.canvas.height) return null;

            const originalProj = mat4.perspective(this.camera.fov, this.camera.aspect, this.camera.znear, this.camera.zfar);
            const pickingProj = mat4.copy(originalProj);
            
            pickingProj[8] = (2 * x - this.gpu.canvas.width) / this.gpu.canvas.width;
            pickingProj[9] = (this.gpu.canvas.height - 2 * y) / this.gpu.canvas.height;
            const pickingMvp = mat4.mul(pickingProj, mat4.lookAt(this.camera.eye, this.camera.target, this.camera.up));

            const encoder = this.device.createCommandEncoder();
            const pass = encoder.beginRenderPass({
                colorAttachments: [{
                    view: this.pickingTexture.createView(),
                    clearValue: { r: 0, g: 0, b: 0, a: 0 },
                    loadOp: "clear",
                    storeOp: "store"
                }],
                depthStencilAttachment: {
                    view: this.pickingDepthTexture.createView(),
                    depthClearValue: 1.0,
                    depthLoadOp: "clear",
                    depthStoreOp: "store"
                }
            });

            const uniformData = new Float32Array(28);
            uniformData.set(pickingMvp, 0);

            for (const [name, renderer] of Object.entries(this.renderers)) {
                const id = this.pickingIds[name];
                
                // Write the ID to R, G, and B simultaneously so it doesn't matter if 
                // the buffer readback parses the byte order as RGBA or BGRA
                uniformData.set([id / 255, id / 255, id / 255, 1.0], 16); 
                uniformData.set([id / 255, id / 255, id / 255, 1.0], 20);
                uniformData[24] = 0.0;
                uniformData[25] = 1.0;
                uniformData[26] = this.boroughScales[name];
                uniformData[27] = 1.0;

                renderer.uploadUniform(uniformData);
                renderer.record(pass);
            }
            pass.end();

            encoder.copyTextureToBuffer(
                { texture: this.pickingTexture },
                { buffer: this.pickingReadBuffer, bytesPerRow: 256 },
                [1, 1, 1]
            );

            this.device.queue.submit([encoder.finish()]);

            await this.pickingReadBuffer.mapAsync(GPUMapMode.READ);
            const result = new Uint8Array(this.pickingReadBuffer.getMappedRange());
            const idIndex = result[0];
            this.pickingReadBuffer.unmap();

            return this.pickingNames[idIndex] || null;
            
        } finally {
            this.isPicking = false;
        }
    }

    render() {
        const mvpMatrix = this.camera.matrix();
        const uniformData = new Float32Array(28);
        
        uniformData.set(mvpMatrix, 0);             
        uniformData.set(this._heatmapMinColor, 16); 
        uniformData.set(this._heatmapMaxColor, 20); 
        uniformData[24] = this._heatmapMin;         
        uniformData[25] = this._heatmapMax;         

        const { encoder, descriptor } = this.gpu.begin();
        descriptor.depthStencilAttachment = {
            view: this.gpu.depthTexture.createView(),
            depthClearValue: 1.0,
            depthLoadOp: "clear",
            depthStoreOp: "store"
        };

        const pass = encoder.beginRenderPass(descriptor);

        for (const [name, renderer] of Object.entries(this.renderers)) {
            uniformData[26] = this.boroughScales[name];
            uniformData[27] = this.boroughUnits[name] || 0.0;

            renderer.uploadUniform(uniformData);
            renderer.record(pass);
        }

        pass.end();
        this.gpu.submit(encoder);
    }
}

export default State;