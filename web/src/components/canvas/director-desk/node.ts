import type { Scene } from "./lib/desk-messages";

export { DIRECTOR_NODE } from "../../../../../shared/director";
export type DirectorScene = Scene & { files: Array<{ key: string; storageKey: string }> };
