import { audioPrompt } from "./audio.js";
import { imageSizePresets } from "./image-models.js";

// These fields come from the saved request, never from model names or current preferences.
export function generationRequestPrompt(request?: Record<string, any> | null): string {
    if (!request) return "";
    if (typeof request.prompt === "string") return request.prompt;
    const messages = request.messages || (Array.isArray(request.input) ? request.input : []);
    const content = request.content || messages.findLast((item: any) => item.role === "user")?.content || request.input;
    if (typeof content === "string") return content;
    return Array.isArray(content) ? content.filter((item: any) => ["text", "input_text"].includes(item.type)).map((item: any) => item.text).join("\n") : "";
}

export function generationPrompt(request?: Record<string, any> | null): string {
    if (request?.audio_input) return audioPrompt(request.audio_input);
    return typeof request?.user_prompt === "string" ? request.user_prompt : generationRequestPrompt(request);
}

export function generationRequestSettings(capability: string, request: Record<string, any>) {
    const ratio = request.ratio || "auto";
    const scale = request.resolution?.toLowerCase();
    const imageSize = request.aspect_ratio && request.aspect_ratio !== "auto"
        ? imageSizePresets[scale]?.[request.aspect_ratio] || request.aspect_ratio
        : scale && scale !== "auto" ? scale.toUpperCase() : "auto";
    return {
        size: capability === "image" ? request.size || imageSize : "",
        videoSize: capability === "video" ? ratio === "adaptive" ? "auto" : ratio : "",
        quality: request.quality || "auto",
        background: request.background || "",
        count: String(request.n || 1),
        vquality: request.resolution?.replace(/p$/i, "").toLowerCase() || "",
        videoSeconds: String(request.duration ?? ""),
        videoGenerateAudio: String(request.metadata?.parameters?.audio ?? request.generate_audio ?? true),
        videoWatermark: String(request.metadata?.parameters?.watermark ?? request.watermark ?? false),
        videoFastMode: request.metadata?.parameters?.fast_mode === undefined ? "" : String(request.metadata.parameters.fast_mode),
        videoMode: request.omni_reference_task_type === "reference" || [...(request.content || []), ...(request.metadata?.input?.media || [])].some((part: any) => ["reference_image", "reference_video", "reference_audio"].includes(part.role || part.type)) ? "reference" : "frames",
    };
}
