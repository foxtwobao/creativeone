import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { lookup } from "node:dns/promises";
import { Agent, request } from "undici";
import ipaddr from "ipaddr.js";
import { OAuthClientInformationFullSchema, type OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { InvalidClientMetadataError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import { z } from "zod";
import { env } from "./config.js";
import { db } from "./db.js";

export function validCallback(value: string) {
    const url = URL.parse(value);
    return url && !url.username && !url.password && !value.includes("#") && !/[\\\s]/.test(value) &&
        (url.protocol === "https:" || url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
}

function publicClient(info: OAuthClientInformationFull): OAuthClientInformationFull {
    if (!info.redirect_uris.length || !info.redirect_uris.every(validCallback) ||
        (info.token_endpoint_auth_method && info.token_endpoint_auth_method !== "none"))
        throw new InvalidClientMetadataError("Expected public client with HTTPS or loopback callbacks");
    return {
        client_id: info.client_id, client_name: info.client_name?.trim() || info.client_id, redirect_uris: info.redirect_uris,
        token_endpoint_auth_method: "none", response_types: ["code"], grant_types: ["authorization_code", "refresh_token"],
    };
}

// Resolve once inside connect. Never follow redirects or connect to a private or special-use address.
async function metadataDocument(id: string) {
    const url = URL.parse(id);
    if (!url || url.protocol !== "https:" || url.pathname === "/" || url.port || url.username || url.password ||
        url.hash || url.href !== id || isIP(url.hostname) || url.hostname.startsWith("[")) return;
    const agent = new Agent({
        maxResponseSize: 64 * 1024,
        connect: { autoSelectFamily: false, lookup(host, _options, done) {
            lookup(host, { all: true, order: "ipv4first" }).then(addresses => {
                if (!addresses.length || addresses.some(a => ipaddr.parse(a.address).range() !== "unicast")) throw new Error("Unsafe destination");
                done(null, addresses[0].address, addresses[0].family);
            }).catch(error => done(error, "", 0));
        } },
    });
    try {
        const { body, statusCode, headers } = await request(url, {
            dispatcher: agent, signal: AbortSignal.timeout(5000), headers: { accept: "application/json" },
        });
        if (statusCode !== 200 || !/^application\/json(?:;|$)/i.test(String(headers["content-type"]))) {
            body.destroy();
            return;
        }
        const info = OAuthClientInformationFullSchema.parse(await body.json());
        if (info.client_id === id && info.client_name?.trim() && !info.client_secret) return publicClient(info);
    } catch { return; }
    finally { await agent.destroy(); }
}

export function clientStore(origin: string): OAuthRegisteredClientsStore {
    return {
        async getClient(id) {
            if (!z.uuid().safeParse(id).success) return env.MCP_CLIENT_METADATA_ENABLED ? metadataDocument(id) : undefined;
            return (await db.query("SELECT metadata FROM mcp_clients WHERE id=$1 AND origin=$2", [id, origin])).rows[0]?.metadata;
        },
        async registerClient(info) {
            const client = publicClient({ ...info, client_id: randomUUID() });
            await db.query("INSERT INTO mcp_clients(id,origin,metadata) VALUES($1,$2,$3)", [client.client_id, origin, client]);
            return client;
        },
    };
}
