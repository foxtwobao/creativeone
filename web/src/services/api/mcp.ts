import { cloudApi } from "./cloud";

type Client = { name: string; clientId: string };
type Grant = Client & { id: string; createdAt: string; expiresAt: string };
type Consent = { id: string; proof: string };
const requestPath = (id: string) => "/mcp/requests/" + encodeURIComponent(id);

export const fetchMcpRequest = ({ id, proof }: Consent, signal: AbortSignal) =>
    cloudApi<Client & { redirectUri: string }>(requestPath(id), { signal, headers: { "X-MCP-Request": proof } });

export const decideMcpRequest = ({ id, proof }: Consent, allow: boolean) =>
    cloudApi<{ redirect: string }>(requestPath(id), { method: "POST", headers: { "X-MCP-Request": proof }, body: JSON.stringify({ allow }) });

export const fetchMcpGrants = (signal: AbortSignal) =>
    cloudApi<{ grants: Grant[] }>("/mcp/grants", { signal });

export const revokeMcpGrant = (id: string) =>
    cloudApi<{ ok: true }>("/mcp/grants/" + encodeURIComponent(id), { method: "DELETE" });
