export const agentSettingsDefaults={
    enabled:false,globalConcurrency:2,accountConcurrency:1,inputCharacters:120000,
    decisionBudget:24,modelRetries:5,contextTokens:448000,reserveTokens:64000,recentContextTokens:64000,summaryTokens:16000,outputTokens:null,
    nodeBatch:50,mediaBatch:8,requestTimeoutMs:600000,scanIntervalMs:5000,pollIntervalMs:3000,
};
export type AgentSettings=Omit<typeof agentSettingsDefaults,"outputTokens">&{outputTokens:number|null};
export type AgentSettingsRecord=AgentSettings&{revision:number};
export type ModelContext={maxContextTokens?:number;recommendedContextTokens?:number;maxOutputTokens?:number};
export type ModelCapabilities=ModelContext & {agentEnabled:boolean;imageInput:boolean};
export function contextRange(settings:Pick<AgentSettings,"contextTokens"|"reserveTokens"|"summaryTokens"|"recentContextTokens">,model:ModelContext={}){
    const reserve=settings.reserveTokens;
    const minimum=settings.recentContextTokens+settings.summaryTokens+reserve+1;
    const window=settings.contextTokens+reserve;
    const maximum=model.maxContextTokens??window;
    const recommended=model.recommendedContextTokens??Math.min(window,maximum);
    return {minimum,maximum,recommended,reserve};
}
