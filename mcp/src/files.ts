import { openAsBlob } from "node:fs";
import { lstat, mkdir, open, realpath, unlink } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileTypeFromBlob } from "file-type";
import { extensions } from "mime-types";
import { UserError } from "./auth.js";

async function localPath(root: string, path: string, createParents: boolean) {
    if (!isAbsolute(root) || !path.trim() || path.split(/[\\/]/).includes("..") || /[\\/]\.?$/.test(path)) throw new UserError("请指定工作目录内的文件");
    let directory = await realpath(root);
    const absolute = resolve(root, path);
    const local = relative(absolute.startsWith(directory + sep) ? directory : root, absolute);
    const parts = local.split(sep);
    if (isAbsolute(local) || parts.some(part => !part || part.startsWith(".") || /[\\:\0]/.test(part))) throw new UserError("无法访问隐藏文件或工作目录外的路径");
    const name = parts.pop()!;
    // 逐级检查，避免递归创建目录时先跟随中间的符号链接。
    for (const part of parts) {
        directory = join(directory, part);
        if (createParents) await mkdir(directory, { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
        if (!(await lstat(directory)).isDirectory()) throw new UserError("目录路径不能包含符号链接或普通文件");
    }
    return join(directory, name);
}

export async function openReference(root: string, path: string, limits: { maxReferenceImageBytes: number; maxReferenceMediaBytes: number }) {
    const file = await localPath(root, path, false);
    const initial = await lstat(file, { bigint: true });
    if (!initial.isFile()) throw new UserError("仅可上传普通文件");
    const body = await openAsBlob(file);
    if (!(body.size <= limits.maxReferenceMediaBytes)) throw new UserError("参考素材超过服务端大小限制");
    const mimeType = (await fileTypeFromBlob(body).catch(() => undefined))?.mime;
    if (!mimeType || !/^(image|video|audio)\//.test(mimeType)) throw new UserError("仅可上传图片、视频或音频");
    if (mimeType.startsWith("image/") && !(body.size <= limits.maxReferenceImageBytes)) throw new UserError("参考图片超过服务端大小限制");
    async function verify() {
        const current = await lstat(await localPath(root, path, false), { bigint: true });
        if (!current.isFile() || current.dev !== initial.dev || current.ino !== initial.ino || current.ctimeNs !== initial.ctimeNs)
            throw new UserError("确认期间素材发生变化，未上传。请重新选择文件");
    }
    return { body: body.slice(0, body.size, mimeType), mimeType, path: file, verify };
}

// 仅允许媒体文件后缀，避免脚本、配置文件和可执行的 SVG。优先选择常用扩展名。
const mediaExtensions = "jpg jpeg png apng webp avif heic heif gif bmp tif tiff mp4 mov webm mkv m4v mp3 wav m4a flac ogg aac opus aiff aif".split(" ");

export async function saveOutput(root: string, path: string, response: Response) {
    try {
        if (response.status !== 200 || !response.body) throw new UserError("没有可下载的作品");
        const mimeType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() || "";
        const allowed = extensions[mimeType] ?? extensions[mimeType.replace(/^audio\//, "audio/x-")];
        const suffixes = mediaExtensions.filter(ext => allowed?.includes(ext));
        const suffix = extname(path).slice(1).toLowerCase();
        if (!/^(image|video|audio)\//.test(mimeType) || !suffixes.length || suffix && !suffixes.includes(suffix)) throw new UserError("请使用匹配作品格式的媒体扩展名，或省略扩展名");
        const file = await localPath(root, path, true);
        const target = suffix ? file : `${file}.${suffixes[0]}`;
        const handle = await open(target, "wx", 0o600);
        try {
            const stream = handle.createWriteStream();
            await pipeline(response.body, stream);
            if (!stream.bytesWritten) throw new UserError("作品文件为空");
            return { path: target, mimeType, bytes: stream.bytesWritten };
        } catch (error) {
            await unlink(target);
            throw error;
        }
    } finally {
        if (!response.bodyUsed) await response.body?.cancel().catch(() => {});
    }
}
