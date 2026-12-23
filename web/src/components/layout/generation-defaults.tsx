import { InputNumber, Select } from "antd";
import { audioVoices } from "../../../../shared/audio";
import { ImageSettingsPanel } from "@/components/image-settings-panel";
import { VideoSettingsPanel } from "@/components/video-settings-panel";
import { features } from "@/constant/features";
import { canvasThemes } from "@/lib/canvas-theme";
import { useConfigStore, modelAudioTypeOf, modelImageProfileOf, modelVideoProfileOf } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";

// Adapted from Infinite Canvas v1.1.0 preferences (MIT), using account settings and managed model presets.
export function GenerationDefaults() {
    const config = useConfigStore(state => state.config);
    const update = useConfigStore(state => state.updateConfig);
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    return <section aria-labelledby="generation-defaults" className="space-y-4">
        <div>
            <h2 id="generation-defaults" className="text-base font-semibold">生成参数默认值</h2>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">按账号自动保存，供创作页和未单独设置参数的画布节点使用。可选值跟随默认模型的参数预设，不影响已提交任务。</p>
        </div>
        {modelImageProfileOf(config, config.imageModel) && <details className="border-t border-border/60 pt-4">
            <summary className="cursor-pointer text-sm font-medium">图片参数</summary>
            <div className="mt-4 grid gap-6 sm:grid-cols-2">
                <ImageSettingsPanel config={{ ...config, model: config.imageModel }} onConfigChange={update} theme={theme} showTitle={false} className="min-w-0 space-y-4" maxCount={10} />
                <label className="flex flex-col items-start gap-2 text-sm">
                    <span>画布默认生图张数</span>
                    <InputNumber aria-label="画布默认生图张数" min={1} max={15} precision={0} value={Number(config.canvasImageCount)}
                        onChange={value => { if (value != null) update("canvasImageCount", String(value)); }} />
                    <span className="text-xs leading-5 text-muted-foreground">左侧张数用于创作页，此项用于画布新建图片节点。</span>
                </label>
            </div>
        </details>}
        {features.video && modelVideoProfileOf(config, config.videoModel).resolutions.length > 0 && <details className="border-t border-border/60 pt-4">
            <summary className="cursor-pointer text-sm font-medium">视频参数</summary>
            <VideoSettingsPanel config={{ ...config, model: config.videoModel }} onConfigChange={update} theme={theme} showTitle={false} className="mt-4 max-w-lg space-y-4" />
        </details>}
        {modelAudioTypeOf(config, config.audioModel) === "gemini-tts" && <label className="flex flex-col gap-2 border-t border-border/60 pt-4 text-sm">
            <span>默认配音音色</span>
            <Select aria-label="默认配音音色" className="w-full sm:max-w-xs" showSearch={{ optionFilterProp: "label" }} value={config.audioVoice}
                options={audioVoices.map(value => ({ value, label: value }))} onChange={value => update("audioVoice", value)} />
        </label>}
    </section>;
}
