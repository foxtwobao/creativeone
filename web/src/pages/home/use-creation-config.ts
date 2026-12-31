import { generationRequestSettings } from "../../../../shared/generation-request";
import { imageModelSelectionPatch, videoModelSelectionPatch, useConfigStore, type AiConfig } from "@/stores/use-config-store";
import type { CreationEntry } from "@/services/api/creation-sessions";
import type { Dispatch, SetStateAction } from "react";

export type CreationOptions = Partial<Pick<AiConfig, keyof ReturnType<typeof generationRequestSettings>>>;

export function reusedSettings(entry: CreationEntry, count: number, config: AiConfig): CreationOptions {
    if (entry.capability === "audio" || !entry.request) return {};
    const values = generationRequestSettings(entry.capability, entry.request);
    if (entry.capability === "image") {
        const { size, quality, background } = values;
        const image = { size, quality, background, count: String(count) };
        return { ...image, ...imageModelSelectionPatch({ ...config, ...image }, config.imageModel || config.model) };
    }
    const { videoSize, vquality, videoSeconds, videoGenerateAudio, videoWatermark, videoFastMode, videoMode } = values;
    const video = { videoSize, vquality, videoSeconds, videoGenerateAudio, videoWatermark, videoFastMode, videoMode };
    return { ...video, ...videoModelSelectionPatch({ ...config, ...video }, config.videoModel || config.model) };
}

// Reused controls live only in this composer. Other settings keep their usual account behavior.
export function useCreationConfig(options?: [CreationOptions, Dispatch<SetStateAction<CreationOptions>>]) {
    const saved = useConfigStore(state => state.config);
    const update = useConfigStore(state => state.updateConfig);
    const config = options ? { ...saved, ...options[0] } : saved;
    const updateConfig: typeof update = (key, value) => {
        if (options && Object.hasOwn(options[0], key)) {
            options[1](current => ({ ...current, [key]: value }));
            return;
        }
        if (options && key === "imageModel" && options[0].size !== undefined)
            options[1](current => ({ ...current, ...imageModelSelectionPatch(config, String(value)) }));
        if (options && key === "videoModel" && options[0].videoSize !== undefined)
            options[1](current => ({ ...current, ...videoModelSelectionPatch(config, String(value)) }));
        update(key, value);
    };
    return { config, updateConfig };
}
