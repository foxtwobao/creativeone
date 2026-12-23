import { defaultAudioInput, type AudioInput } from "../../../shared/audio";
import { modelAudioTypeOf, type AiConfig } from "@/stores/use-config-store";
import type { CanvasNodeMetadata } from "@/types/canvas";

export function audioInputForConfig(config: AiConfig): AudioInput {
    const input = config.audioInput || defaultAudioInput(modelAudioTypeOf(config, config.model));
    return !config.audioInput && "text" in input ? { ...input, voice: config.audioVoice } : input;
}
export function canvasAudioModelPatch(config: AiConfig, metadata: CanvasNodeMetadata | undefined, model: string) {
    const current = audioInputForConfig(config);
    const drafts = { ...metadata?.audioDrafts, ["text" in current ? "speech" : "music"]: current };
    const type = modelAudioTypeOf(config, model);
    return { model, audioDrafts: drafts, audioInput: (type === "gemini-tts" ? drafts.speech : drafts.music) || audioInputForConfig({ ...config, model, audioInput: undefined }) };
}
