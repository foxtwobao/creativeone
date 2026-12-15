import { cloudApi, cloudSession } from "./cloud";
import type { AccountBalance, ModelPricing } from "../../../../shared/account-pricing";

export const fetchAccountBalance = (signal: AbortSignal) => cloudApi<AccountBalance>("/account/balance", { signal });
export const fetchModelPricing = (signal: AbortSignal) => cloudApi<ModelPricing>("/model-pricing", { signal });

export const modelPricingQuery = () => ({
    queryKey: ["model-pricing", cloudSession?.user.id],
    queryFn: ({ signal }: { signal: AbortSignal }) => fetchModelPricing(signal),
});
