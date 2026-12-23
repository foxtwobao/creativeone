import { StorageUsage } from "./storage-usage";
import { GenerationDefaults } from "./generation-defaults";
import { WorkspacePreferences } from "./workspace-preferences";
import { ConfigPromptSources } from "./config-prompt-sources";
import { Alert, Input } from "antd";
import { ArrowUpRight, Cloud, ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { ModelPicker } from "@/components/model-picker";
import { cloudSession } from "@/services/api/cloud";
import { imageQualityOptions } from "@/lib/image-settings";
import { videoResolutionLabel } from "@/lib/video-settings";
import { modelImageProfileOf, modelVideoProfileOf, selectableModelsByCapability, useConfigStore } from "@/stores/use-config-store";
import { features } from "@/constant/features";

export function CloudConfigPanel() {
    const config = useConfigStore((state) => state.config);
    const update = useConfigStore((state) => state.updateConfig);
    const images=selectableModelsByCapability(config,"image").map(model=>modelImageProfileOf(config,model));
    const options=[
        ["hiddenImageQuality","图片画质",images.flatMap(p=>p?.qualities??[])],
        ["hiddenImageScale","图片分辨率",images.flatMap(p=>p?.resolutions??[])],
        ["hiddenVideoScale","视频分辨率",selectableModelsByCapability(config,"video").flatMap(model=>modelVideoProfileOf(config,model).resolutions)],
    ] as const;
    return <div className="flex flex-col gap-8">
        <div className="flex items-start gap-3 rounded-2xl border border-border/60 bg-muted/40 p-5">
            <Cloud size={20} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div className="min-w-0">
                <h2 className="text-sm font-medium text-foreground">已使用云端模型服务</h2>
                <p className="mt-1.5 text-sm leading-6 text-muted-foreground">无需填写 API Key，系统会使用你账号对应的密钥。默认模型和创作参数按账号同步。</p>
            </div>
        </div>
        {!cloudSession?.user.emailVerified ? <Alert type="warning" title="请先在 IDONE 完成邮箱验证，再重新登录以启用模型服务。" /> : null}
        <section aria-labelledby="cloud-default-models">
            <h2 id="cloud-default-models" className="text-base font-semibold text-foreground">默认模型</h2>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">按创作类型选择，修改后自动保存。</p>
            <div className="mt-2 divide-y divide-border/60">
                {([["imageModel", "image", "图片生成 / 编辑", "生成新图片，或基于参考图修改"], ["textModel", "text", "聊天 / 文本生成", "文本对话与提示词创作"], ["videoModel", "video", "视频生成", "用于视频创作"], ["audioModel", "audio", "音频生成", "用于音频创作"]] as const)
                    .filter(([, capability]) => capability !== "video" || features.video)
                    .filter(([, capability]) => capability !== "audio" || selectableModelsByCapability(config, "audio").length > 0)
                    .map(([key, capability, label, description]) => <div key={key} className="grid items-center gap-3 py-5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] sm:gap-8">
                        <div><h3 className="text-sm font-medium text-foreground">{label}</h3><p className="mt-1 text-xs leading-5 text-muted-foreground">{description}</p></div>
                        <ModelPicker config={config} capability={capability} value={config[key]} onChange={(value) => update(key, value)} fullWidth className="h-11 rounded-xl border-border bg-background px-3 shadow-none" placeholder="管理员尚未配置该功能模型" />
                    </div>)}
            </div>
            <p className="mt-2 text-xs leading-5 text-muted-foreground">各项功能的可用模型由管理员统一配置。</p>
            <Link to="/pricing" className="mt-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground" onClick={() => useConfigStore.getState().setConfigDialogOpen(false)}>查看模型价格<ArrowUpRight size={14} /></Link>
        </section>
        <section className="space-y-4" aria-labelledby="creative-preferences">
            <h2 id="creative-preferences" className="text-base font-semibold">个人创作偏好</h2>
            <div>
                <label htmlFor="creative-style" className="text-sm font-medium">个人系统提示词</label>
                <p className="my-2 text-xs leading-5 text-muted-foreground">作为创作风格随新消息发送给创作和画布助手，不改变工具权限或生成确认。请勿填写密钥。</p>
                <Input.TextArea id="creative-style" autoSize={{minRows:3,maxRows:8}} placeholder="例如，偏好自然光和低饱和色调。分镜用表格展示。"
                    value={config.systemPrompt} onChange={event=>update("systemPrompt",event.target.value)}/>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">点选常用参数，当前选中值始终显示。各模型仍使用管理员配置的可用参数。</p>
            {options.map(([key,title,values])=>{
                const choices=Array.from(new Set<string>(values));
                if(choices.length<2)return null;
                const hidden=config[key].split(",").filter(Boolean);
                const visible=choices.filter(value=>!hidden.includes(value));
                return <div key={key} role="group" aria-label={title} className="flex flex-wrap items-center gap-2">
                    <span className="w-24 text-sm">{title}</span>
                    {choices.map(value=>{
                        const enabled=visible.includes(value);
                        const label=value==="auto"?"自动":key==="hiddenImageQuality"?imageQualityOptions.find(item=>item.value===value)?.label:
                            key==="hiddenVideoScale"?videoResolutionLabel(value):value.toUpperCase();
                        return <button type="button" key={value} aria-pressed={enabled} disabled={enabled&&visible.length===1}
                            onClick={()=>update(key,(enabled?[...hidden,value]:hidden.filter(v=>v!==value)).join(","))}
                            className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground transition hover:bg-muted aria-pressed:border-primary/30 aria-pressed:bg-primary/10 aria-pressed:text-foreground">{label||value}</button>;
                    })}
                    {hidden.length>0 && <button type="button" className="text-xs text-muted-foreground underline-offset-4 hover:underline" onClick={()=>update(key,"")}>恢复全部</button>}
                </div>;
            })}
        </section>
        <GenerationDefaults />
        <WorkspacePreferences />
        {cloudSession?.user.admin ? <section className="flex flex-wrap items-center justify-between gap-4 border-t border-border/60 pt-6">
            <div className="flex items-start gap-3">
                <ShieldCheck size={18} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <div><h2 className="text-sm font-medium text-foreground">管理后台</h2><p className="mt-1 text-xs leading-5 text-muted-foreground">集中管理功能模型、图片和视频参数预设、全能助手和用户任务。</p></div>
            </div>
            <Link to="/admin" className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring" onClick={() => useConfigStore.getState().setConfigDialogOpen(false)}>进入管理后台<ArrowUpRight size={15} aria-hidden="true" /></Link>
        </section> : null}
        <StorageUsage/>
        <section><h2 className="mb-4 text-base font-semibold">提示词来源</h2><ConfigPromptSources /></section>
        <p className="text-xs leading-5 text-muted-foreground">分组授权、订阅和余额由 TokenONE 管理。</p>
    </div>;
}
