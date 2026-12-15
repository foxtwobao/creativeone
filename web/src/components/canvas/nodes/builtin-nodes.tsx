import { DOCUMENT_NODE } from "../../../../../shared/director";
import { PANORAMA_NODE } from "./panorama";
import { DIRECTOR_NODE } from "../director-desk/node";
import { Code2, FileText, Globe, Group, Image as ImageIcon, Music2, Settings2, Video } from "lucide-react";

import i18n from "@/i18n";

import { NODE_SPECS } from "@/constant/canvas";
import { registerNodeDefinitions } from "@/lib/canvas/node-registry";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { CanvasNodeDefinition, CanvasNodeResource } from "@/types/canvas-plugin";

// Extensible metadata for built-in nodes, reusing NODE_SPECS for size and initial metadata.
// Rendering remains in canvas-node's internal renderer, so no Content component is provided.
function builtinResource(node: CanvasNodeData): CanvasNodeResource | null {
    if (node.type === CanvasNodeType.Image && node.metadata?.content) return { kind: "image", url: node.metadata.content };
    if (node.type === CanvasNodeType.Video && node.metadata?.content) return { kind: "video", url: node.metadata.content };
    if (node.type === CanvasNodeType.Audio && node.metadata?.content) return { kind: "audio", url: node.metadata.content };
    if (node.type === CanvasNodeType.Text && (node.metadata?.content || node.metadata?.prompt)) return { kind: "text", text: node.metadata.content || node.metadata.prompt };
    return null;
}

const iconClass = "size-5";

const BUILTIN_DEFINITIONS: CanvasNodeDefinition[] = [
    { type: CanvasNodeType.Text, title: i18n.t("assets.kinds.text"), icon: <FileText className={iconClass} />, minimapColor: undefined, resource: builtinResource },
    { type: CanvasNodeType.Image, title: i18n.t("assets.kinds.image"), icon: <ImageIcon className={iconClass} />, minimapColor: "#10b981", keepAspectRatio: (node: CanvasNodeData) => !node.metadata?.freeResize, resource: builtinResource },
    { type: CanvasNodeType.Video, title: i18n.t("assets.kinds.video"), icon: <Video className={iconClass} />, minimapColor: "#f97316", keepAspectRatio: () => true, resource: builtinResource },
    { type: CanvasNodeType.Audio, title: i18n.t("assets.kinds.audio"), icon: <Music2 className={iconClass} />, minimapColor: "#a855f7", resource: builtinResource },
    { type: CanvasNodeType.Config, title: i18n.t("canvas.configNode.title"), icon: <Settings2 className={iconClass} />, minimapColor: "#60a5fa", hasSourceHandle: false },
    { type: CanvasNodeType.Group, title: i18n.t("canvas.node.group"), icon: <Group className={iconClass} />, minimapColor: "#94a3b8" },
].map((def) => {
    const spec = NODE_SPECS[def.type];
    return { ...def, title: spec.title, defaultSize: { width: spec.width, height: spec.height }, defaultMetadata: spec.metadata };
});

let registered = false;
export function registerBuiltinNodes() {
    if (registered) return;
    registered = true;
    registerNodeDefinitions([...BUILTIN_DEFINITIONS, {
        type: DIRECTOR_NODE, title: "3D 导演台", icon: <Video className={iconClass} />,
        defaultSize: { width: 320, height: 180 }, hidePanel: true,
    }, {
        type: PANORAMA_NODE, title: "3D 全景", icon: <Globe className={iconClass} />,
        defaultSize: { width: 480, height: 240 }, keepAspectRatio: () => true, defaultMetadata: { count: 1 },
        useBuiltinPanel: { mode: "image", writeBackToSelf: true, promptPrefix: "生成一张 360° × 180° 等距柱状投影全景图，2:1 横幅，左右无缝衔接，完整覆盖天顶与地面。不要添加文字、边框或拼贴。场景：" },
        resource: node => node.metadata?.content ? { kind: "image", url: node.metadata.content } : null,
    }, {
        type: DOCUMENT_NODE, title: "内容渲染", icon: <Code2 className={iconClass} />,
        defaultSize: { width: 420, height: 300 }, hidePanel: true,
        defaultMetadata: { format: "markdown" },
        resource: node => node.metadata?.content ? { kind: "text", text: node.metadata.content } : null,
    }], "builtin");
}
