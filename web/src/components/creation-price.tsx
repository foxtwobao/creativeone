import { ChevronDown } from "lucide-react";
import { modelPriceCurrency } from "@/lib/model-pricing";
import type { ModelPrice, ModelPricing } from "../../../shared/account-pricing";
import { ModelPriceTable } from "@/pages/pricing/model-price-table";

function unitSummary(price: ModelPrice) {
    if (price.status === "unavailable") return "暂无报价，可能计费";
    if (price.status === "partial") return "报价不完整";
    const metrics = price.tiers.flatMap(tier => tier.metrics);
    const first = metrics[0];
    if (!first || !price.tiers.every(tier => tier.metrics.length === 1) ||
        !metrics.every(m => m.unit === first.unit && m.unitLabel === first.unitLabel && m.metric === first.metric && m.usageKey === first.usageKey)) {
        return "按用量计费";
    }
    const min = metrics.reduce((value, m) => Number(m.minAmount) < Number(value) ? m.minAmount : value, first.minAmount);
    const max = metrics.reduce((value, m) => Number(m.maxAmount) > Number(value) ? m.maxAmount : value, first.maxAmount);
    return `单价 ${modelPriceCurrency} ${min === max ? min : min + "–" + max} / ${first.unitLabel}`;
}

export function CreationPrice({ pricing, model, count, kind, compact = false }: {
    pricing?: ModelPricing; model: string; count: number; kind: string; compact?: boolean;
}) {
    const price = pricing?.models?.find(p => p.model === model && p.capability === kind);
    if (!count) return <p className="text-xs text-muted-foreground">复用已有任务，不再次请求模型。</p>;
    if (!price || !pricing) return <p className="text-xs text-muted-foreground">暂无报价，本次请求可能计费。</p>;
    const tier = price.tiers[0], metric = tier?.metrics[0];
    const fixed = price.status === "available" && price.tiers.length === 1 && !tier.condition && tier.metrics.length === 1 &&
        (metric.unit === "request" || (kind === "image" && metric.unit === "image"));
    const amount = (value: string) => (Number(value) * count).toLocaleString("zh-CN", { maximumFractionDigits: value.split(".")[1]?.length ?? 0 });
    const estimate = fixed && `预计费用 ${modelPriceCurrency} ${amount(metric.minAmount)}${metric.maxAmount !== metric.minAmount ? "–" + amount(metric.maxAmount) : ""}`;
    const table = <ModelPriceTable model={price} />;
    if (compact) return <details key={model} className="group/price text-xs leading-5">
        <summary className="flex w-fit max-w-full cursor-pointer list-none items-center gap-2 rounded text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            <span className="truncate tabular-nums">{estimate || unitSummary(price)}</span>
            <span className="inline-flex shrink-0 items-center gap-0.5">计费详情<ChevronDown size={13} className="transition-transform group-open/price:rotate-180"/></span>
        </summary>
        <div className="mt-2 space-y-1 rounded-xl border border-border bg-card px-3 py-2">{table}</div>
    </details>;
    return <div className="space-y-1 text-xs leading-5">
        {estimate && <p className="font-medium">{estimate}</p>}
        {table}
    </div>;
}
