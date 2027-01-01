import { cloudApi, cloudResponse } from "./cloud";
import type { Asset } from "@/stores/use-asset-store";

type AssetInput = Omit<Asset, "id" | "createdAt" | "updatedAt">;
export const fetchAssets = () => cloudApi<{ assets: Asset[] }>("/assets");
export const createAsset = (asset: AssetInput) => cloudApi<{ asset: Asset }>("/assets", { method: "POST", body: JSON.stringify(asset) });
export const patchAsset = (id: string, patch: Partial<AssetInput>) => cloudApi<{ asset: Asset }>(`/assets/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) });
export const deleteAsset = (id: string) => cloudApi<void>(`/assets/${encodeURIComponent(id)}`, { method: "DELETE" });

export type UploadSource = "画布上传" | "视频截帧" | "参考素材" | "导入";
export function archiveUpload(file: Blob, source: UploadSource, title: string, folder?: string) {
    const body = new FormData();
    body.append("file", file);
    body.append("source", source);
    body.append("title", title);
    if (folder && folder !== "unfiled") body.append("folder", folder);
    return cloudApi<{ asset: Exclude<Asset, {kind:"text"}>; reused: boolean; referenceId: string }>("/files/archive", {method:"POST",body});
}

export async function exportSelectedWorks(works:string[]) {
    const response = await cloudResponse("/works/export",{method:"POST",body:JSON.stringify({works})});
    return response.blob();
}
