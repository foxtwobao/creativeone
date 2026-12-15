import { imageParameterPatch } from "../../../shared/image-size";
import { videoParameterPatch } from "../../../shared/video-models";
import { registerCloudRetry } from "@/services/cloud-storage";
import { create } from "zustand";
import { cloudSession } from "@/services/api/cloud";
import { getAccountResource, changeAccountResource } from "@/services/api/account";
import { useCloudStore } from "@/stores/use-cloud-store";
import { type ImageModelType, type ImageProfile, type ImageModelConfig, imageConfiguredProfile } from "../../../shared/image-models";
import { videoConfiguredProfile, videoModelProfile, type VideoCallType, type VideoModelType, type VideoProfile, type VideoModelConfig } from "../../../shared/video-models";
import { parseVideoResolution } from "../../../shared/media-size";


import { audioVoices, defaultSpeechInput, type AudioInput, type AudioModelType } from "../../../shared/audio";

export type ApiCallFormat = "openai" | "gemini";
export type ModelCapability = "image" | "video" | "text" | "audio";
export type ReasoningEffort = "auto" | "low" | "medium" | "high" | "xhigh";

export type ChannelModel = {
    name: string;
    capability: ModelCapability;
    imageType?: ImageModelType;
    imagePreset?: string;
    imageProfile?: ImageProfile;
    videoType?: VideoCallType;
    videoPreset?: string;
    videoProfile?: VideoProfile;
    audioType?: AudioModelType;
    description?: string;
    script?: string;
};

export type ModelChannel = {
    id: string;
    name: string;
    baseUrl: string;
    apiKey: string;
    apiFormat: ApiCallFormat;
    models: ChannelModel[];
};

export type AiConfig = {
    baseUrl: string;
    apiKey: string;
    apiFormat: ApiCallFormat;
    channels: ModelChannel[];
    model: string;
    imageModel: string;
    videoModel: string;
    textModel: string;
    audioModel: string;
    audioInput?: AudioInput;
    audioVoice: string;
    audioFormat: string;
    audioSpeed: string;
    audioInstructions: string;
    videoSeconds: string;
    vquality: string;
    videoGenerateAudio: string;
    videoWatermark: string;
    videoFastMode: string;
    videoMode: string;
    compressionMode: string;
    agentEffort: string;
    agentModels: string;
    hiddenImageQuality: string;
    hiddenImageScale: string;
    hiddenVideoScale: string;
    systemPrompt: string;
    reasoningEffort: ReasoningEffort;
    models: string[];
    quality: string;
    size: string;
    videoSize: string;
    background: string;
    count: string;
    canvasImageCount: string;
};

export const CONFIG_STORE_KEY = "infinite-canvas:ai_config_store";
const CHANNEL_MODEL_SEPARATOR = "::";
export const defaultConfig: AiConfig = {
    baseUrl: "",
    apiKey: "",
    apiFormat: "openai",
    channels: [],
    model: "",
    imageModel: "",
    videoModel: "",
    textModel: "",
    audioModel: "",
    audioVoice: defaultSpeechInput.voice,
    audioFormat: "wav",
    audioSpeed: "1",
    audioInstructions: "",
    videoSeconds: "6",
    vquality: "720",
    videoGenerateAudio: "true",
    videoWatermark: "false",
    videoFastMode: "",
    videoMode: "frames",
    compressionMode: "auto",
    agentEffort: "auto",
    agentModels: "{}",
    hiddenImageQuality: "",
    hiddenImageScale: "",
    hiddenVideoScale: "",
    systemPrompt: "",
    reasoningEffort: "auto",
    models: [],
    quality: "auto",
    size: "1:1",
    videoSize: "1:1",
    background: "",
    count: "1",
    canvasImageCount: "1",
};

const managedKeys = new Set(["channels", "baseUrl", "apiKey", "apiFormat", "models"]);
function applyCloudConfig(config: AiConfig): AiConfig {
    const channels: ModelChannel[] = (cloudSession?.channels || []).map((channel) => ({
        id: channel.id, name: channel.name, baseUrl: `${window.location.origin}/api/ai/${channel.id}/v1`,
        apiKey: cloudSession?.csrf || "", apiFormat: "openai", models: channel.models.map((name) => ({ name, capability: channel.capability, imageType: channel.image_types[name], imagePreset: channel.image_presets?.[name], imageProfile: channel.image_profiles?.[name], videoType: channel.video_types?.[name], videoPreset: channel.video_presets?.[name], videoProfile: channel.video_profiles?.[name], audioType: channel.audio_types?.[name], description: channel.model_descriptions?.[name] })),
    }));
    const next = { ...config, channels, models: modelOptionsFromChannels(channels), baseUrl: "", apiKey: "", apiFormat: "openai" as const };
    next.audioVoice = audioVoices.includes(config.audioVoice) ? config.audioVoice : defaultSpeechInput.voice;
    for (const [key, capability] of [["imageModel", "image"], ["textModel", "text"], ["videoModel", "video"], ["audioModel", "audio"]] as const) {
        const choices = selectableModelsByCapability(next, capability);
        next[key] = choices.includes(next[key]) ? next[key] : choices[0] || "";
    }
    next.model = next.imageModel;
    return next;
}


type ConfigStore = {
    config: AiConfig;
    isConfigOpen: boolean;
    shouldPromptContinue: boolean;
    updateConfig: <K extends keyof AiConfig>(key: K, value: AiConfig[K]) => void;
    isAiConfigReady: (config: AiConfig, model: string) => boolean;
    openConfigDialog: (shouldPromptContinue?: boolean) => void;
    setConfigDialogOpen: (isOpen: boolean) => void;
    clearPromptContinue: () => void;
};


export function boolConfig(value: string, fallback: boolean) {
    return value ? value === "true" : fallback;
}
function findChannelModel(config: AiConfig, value: string): { channel: ModelChannel; model: ChannelModel } | null {
    const decoded = decodeChannelModel(value);
    const name = decoded?.model || value;
    const channel = decoded ? config.channels.find((item) => item.id === decoded.channelId) : config.channels.find((item) => item.models.some((model) => model.name === name));
    const model = channel?.models.find((item) => item.name === name);
    return channel && model ? { channel, model } : null;
}

export function modelCapabilityOf(config: AiConfig, value: string): ModelCapability | undefined {
    return findChannelModel(config, value)?.model.capability;
}

export function modelImageTypeOf(config: AiConfig, value: string) {
    return findChannelModel(config, value)?.model.imageType;
}

export function modelAudioTypeOf(config: AiConfig, value: string) {
    return findChannelModel(config, value)?.model.audioType;
}

export function modelImageConfigOf(config: AiConfig, value: string): ImageModelConfig {
    const model = findChannelModel(config, value)?.model;
    if (!model?.imageType || !model.imagePreset) throw new Error("请在管理后台配置图片调用类型和参数预设。");
    return { callType: model.imageType, preset: model.imagePreset, profile: model.imageProfile };
}
export function imageModelSelectionPatch(config: AiConfig, value: string) {
    const profile = modelImageProfileOf(config, value);
    return profile ? imageParameterPatch(profile, config) : {};
}
export function modelImageProfileOf(config: AiConfig, value: string) {
    const model = findChannelModel(config, value)?.model;
    return model?.imageType && model.imagePreset && model.imageProfile?.family === model.imageType ? imageConfiguredProfile(modelImageConfigOf(config, value)) : undefined;
}

export function modelVideoTypeOf(config: AiConfig, value: string): VideoModelType {
    return modelVideoProfileOf(config, value).family;
}

export function modelVideoConfigOf(config: AiConfig, value: string): VideoModelConfig {
    const model = findChannelModel(config, value)?.model;
    if (!model?.videoType || !model.videoPreset) throw new Error("请在管理后台配置视频调用类型和参数预设。");
    return { callType: model.videoType, preset: model.videoPreset, profile: model.videoProfile };
}
export function modelVideoProfileOf(config: AiConfig, value: string) {
    const model = findChannelModel(config, value)?.model;
    return model?.videoType && model.videoPreset && model.videoProfile && (model.videoProfile.family === "seedance" ? "seedance" : "tokenone") === model.videoType ? videoConfiguredProfile({ callType: model.videoType, preset: model.videoPreset, profile: model.videoProfile }) : { ...videoModelProfile("", "seedance"), resolutions: [] };
}

type VideoSettingsPatch = Partial<Pick<AiConfig, "videoGenerateAudio" | "videoWatermark" | "videoFastMode" | "vquality" | "videoSize" | "videoSeconds" | "videoMode">>;
export function videoModelSelectionPatch(config: AiConfig, model: string) {
    const profile = modelVideoProfileOf(config, model);
    const switches: VideoSettingsPatch = {};
    if (profile.resolutions.length) {
        for (const [key, fallback] of [["videoGenerateAudio", String(profile.defaults.generateAudio)], ["videoWatermark", String(profile.defaults.watermark)]] as const) if (!["true", "false"].includes(config[key])) switches[key] = fallback;
        if (profile.fastModeOptions && !profile.fastModeOptions.includes(config.videoFastMode)) switches.videoFastMode = profile.defaults.fastMode;
    }
    const values = videoParameterPatch(profile, { resolution: parseVideoResolution(config.vquality), ratio: config.videoSize, seconds: config.videoSeconds, mode: config.videoMode });
    return { ...switches, ...Object.fromEntries(Object.entries(values).map(([key, value]) => [{ resolution: "vquality", ratio: "videoSize", seconds: "videoSeconds", mode: "videoMode" }[key], value])) } as VideoSettingsPatch;
}

export function modelMatchesCapability(config: AiConfig, value: string, capability?: ModelCapability) {
    if (!capability) return true;
    return modelCapabilityOf(config, value) === capability;
}

export function resolveModelForCapability(config: AiConfig, currentModel: string | undefined, capability: ModelCapability) {
    const defaultModel = capability === "image" ? config.imageModel : capability === "video" ? config.videoModel : capability === "audio" ? config.audioModel : config.textModel;
    const fallbackModel = capability === "image" ? defaultConfig.imageModel : capability === "video" ? defaultConfig.videoModel : capability === "audio" ? defaultConfig.audioModel : defaultConfig.textModel;
    if (currentModel && modelMatchesCapability(config, currentModel, capability)) return currentModel;
    if (defaultModel && modelMatchesCapability(config, defaultModel, capability)) return defaultModel;
    return fallbackModel;
}

export function selectableModelsByCapability(config: AiConfig, capability?: ModelCapability) {
    if (!capability) return config.models;
    return config.channels.flatMap((channel) => channel.models.filter((model) => model.capability === capability && (capability !== "audio" || model.audioType)).map((model) => encodeChannelModel(channel.id, model.name)));
}

/** The user script (if any) attached to a model; empty string means use the system default call. */
export function resolveModelScript(config: AiConfig, value: string) {
    return findChannelModel(config, value)?.model.script?.trim() || "";
}

function isAiConfigReady(config: AiConfig, model: string) {
    const channel = resolveModelChannel(config, model);
    return Boolean(model.trim() && channel.baseUrl.trim() && channel.apiKey.trim());
}

let settingsVersion = 0;
let settingsSaving: Promise<void> = Promise.resolve();
const pendingSettings = new Map<string, string>();
function saveSettings(values: Record<string, string>) {
    for (const [key, value] of Object.entries(values)) pendingSettings.set(key, value);
    const cloud = useCloudStore.getState(); cloud.begin();
    const action = settingsSaving.catch(() => undefined).then(async () => {
        try {
            await changeAccountResource("/settings", values);
            for (const [key, value] of Object.entries(values)) if (pendingSettings.get(key) === value) { pendingSettings.delete(key); cloud.setError(`settings/${key}`); }
        } catch (error) { for (const key of Object.keys(values)) cloud.setError(`settings/${key}`, error instanceof Error ? error.message : "设置保存失败"); throw error; }
        finally { cloud.end(); }
    });
    settingsSaving = action; return action;
}
registerCloudRetry(async () => { await settingsSaving.catch(() => undefined); if (pendingSettings.size) await saveSettings(Object.fromEntries(pendingSettings)); });

export const useConfigStore = create<ConfigStore>()((set, get) => ({
    config: applyCloudConfig(defaultConfig),
    isConfigOpen: false,
    shouldPromptContinue: false,
    updateConfig: (key, value) => {
        if (managedKeys.has(key)) return;
        const config = get().config;
        const patch = { [key]: value, ...(key === "videoModel" ? videoModelSelectionPatch(config, value as string) : key === "imageModel" ? imageModelSelectionPatch(config, value as string) : {}) };
        if (Object.entries(patch).every(([key, value]) => config[key as keyof AiConfig] === value)) return;
        settingsVersion++;
        set({ config: { ...config, ...patch } });
        void saveSettings(patch as Record<string, string>).catch(() => undefined);
    },
    isAiConfigReady: (config, model) => isAiConfigReady(config, model),
    openConfigDialog: (shouldPromptContinue = false) => set({ isConfigOpen: true, shouldPromptContinue }),
    setConfigDialogOpen: (isConfigOpen) => set({ isConfigOpen }),
    clearPromptContinue: () => set({ shouldPromptContinue: false }),
}));
export async function loadUserSettings() {
    const version = settingsVersion;
    const saved = await getAccountResource<Partial<AiConfig>>("/settings");
    if (version !== settingsVersion) return;
    const config = applyCloudConfig({ ...defaultConfig, ...saved });
    const imageProfile = modelImageProfileOf(config, config.imageModel);
    if (imageProfile) for (const key of ["size", "quality", "background"] as const) if (saved[key] === undefined) config[key] = imageProfile.defaults[key];
    const profile = modelVideoProfileOf(config, config.videoModel);
    if (profile.resolutions.length) {
        const defaults = profile.defaults;
        const initial = { vquality: defaults.resolution, videoSize: defaults.ratio, videoSeconds: defaults.seconds, videoMode: defaults.mode, videoGenerateAudio: String(defaults.generateAudio), videoWatermark: String(defaults.watermark), videoFastMode: defaults.fastMode };
        for (const key of Object.keys(initial) as (keyof typeof initial)[]) if (saved[key] === undefined) config[key] = initial[key];
    }
    const patch = { ...videoModelSelectionPatch(config, config.videoModel), ...imageModelSelectionPatch(config, config.imageModel) };
    useConfigStore.setState({ config: { ...config, ...patch } });
    if (Object.keys(patch).length) await saveSettings(patch);
}

// 个人偏好只过滤展示项，现有值和模型约束不变。
export function visibleChoices<T extends string>(values: readonly T[], hidden: string | undefined, current: string) {
    const excluded = new Set(hidden?.split(","));
    const visible = values.filter(value => value === current || !excluded.has(value));
    return visible.length ? visible : values;
}

export function useEffectiveConfig() {
    return useConfigStore((state) => state.config);
}

export function encodeChannelModel(channelId: string, model: string) {
    return `${channelId}${CHANNEL_MODEL_SEPARATOR}${model.trim()}`;
}

export function isChannelModelValue(value: string) {
    return value.includes(CHANNEL_MODEL_SEPARATOR);
}

export function decodeChannelModel(value: string) {
    const index = value.indexOf(CHANNEL_MODEL_SEPARATOR);
    if (index < 0) return null;
    return { channelId: value.slice(0, index), model: value.slice(index + CHANNEL_MODEL_SEPARATOR.length) };
}

export function modelOptionName(value: string) {
    return decodeChannelModel(value)?.model || value;
}

export function modelOptionLabel(_config: AiConfig, value: string) {
    return modelOptionName(value);
}

export function modelOptionsFromChannels(channels: ModelChannel[]) {
    return uniqueModelOptions(channels.flatMap((channel) => channel.models.map((model) => encodeChannelModel(channel.id, model.name))));
}

export function normalizeModelOptionValue(value: string | undefined, channels: ModelChannel[]) {
    const model = (value || "").trim();
    if (!model) return "";
    const decoded = decodeChannelModel(model);
    if (decoded) {
        const channel = channels.find((item) => item.id === decoded.channelId);
        return channel && channel.models.some((item) => item.name === decoded.model) ? model : "";
    }
    const channel = channels.find((item) => item.models.some((entry) => entry.name === model)) || channels[0];
    return channel && channel.models.some((item) => item.name === model) ? encodeChannelModel(channel.id, model) : model;
}

export function resolveModelChannel(config: AiConfig, value: string) {
    const decoded = decodeChannelModel(value);
    const model = decoded?.model || value;
    const matched = decoded ? config.channels.find((channel) => channel.id === decoded.channelId) : config.channels.find((channel) => channel.models.some((item) => item.name === model));
    return matched || { id: "unavailable", name: "模型不可用", baseUrl: "", apiKey: "", apiFormat: "openai" as const, models: [] };
}

export function resolveModelRequestConfig(config: AiConfig, value: string) {
    const channel = resolveModelChannel(config, value);
    const imageProfile = modelImageProfileOf(config, value || config.model);
    return {
        ...config,
        model: modelOptionName(value || config.model),
        imageType: modelImageTypeOf(config, value || config.model),
        imageProfile,
        ...(imageProfile ? { size: config.size || imageProfile.defaults.size, quality: config.quality || imageProfile.defaults.quality, background: config.background ?? imageProfile.defaults.background } : {}),
        baseUrl: channel.baseUrl,
        apiKey: channel.apiKey,
        apiFormat: channel.apiFormat,
    };
}

function uniqueModelOptions(models: string[]) {
    return Array.from(new Set((models || []).map((model) => model.trim()).filter(Boolean)));
}

export function buildApiUrl(baseUrl: string, path: string) {
    const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, "");
    const lowerBaseUrl = normalizedBaseUrl.toLowerCase();
    const apiBaseUrl = lowerBaseUrl.endsWith("/v1") ? normalizedBaseUrl : `${normalizedBaseUrl}/v1`;
    return `${apiBaseUrl}${path}`;
}

export async function refreshModelConfiguration() {
    if (!cloudSession) return;
    const { cloudApi } = await import("@/services/api/cloud");
    cloudSession.channels = (await cloudApi<{ channels: import("@/services/api/cloud").CloudChannel[] }>("/channels")).channels;
    useConfigStore.setState(state => ({ config: applyCloudConfig(state.config) }));
}
