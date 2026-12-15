import { useImagePresetsStore } from "@/stores/use-image-presets-store";
import { useVideoPresetsStore } from "@/stores/use-video-presets-store";
import { refreshModelConfiguration } from "@/stores/use-config-store";
import { useEffect, useState } from "react";
import { Alert, App, Button, Checkbox, Form, Input, InputNumber, Modal, Select, Switch, Table, Tag } from "antd";
import { useServerAgentStore } from "@/stores/canvas/use-server-agent-store";
import type { ModelCapabilities } from "../../../../../shared/agent-settings";
import { cloudApi, cloudSession } from "@/services/api/cloud";
import { imageModelTypes, imageModelTypeLabels, type ImageModelType } from "../../../../../shared/image-models";
import { videoCallTypes, videoCallTypeLabels, type VideoCallType } from "../../../../../shared/video-models";

import { audioModelTypes, audioModelTypeLabels, type AudioModelType } from "../../../../../shared/audio";

type Channel = { id?: string; capability: string; models: string[]; image_types: Record<string, ImageModelType>; image_presets: Record<string, string>; video_types: Record<string, VideoCallType>; video_presets: Record<string, string>; audio_types: Record<string, AudioModelType>; model_descriptions: Record<string, string>; model_capabilities:Record<string,ModelCapabilities>;default_model: string; enabled: boolean };
type Group = { id: string; name: string; status: string; is_default: boolean };
const capabilities = [{ value: "image", label: "图片生成 / 编辑" }, { value: "text", label: "聊天 / 文本生成" }, { value: "video", label: "视频生成" }, { value: "audio", label: "音频生成" }];

export default function ChannelsPage() {
    const { message } = App.useApp();
    const { presets, error: presetsError, load: loadPresets } = useVideoPresetsStore();
    const { presets: imagePresets, error: imagePresetsError, load: loadImagePresets } = useImagePresetsStore();
    const imageParameterPresets = Object.fromEntries(imagePresets.map(preset => [preset.id, preset]));
    const videoParameterPresets = Object.fromEntries(presets.map(preset => [preset.id, preset]));
    const [channels, setChannels] = useState<Channel[]>([]);
    const [groups, setGroups] = useState<Group[]>([]);
    const [models, setModels] = useState<string[]>([]);
    const [modelsLoading, setModelsLoading] = useState(false);
    const [modelsError, setModelsError] = useState("");
    const [editing, setEditing] = useState<string | null>(null);
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    const [loading, setLoading] = useState(true);
    const [form] = Form.useForm();
    const selectedModels: string[] = Form.useWatch("models", form) || [];
    const imageTypes: Record<string, ImageModelType> = Form.useWatch("image_types", form) || {};
    const videoTypes: Record<string, VideoCallType> = Form.useWatch("video_types", form) || {};
    const modelCapabilities: Record<string, ModelCapabilities> | undefined = Form.useWatch("model_capabilities", form);
    const agentEnabledCount = selectedModels.filter((model) => modelCapabilities?.[model]?.agentEnabled).length;
    const load = async () => {
        setLoading(true);
        try {
            const [c, g] = await Promise.all([cloudApi<{ channels: Channel[] }>("/admin/channels"), cloudApi<{ groups: Group[] }>("/admin/groups"), loadPresets(), loadImagePresets()]);
            setChannels(c.channels); setGroups(g.groups); setError("");
        } catch (error) { setError(error instanceof Error ? error.message : "加载失败"); }
        finally { setLoading(false); }
    };
    useEffect(() => { if (cloudSession?.user.admin) void load(); }, []);
    if (!cloudSession?.user.admin) return <div className="p-6"><Alert type="error" title="只有管理员可以配置功能模型" /></div>;
    const loadModels = async (notify = false) => {
        setModelsLoading(true); setModelsError(""); setModels([]);
        try {
            const { models } = await cloudApi<{ models: string[] }>("/admin/models");
            setModels(models);
            if (notify) message.success(`已刷新 ${models.length} 个候选模型，请在「允许的模型」下拉框中搜索添加`);
        }
        catch (error) { setModelsError(error instanceof Error ? error.message : "模型列表加载失败"); }
        finally { setModelsLoading(false); }
    };
    const edit = (channel: Channel) => {
        setEditing(channel.capability);
        form.resetFields();
        form.setFieldsValue({ models: channel.models, image_types: channel.image_types, image_presets: channel.image_presets, audio_types: channel.audio_types, video_types: channel.video_types, video_presets: channel.video_presets, model_descriptions: channel.model_descriptions, model_capabilities:channel.model_capabilities,default_model: channel.default_model, enabled: channel.enabled });
        if (!modelsLoading) void loadModels();
    };
    const save = async () => {
        const values = await form.validateFields().catch(() => null);
        if (!values) return;
        setSaving(true);
        try {
            const models = [...new Set<string>(values.models.map((model: string) => model.trim()).filter(Boolean))];
            const image_types = editing === "image" ? Object.fromEntries(models.map((model) => [model, values.image_types[model]])) : {};
            const image_presets = editing === "image" ? Object.fromEntries(models.map(model => [model, values.image_presets[model]])) : {};
            const video_types = editing === "video" ? Object.fromEntries(models.map((model) => [model, values.video_types[model]])) : {};
            const video_presets = editing === "video" ? Object.fromEntries(models.map(model => [model, values.video_presets[model]])) : {};
            const audio_types = editing === "audio" ? Object.fromEntries(models.map((model) => [model, values.audio_types[model]])) : {};
            const model_capabilities=Object.fromEntries(models.map(model=>{
                const flags=values.model_capabilities?.[model];
                return [model,{agentEnabled:Boolean(flags?.agentEnabled),imageInput:editing==="text"&&Boolean(flags?.imageInput),
                    ...editing==="text" && {maxContextTokens:flags?.maxContextTokens??undefined,recommendedContextTokens:flags?.recommendedContextTokens??undefined,maxOutputTokens:flags?.maxOutputTokens??undefined}}];
            }));
            const model_descriptions = Object.fromEntries(models.filter((model) => values.model_descriptions?.[model]?.trim()).map((model) => [model, values.model_descriptions[model].trim()]));
            await cloudApi(`/admin/channels/${editing}`, { method: "PUT", body: JSON.stringify({ ...values, models, image_types, image_presets, video_types, video_presets, audio_types, model_descriptions,model_capabilities }) });
            setEditing(null); await load(); await refreshModelConfiguration(); void useServerAgentStore.getState().loadConfig().catch(()=>message.warning("配置已保存，请刷新页面更新助手入口。"));message.success("配置已保存，其他已打开页面请刷新");
        } catch (error) { message.error(error instanceof Error ? error.message : "保存失败"); }
        finally { setSaving(false); }
    };
    const rows = capabilities.map(({ value }) => channels.find((channel) => channel.capability === value) || { capability: value, models: [], image_types: {}, image_presets: {}, video_types: {}, video_presets: {}, audio_types: {}, model_descriptions: {}, model_capabilities:{},default_model: "", enabled: false });
    return <main className="h-full overflow-auto bg-background p-6"><div className="mx-auto max-w-5xl space-y-5">
        <h1 className="text-xl font-semibold">功能模型配置</h1>
        {imagePresetsError ? <Alert type="error" title={imagePresetsError} action={<Button onClick={() => void loadImagePresets()}>重试加载图片预设</Button>} /> : null}
        {presetsError ? <Alert type="error" title={presetsError} action={<Button onClick={() => void loadPresets()}>重试加载预设</Button>} /> : null}
        <p className="text-sm text-muted-foreground">按功能维护可用模型、默认模型和启用状态；所有功能使用 Reseller 管理的应用默认分组。</p>
        <p className="text-sm text-muted-foreground">应用当前分组：{groups.map((group) => `${group.name} (${group.id})${group.is_default ? " · 默认" : ""}${group.status !== "active" ? " · 不可用" : ""}`).join("、") || "暂无"}；分组配置请在 Reseller 管理后台调整。</p>
        {error ? <Alert type="error" title={error} action={<Button onClick={() => void load()}>重试</Button>} /> : null}
        <Table<Channel> rowKey="capability" dataSource={rows} loading={loading} pagination={false} scroll={{ x: true }} columns={[
            { title: "功能", dataIndex: "capability", render: (value) => capabilities.find((item) => item.value === value)?.label },
            { title: "模型", dataIndex: "models", render: (models: string[], channel) => models.length ? <div className="space-y-1">{models.map((model) => <div key={model} className="flex flex-wrap items-center gap-2"><span>{model}</span>{channel.capability === "image" ? <><Tag>{imageModelTypeLabels[channel.image_types[model]] || "未配置类型"}</Tag><Tag>{imageParameterPresets[channel.image_presets?.[model]]?.label || "未配置参数预设"}</Tag></> : channel.capability === "video" ? <><Tag>{videoCallTypeLabels[channel.video_types?.[model]] || "未配置类型"}</Tag><Tag>{videoParameterPresets[channel.video_presets?.[model]]?.label || "未配置参数预设"}</Tag></> : channel.capability === "audio" ? <Tag>{audioModelTypeLabels[channel.audio_types?.[model]] || "未配置类型"}</Tag> : null}</div>)}</div> : "尚未配置" },
            { title: "默认模型", dataIndex: "default_model", render: (value) => value || "—" },
            { title: "状态", render: (_, channel) => <Tag>{channel.enabled ? "启用" : "停用"}</Tag> },
            { title: "操作", render: (_, channel) => <Button type="link" disabled={Boolean(error)} onClick={() => edit(channel)}>编辑</Button> },
        ]} />
        <Modal title={`${capabilities.find((item) => item.value === editing)?.label || "功能"} · 模型配置`} open={Boolean(editing)} onCancel={() => setEditing(null)} onOk={() => void save()} confirmLoading={saving} destroyOnHidden>
            <Form form={form} layout="vertical" onValuesChange={(changed, values) => {
                if (changed.models && !values.models.includes(values.default_model)) form.setFieldValue("default_model", values.models[0] || "");
            }}>
                <Form.Item name="models" label="允许的模型" normalize={(values: string[]) => [...new Set(values.map((value) => value.trim()).filter(Boolean))]} dependencies={["enabled"]} rules={[({ getFieldValue }) => ({ validator: (_, value) => !getFieldValue("enabled") || value?.length ? Promise.resolve() : Promise.reject(new Error("启用时请至少配置一个模型")) })]} extra="可搜索选择，也可输入模型 ID 后按回车；支持逗号或换行粘贴。列表不区分功能，请按当前功能选择。">
                    <Select mode="tags" showSearch allowClear loading={modelsLoading} tokenSeparators={[",", "，", "\n", "\r"]} options={models.map((model) => ({ value: model, label: model }))} placeholder="搜索模型或输入模型 ID" notFoundContent={modelsLoading ? "正在加载模型…" : "暂无匹配模型，可手动输入"} />
                </Form.Item>
                <div className="mb-4 space-y-2">
                    {modelsError ? <Alert type="warning" title={modelsError} description="仍可手动输入模型 ID，已选模型会保留。" /> : null}
                    <Button type="link" className="!px-0" loading={modelsLoading} onClick={() => void loadModels(true)}>刷新模型列表</Button>
                    <span className="ml-2 text-xs text-muted-foreground">刷新仅更新候选列表，不会自动添加到允许的模型</span>
                </div>
                {selectedModels.length ? <div className="mb-4 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <Checkbox checked={agentEnabledCount === selectedModels.length} indeterminate={agentEnabledCount > 0 && agentEnabledCount < selectedModels.length} disabled={saving} onChange={({ target: { checked } }) => selectedModels.forEach((model) => form.setFieldValue(["model_capabilities", model, "agentEnabled"], checked))}>全部允许全能助手调用</Checkbox>
                        <span className="text-xs text-muted-foreground">已允许 {agentEnabledCount} / {selectedModels.length}</span>
                    </div>
                    <p className="text-xs text-muted-foreground">批量操作当前功能已配置的模型，点击「确定」后保存。</p>
                    <p className="text-xs text-muted-foreground">创作页按调用类型分类。描述可选，仅用于帮助选择模型。</p>
                    {selectedModels.map((model) => <div key={model}>
                        <p className="mb-2 break-all text-sm font-medium">{model}</p>
                        {editing === "image" || editing === "video" || editing === "audio" ? <Form.Item name={[editing === "image" ? "image_types" : editing === "audio" ? "audio_types" : "video_types", model]} label="调用类型" rules={[{ required: true, message: "请选择调用类型" }]}>
                        <Select aria-label={`${model} 的调用类型`} options={editing === "image" ? imageModelTypes.map((value) => ({ value, label: imageModelTypeLabels[value] })) : editing === "audio" ? audioModelTypes.map((value) => ({ value, label: audioModelTypeLabels[value] })) : videoCallTypes.map((value) => ({ value, label: videoCallTypeLabels[value] }))} />
                        </Form.Item> : null}
                        {editing === "image" ? <Form.Item name={["image_presets", model]} label="参数预设" rules={[{ required: true, message: "请选择参数预设" }, { validator: (_, value) => !value || imageParameterPresets[value]?.callType === imageTypes[model] ? Promise.resolve() : Promise.reject(new Error("参数预设与调用类型不匹配，请重新选择")) }]} extra="完整控制图片参数、尺寸映射与素材限制；不会替换模型 ID。">
                            <Select aria-label={`${model} 的图片参数预设`} showSearch optionFilterProp="label" options={imagePresets.filter(p => p.callType === imageTypes[model]).map(p => ({ value: p.id, label: p.label }))} />
                        </Form.Item> : null}
                        {editing === "video" ? <Form.Item name={["video_presets", model]} label="参数预设" rules={[{ required: true, message: "请选择参数预设" }, { validator: (_, value) => !value || videoParameterPresets[value]?.callType === videoTypes[model] ? Promise.resolve() : Promise.reject(new Error("参数预设与调用类型不匹配，请重新选择")) }]} extra="控制允许的参数值、默认值和界面规则；不会替换模型 ID。">
                            <Select aria-label={`${model} 的参数预设`} showSearch optionFilterProp="label" options={Object.entries(videoParameterPresets).filter(([, preset]) => preset.callType === videoTypes[model]).map(([value, preset]) => ({ value, label: preset.label }))} />
                        </Form.Item> : null}
                        <Form.Item name={["model_capabilities",model,"agentEnabled"]} label="允许全能助手调用" valuePropName="checked" extra={editing==="text"?"仅在已验证支持 Responses 原生工具调用后开启，同时用于独立文本任务。":"仅在已验收该模型生成链路后开启；每批仍须用户确认。"}><Switch aria-label={`${model} 允许全能助手调用`}/></Form.Item>
                        {editing==="text"?<Form.Item name={["model_capabilities",model,"imageInput"]} label="支持图片理解" valuePropName="checked" extra="仅在已验证图片输入后开启，与图片生成模型无关。"><Switch aria-label={`${model} 支持图片理解`}/></Form.Item>:null}
                        {editing==="text" && <div className="col-span-full">
                            <div className="mb-2 text-xs text-muted-foreground">助手上下文 · 单位为 token。按已验证的模型能力填写，留空跟随全局配置。</div>
                            <div className="grid gap-x-3 sm:grid-cols-3">
                                {([["maxContextTokens","最大窗口"],["recommendedContextTokens","推荐窗口"],["maxOutputTokens","最大输出"]] as const).map(([key,label])=>
                                    <Form.Item key={key} name={["model_capabilities",model,key]} label={label}>
                                        <InputNumber aria-label={model+" "+label} min={1} precision={0} className="!w-full" placeholder="跟随全局"/>
                                    </Form.Item>)}
                            </div>
                        </div>}
                        <Form.Item name={["model_descriptions", model]} label="描述（可选）"><Input.TextArea aria-label={`${model} 的描述`} autoSize placeholder="填写希望在模型列表中展示的说明" /></Form.Item>
                    </div>)}
                </div> : null}
                <Form.Item name="default_model" label="默认模型" dependencies={["models"]} rules={[({ getFieldValue }) => ({ validator: (_, value) => {
                    const models: string[] = getFieldValue("models") || [];
                    return models.length ? models.includes(value) ? Promise.resolve() : Promise.reject(new Error("请选择已配置的模型")) : Promise.resolve();
                } })]}><Select options={selectedModels.map((model) => ({ value: model, label: model }))} placeholder="从已选模型中指定" disabled={!selectedModels.length} /></Form.Item>
                <Form.Item name="enabled" label="启用" valuePropName="checked"><Switch /></Form.Item>
            </Form>
        </Modal>
    </div></main>;
}
