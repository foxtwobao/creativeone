import type { PriceTier } from "./account-pricing.js";

export type McpGenerationSummary = {
    kind: "image" | "video" | "music";
    model: string;
    modelName: string;
    prompt: string;
    parameters: Record<string, unknown>;
    outputCount: number | null;
    references: { id: string; kind: "image" | "video" | "audio"; mimeType: string; bytes: number; width?: number; height?: number; durationMs?: number }[];
    pricing: { currency: string; status: "available" | "partial" | "unavailable"; tiers: PriceTier[]; note?: string };
};
export type McpGenerationView = {
    operationId: string;
    clientId: string;
    status: "awaiting_confirmation" | "declined" | "submitted";
    snapshotId: string;
    summary: McpGenerationSummary;
    canConfirm: boolean;
    job?: { operationId: string; status: string; outputs: { id: string; name: string; mimeType: string; bytes: number; width?: number; height?: number; durationMs?: number }[]; errorCode?: string };
};
