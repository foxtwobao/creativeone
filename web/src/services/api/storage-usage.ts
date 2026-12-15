import { cloudApi } from "./cloud";

export type StoredMedia = {key:string;url:string;mimeType:string;bytes:number;locations:Array<{kind:string;title:string;to:string}>};
export const fetchStorageUsage=(signal:AbortSignal)=>cloudApi<{files:StoredMedia[]}>("/storage-usage",{signal});
