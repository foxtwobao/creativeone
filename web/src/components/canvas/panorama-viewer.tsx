// Adapted from basketikun/infinite-canvas v1.0.0 plugins/panorama (MIT).
import { useEffect, useRef, useState } from "react";
import { MathUtils, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, SphereGeometry, SRGBColorSpace, TextureLoader, WebGLRenderer } from "three";
import { RotateCcw } from "lucide-react";

export default function PanoramaViewer({ src }: { src: string }) {
    const mount = useRef<HTMLDivElement>(null);
    const reset = useRef<() => void>(undefined);
    const [status, setStatus] = useState("正在载入全景…");
    useEffect(() => {
        const root = mount.current!;
        let renderer: WebGLRenderer;
        try { renderer = new WebGLRenderer({ antialias: true }); }
        catch { setStatus("无法启动 WebGL，请检查浏览器图形加速。"); return; }
        const canvas = renderer.domElement;
        canvas.className = "block size-full touch-none cursor-grab active:cursor-grabbing";
        root.append(canvas);
        const scene = new Scene();
        const camera = new PerspectiveCamera(70, 1, 1, 1100);
        const geometry = new SphereGeometry(500, 96, 64).scale(-1, 1, 1);
        let lon = 0, lat = 0, ready = false, closed = false;
        const render = () => {
            if (!ready || closed || !root.clientHeight || !root.clientWidth) return;
            camera.aspect = root.clientWidth / root.clientHeight;
            camera.rotation.set(MathUtils.degToRad(lat), MathUtils.degToRad(-90 - lon), 0, "YXZ");
            camera.updateProjectionMatrix();
            renderer.render(scene, camera);
        };
        const texture = new TextureLoader().load(src, () => {
            if (closed) return;
            ready = true;
            setStatus("");
            render();
        }, undefined, () => { if (!closed) setStatus("图片加载失败，请检查连接的图片。"); });
        texture.colorSpace = SRGBColorSpace;
        const material = new MeshBasicMaterial({ map: texture });
        scene.add(new Mesh(geometry, material));
        const observer = new ResizeObserver(() => {
            renderer.setSize(root.clientWidth, root.clientHeight, false);
            render();
        });
        observer.observe(root);
        reset.current = () => { lon = lat = 0; camera.fov = 70; render(); };
        canvas.onpointerdown = event => canvas.setPointerCapture(event.pointerId);
        canvas.onpointermove = event => {
            if (!canvas.hasPointerCapture(event.pointerId)) return;
            lon -= event.movementX * 0.12;
            lat = MathUtils.clamp(lat + event.movementY * 0.12, -84, 84);
            render();
        };
        canvas.onwheel = event => {
            event.preventDefault();
            camera.fov = MathUtils.clamp(camera.fov + event.deltaY * 0.035, 38, 86);
            render();
        };
        return () => {
            closed = true;
            observer.disconnect();
            geometry.dispose();
            material.dispose();
            texture.dispose();
            renderer.dispose();
            canvas.remove();
        };
    }, [src]);
    return <section className="relative h-[65vh] w-[min(86vw,1100px)]">
        <div className="size-full" ref={mount}/>
        {status && <p className="absolute inset-0 grid place-items-center bg-background" role="status">{status}</p>}
        <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-background/90 px-4 py-2 text-xs">
            拖动环视 · 滚轮缩放
            <button type="button" onClick={() => reset.current?.()} className="flex items-center gap-1 rounded p-1 hover:bg-accent"><RotateCcw size={14}/>复位</button>
        </div>
    </section>;
}
