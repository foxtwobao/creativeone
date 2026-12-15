// Initial scene shared by the isolated editor and cloud tools. Infinite Canvas v1.0.0 (MIT).
import type { DirectorProject } from "../web/src/components/canvas/director-desk/studio/editor/schema/directorProject.js";

export const DIRECTOR_NODE = "director-desk:studio";
export const PANORAMA_NODE = "panorama:viewer";
export const DOCUMENT_NODE = "multi-format-renderer:document";

export function cameraTransform(position: [number, number, number]): DirectorProject["cameras"][number]["transform"] {
    return { position, rotation: [0, 0, 0], scale: [1, 1, 1] };
}

export function createDefaultDirectorProject(): DirectorProject {
    const transform = cameraTransform([0, 1.717801, 7.212248]);
    return {
        version: 1,
        scene: { scale: 1, position: [0, 0, 0], rotation: [0, 0, 0], backgroundColor: "#000000",
            panoramaYaw: 0, panoramaRadius: 60, showLabels: true, snapToGrid: false, showGround: true, groundOpacity: 0.4, groundHeight: 0 },
        assets: [],
        objects: [
            { id: "char_default_a", name: "角色01", kind: "character", visible: true, locked: false, bodyType: "mannequin",
              color: "#4F8EF7", transform: cameraTransform([0, 0, 0]), characterRig: { rigType: "ue4-mannequin", posePresetId: "stand", controls: {} } },
            { id: "cam_object_1", name: "机位01", kind: "camera", visible: true, locked: false, linkedCameraId: "cam_1", transform },
        ],
        cameras: [{ id: "cam_1", name: "机位01", fov: 50, transform, targetMode: "manual", target: [0, 1.05, 0], lastCaptureUrl: null, captures: [] }],
        activeCameraId: "cam_1",
        panoramaAssetId: null,
    };
}
