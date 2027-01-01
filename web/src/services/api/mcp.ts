import { cloudApi } from "./cloud";

type Client = { name: string; clientId: string };
type Grant = Client & { id: string; createdAt: string; expiresAt: string };
const requestPath = (id: string) => "/mcp/requests/" + encodeURIComponent(id);

export const fetchMcpRequest = (id: string, signal: AbortSignal) =>
    cloudApi<Client & { redirectUri: string }>(requestPath(id), { signal });

export const decideMcpRequest = (id: string, allow: boolean) =>
    cloudApi<{ redirect: string }>(requestPath(id), { method: "POST", body: JSON.stringify({ allow }) });

export const fetchMcpGrants = (signal: AbortSignal) =>
    cloudApi<{ grants: Grant[] }>("/mcp/grants", { signal });

export const revokeMcpGrant = (id: string) =>
    cloudApi<{ ok: true }>("/mcp/grants/" + encodeURIComponent(id), { method: "DELETE" });
