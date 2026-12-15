import { AudioLines, ChartNoAxesColumn, Home, Images, Maximize2, MessageSquare, PenLine, Sparkles, Video } from "lucide-react";
import { features } from "@/constant/features";

const links = [
    { to: "/", label: "首页", icon: Home },
    { to: "/create", label: "创作对话", icon: MessageSquare },
    { to: "/canvas", label: "全能画布", icon: Maximize2 },
    { to: "/studio", label: "图片创作", icon: PenLine },
    { to: "/video", label: "视频创作", icon: Video },
    { to: "/audio", label: "音频创作", icon: AudioLines },
    { to: "/assets", label: "我的作品", icon: Images },
    { to: "/prompts", label: "灵感广场", icon: Sparkles },
    { to: "/usage", label: "调用统计", icon: ChartNoAxesColumn },
].filter(({ to }) => (to !== "/canvas" || features.canvas) && (to !== "/video" || features.video));

export function orderedLinks(order: string[]) {
    const rank = (path: string) => order.includes(path) ? order.indexOf(path) : order.length;
    return [...links].sort((a, b) => rank(a.to) - rank(b.to));
}
