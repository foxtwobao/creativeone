import type { AudioSubmission } from "@/services/api/audio";
import type { CreationOptions } from "./use-creation-config";
import type { CreationContext } from "@/services/api/creation-sessions";
import { useState, type ReactNode } from "react";
import { defaultMusicInput, type SpeechInput } from "../../../../shared/audio";
import type { AgentAttachment } from "@/services/api/server-agent";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import type { imageHistory, ImageEdit } from "./creation-turns";

export function useCreationFields() {
    return {
        options: useState<CreationOptions>({}),
        prompt: useState(""),
        audioPrompt: useState(""),
        audioTaskId: useState<string>(),
        audioPending: useState<AudioSubmission | null>(null),
        speech: useState<SpeechInput>(),
        music: useState(() => ({ ...defaultMusicInput })),
        title: useState(""),
        attachments: useState<AgentAttachment[]>([]),
        agentModel: useState(""),
        images: useState<ReferenceImage[]>([]),
        followImage: useState(true),
        videos: useState<ReferenceVideo[]>([]),
        audios: useState<ReferenceAudio[]>([]),
    };
}

export type CreationFields = ReturnType<typeof useCreationFields>;
export type MediaControls = {
    kind: "image" | "video" | "audio";
    model: string;
    count: number;
    summary: string;
    settings: ReactNode;
    notice?: ReactNode;
    imageEdit?: ImageEdit;
    disabled: boolean;
    busy: boolean;
    generate: (context: CreationContext) => Promise<void>;
    unconfirmed?: boolean;
    lockedTasks?: ReactNode;
    canUpload?: { image: boolean; video: boolean; audio: boolean };
};
export type HomeEntry = CreationFields & { imageHistory: ReturnType<typeof imageHistory>; render: (controls: MediaControls) => ReactNode };

// Reindex mentions from the original order in one pass, including two-digit labels.
export function removeReferenceMention(text: string, index: number, labels: string[]) {
    return text.replace(/@(?:图片|Image )\d+/g, token => {
        const previous = labels.indexOf(token.slice(1));
        return previous === index ? "" : previous > index ? "@" + labels[previous - 1] : token;
    });
}
