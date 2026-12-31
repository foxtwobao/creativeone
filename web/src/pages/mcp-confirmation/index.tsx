import { Alert, App, Button, Card, Descriptions, Image, Spin, Tag, Typography } from "antd";
import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import type { McpGenerationView } from "../../../../shared/cloud-mcp";
import { cloudApi } from "@/services/api/cloud";

const priceAmount = (amount: string) => {
    const [integer, fraction] = amount.split(".");
    const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return fraction ? `${grouped}.${fraction}` : grouped;
};

export default function McpConfirmationPage() {
    const { operationId = "" } = useParams();
    const { message } = App.useApp();
    const [view, setView] = useState<McpGenerationView>();
    const [loading, setLoading] = useState(true);
    const [submitting, setSubmitting] = useState(false);
    const load = useCallback(async () => {
        setLoading(true);
        try { setView(await cloudApi<McpGenerationView>(`/mcp/confirm/${operationId}`)); }
        catch (error) { message.error(error instanceof Error ? error.message : "读取确认请求失败"); }
        finally { setLoading(false); }
    }, [message, operationId]);
    useEffect(() => { void load(); }, [load]);
    const decide = async (decision: "confirm" | "decline") => {
        if (!view) return;
        setSubmitting(true);
        try {
            const updated = await cloudApi<McpGenerationView>(`/mcp/confirm/${operationId}/decision`, {
                method: "POST",
                body: JSON.stringify({ decision, snapshotId: view.snapshotId }),
            });
            setView(updated);
            if (updated.snapshotId !== view.snapshotId) message.warning("当前模型、价格或参数已变化，请核对更新后的摘要再确认");
            else if (decision === "confirm") message.success(updated.job ? "创作任务已提交" : "确认结果已保存");
            else message.info("已取消这次生成");
        } catch (error) { message.error(error instanceof Error ? error.message : "保存确认结果失败"); }
        finally { setSubmitting(false); }
    };
    if (loading && !view) return <main className="mx-auto flex min-h-[60vh] max-w-3xl items-center justify-center p-8"><Spin /></main>;
    if (!view) return <main className="mx-auto max-w-3xl p-6"><Alert type="error" message="确认请求不可用" description="请求可能已过期、已处理，或当前账号无法访问。" /></main>;
    const { summary } = view;
    const price = summary.pricing;
    return <main className="mx-auto w-full max-w-3xl overflow-y-auto px-5 py-8 sm:px-8">
        <Typography.Title level={2}>确认创作</Typography.Title>
        <Typography.Paragraph type="secondary">请检查账号、提示词、参数、参考素材和当前报价。确认后会创建一次模型任务。</Typography.Paragraph>
        {view.status !== "awaiting_confirmation" && <Alert className="mb-5" type={view.status === "submitted" ? "success" : "info"} message={view.status === "submitted" ? "这次请求已提交" : "这次请求已取消"} description={view.job ? `任务状态：${view.job.status}` : undefined} />}
        <Card size="small" className="mb-4">
            <Descriptions column={1} size="small" bordered>
                <Descriptions.Item label="内容类型">{summary.kind === "image" ? "图片" : summary.kind === "video" ? "视频" : "音乐"}</Descriptions.Item>
                <Descriptions.Item label="模型">{summary.modelName}</Descriptions.Item>
                <Descriptions.Item label="提示词"><pre className="m-0 whitespace-pre-wrap break-words font-sans">{summary.prompt}</pre></Descriptions.Item>
                <Descriptions.Item label="参数"><pre className="m-0 whitespace-pre-wrap break-all font-sans">{Object.keys(summary.parameters).length ? JSON.stringify(summary.parameters, null, 2) : "模型默认参数"}</pre></Descriptions.Item>
                <Descriptions.Item label="作品数量">{summary.outputCount ?? "按模型返回结果"}</Descriptions.Item>
                <Descriptions.Item label="参考素材">{summary.references.length ? <div className="flex flex-wrap gap-3">{summary.references.map(file => <div key={file.id} className="max-w-44">
                    {file.kind === "image" ? <Image width={144} src={`/api/mcp/confirm/${operationId}/references/${file.id}`} alt={file.mimeType} /> :
                        file.kind === "video" ? <video className="max-h-36 w-44" preload="none" controls src={`/api/mcp/confirm/${operationId}/references/${file.id}`} /> :
                            <audio className="w-44" preload="none" controls src={`/api/mcp/confirm/${operationId}/references/${file.id}`} />}
                    <div className="mt-1 text-xs text-muted-foreground">{file.mimeType} · {Math.ceil(file.bytes / 1024)} KB</div>
                </div>)}</div> : "无"}</Descriptions.Item>
                <Descriptions.Item label="价格状态"><Tag color={price.status === "available" ? "green" : price.status === "partial" ? "orange" : "default"}>{price.status === "available" ? "当前报价" : price.status === "partial" ? "报价不完整" : "暂无可验证报价"}</Tag>
                    {price.note ? <div className="mt-1 text-xs text-muted-foreground">{price.note}</div> : null}
                    {price.tiers.length ? <div className="mt-2 space-y-2">{price.tiers.map((tier, index) => <div key={`${tier.condition}:${index}`}>
                        {tier.condition && <div className="text-xs text-muted-foreground">{tier.condition}</div>}
                        {tier.metrics.map(metric => <div key={`${metric.metric}:${metric.usageKey || ""}:${metric.label}`} className="text-sm">{metric.label}：{price.currency} {priceAmount(metric.minAmount)}{metric.maxAmount !== metric.minAmount ? `–${priceAmount(metric.maxAmount)}` : ""} / {metric.unitLabel}</div>)}
                    </div>)}</div> : <div className="mt-1 text-sm">没有可验证的费用金额，本次请求仍可能产生费用。</div>}
                </Descriptions.Item>
            </Descriptions>
        </Card>
        <Alert className="mb-5" type="warning" showIcon message="确认会发起一次真实创作请求，并可能从你的模型服务余额扣费。" />
        {view.job?.outputs.length ? <div className="mb-4 flex flex-wrap gap-3">{view.job.outputs.map(file =>
            <a key={file.id} href={`/api/mcp/confirm/${operationId}/outputs/${file.id}`} download={file.name}>{file.name}</a>)}</div> : null}
        {view.status === "awaiting_confirmation" && <>
            <Button type="primary" disabled={!view.canConfirm} loading={submitting} onClick={() => void decide("confirm")}>确认并生成</Button>
            <Button className="ml-3" disabled={submitting} onClick={() => void decide("decline")}>取消</Button>
        </>}
        {view.status === "submitted" && <Button disabled={submitting} onClick={() => void load()}>刷新任务状态</Button>}
    </main>;
}
