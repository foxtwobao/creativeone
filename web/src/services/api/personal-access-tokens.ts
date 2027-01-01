import { cloudApi } from "./cloud";

type PersonalAccessToken = { id: string; name: string; createdAt: string; lastUsedAt: string | null; setupExpiresAt: string | null };
const path = "/personal-access-tokens";

export const fetchPersonalAccessTokens = (signal: AbortSignal) =>
    cloudApi<{ tokens: PersonalAccessToken[] }>(path, { signal });

export const createPersonalAccessToken = (name: string) =>
    cloudApi<{ token: PersonalAccessToken; secret: string }>(path, { method: "POST", body: JSON.stringify({ name }) });

export const createMcpSetup = (name: string) =>
    cloudApi<{ token: PersonalAccessToken; code: string }>(`${path}/setup`, { method: "POST", body: JSON.stringify({ name }) });

export const revokePersonalAccessToken = (id: string) =>
    cloudApi<{ ok: true }>(`${path}/${encodeURIComponent(id)}`, { method: "DELETE" });
