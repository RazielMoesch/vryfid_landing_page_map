import { vec3, mat4 } from 'wgpu-matrix';

export class Camera {
    constructor(width, height) {
        this.eye = vec3.create(0, 0, 0);
        this.target = vec3.create(0, 0, 0);
        this.up = vec3.create(0, 1, 0);
        this.aspect = width / height;
        this.fov = (45.0 * Math.PI) / 180.0;
        this.znear = 1e-3;
        this.zfar = 1e3;
        this.yaw = 0.0;
        this.pitch = 0.0;
        this.distance = 5.0;
        this.minDistance = 2.0;
        this.maxDistance = 80.0;
        this.rotationSens = 0.005;
        this.zoomSens = 0.01;
        this.panSens = 0.01;

        this.update();
    }

    matrix() {
        const view = mat4.lookAt(this.eye, this.target, this.up);
        const proj = mat4.perspective(this.fov, this.aspect, this.znear, this.zfar);
        return mat4.mul(proj, view);
    }

    update() {
        const x = Math.cos(this.yaw) * Math.cos(this.pitch);
        const y = Math.sin(this.pitch);
        const z = Math.sin(this.yaw) * Math.cos(this.pitch);

        const dir = vec3.normalize([x, y, z]);
        const offset = vec3.mulScalar(dir, this.distance);
        this.eye = vec3.sub(this.target, offset);
    }

    // Point the camera at `target` from world-space position `eye`, deriving
    // yaw/pitch/distance so later rotate()/zoom() calls stay consistent with
    // whatever view this set up. Setting `this.eye` directly doesn't work
    // because update() always recomputes eye from yaw/pitch/distance/target.
    lookFrom(eye, target = this.target) {
        this.target = [...target];
        const offset = vec3.sub(this.target, eye);
        const dist = vec3.length(offset);
        this.distance = Math.max(this.minDistance, Math.min(this.maxDistance, dist));
        if (dist > 1e-6) {
            const dir = vec3.normalize(offset);
            this.pitch = Math.max(-1.5, Math.min(1.5, Math.asin(dir[1])));
            this.yaw = Math.atan2(dir[2], dir[0]);
        }
        this.update();
    }

    rotate(dx, dy) {
        this.yaw += dx * this.rotationSens;
        this.pitch -= dy * this.rotationSens;
        this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch));
        this.update();
    }

    zoom(delta) {
        this.distance = Math.max(this.minDistance, Math.min(this.maxDistance, this.distance - delta * this.zoomSens));
        this.update();
    }

    pan(dx, dy) {
        const forward = vec3.normalize(vec3.sub(this.target, this.eye));
        const right = vec3.normalize(vec3.cross(forward, this.up));
        const actualUp = vec3.cross(right, forward);

        const offsetX = vec3.mulScalar(right, -dx * this.panSens);
        const offsetY = vec3.mulScalar(actualUp, dy * this.panSens);
        const totalOffset = vec3.add(offsetX, offsetY);

        this.eye = vec3.add(this.eye, totalOffset);
        this.target = vec3.add(this.target, totalOffset);
    }

    resize(width, height) {
        this.aspect = width / height;
    }
}