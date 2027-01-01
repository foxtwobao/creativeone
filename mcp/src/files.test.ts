import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openReference, saveOutput } from "./files.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6swAAAABJRU5ErkJggg==", "base64");
const limits = { maxReferenceImageBytes: png.length, maxReferenceMediaBytes: png.length };
const image = () => new Response(png, { headers: { "Content-Type": "image/png" } });

async function workspace(t: TestContext) {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "creativeone-mcp-")));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const root = join(dir, "work");
    await mkdir(root);
    return root;
}

test("按内容识别素材，分别执行服务端返回的媒体和图片大小限制", async t => {
    const root = await workspace(t);
    const path = join(root, "参考.jpg");
    await writeFile(path, png);
    const file = await openReference(root, "参考.jpg", limits);
    assert.equal(file.path, path);
    assert.equal(file.mimeType, "image/png");
    assert.deepEqual(Buffer.from(await file.body.arrayBuffer()), png);
    await assert.rejects(openReference(root, path, { ...limits, maxReferenceImageBytes: png.length - 1 }), /图片超过/);
    await assert.rejects(openReference(root, path, { ...limits, maxReferenceMediaBytes: png.length - 1 }), /素材超过/);
    await writeFile(path, "not a picture");
    await assert.rejects(openReference(root, path, limits), /仅可上传/);
});

test("拒绝越界、隐藏路径、非普通文件、各级符号链接，不在外部创建文件或目录", async t => {
    const root = await workspace(t);
    const outside = root + "-other";
    await mkdir(outside);
    await writeFile(join(outside, "outside.png"), png);
    await mkdir(join(root, ".secret"));
    await writeFile(join(root, ".secret", "hidden.png"), png);
    await symlink(outside, join(root, "link"), "dir");
    await symlink(join(outside, "outside.png"), join(root, "alias.png"));
    await symlink(join(outside, "new.png"), join(root, "dangling.png"));
    for (const path of ["../work-other/outside.png", join(outside, "outside.png"), ".secret/hidden.png", "link/outside.png", "alias.png"]) {
        await assert.rejects(openReference(root, path, limits));
    }
    for (const path of ["../work-other/result.png", join(outside, "result.png"), ".git/hooks/result", "link/nested/result.png", "alias.png", "dangling.png"]) {
        await assert.rejects(saveOutput(root, path, image()));
    }
    assert.deepEqual(await readdir(outside), ["outside.png"]);
    await mkdir(join(root, "folder"));
    await assert.rejects(openReference(root, "folder", limits), /普通文件/);
});

test("流式保存嵌套目录、补全音频后缀，拒绝覆盖和伪装为脚本或配置", async t => {
    const root = await workspace(t);
    const mp3 = await readFile(new URL("../../server/src/fixtures/audio.mp3", import.meta.url));
    const saved = await saveOutput(root, join(root, "out", "music", "歌曲"), new Response(mp3, { headers: { "content-type": "audio/mpeg; charset=binary" } }));
    assert.deepEqual(saved, { path: join(root, "out", "music", "歌曲.mp3"), mimeType: "audio/mpeg", bytes: mp3.length });
    assert.deepEqual(await readFile(saved.path), mp3);
    for (const [type, ext] of [["flac", "flac"], ["aiff", "aiff"], ["mp4", "m4a"], ["aac", "aac"], ["ogg", "ogg"], ["wav", "wav"]]) {
        const media = await saveOutput(root, type, new Response("bytes", { headers: { "content-type": "audio/" + type } }));
        assert.equal(media.path, join(root, type + "." + ext));
    }
    assert.equal((await openReference(root, saved.path, { ...limits, maxReferenceMediaBytes: mp3.length })).mimeType, "audio/mpeg");
    const original = await saveOutput(root, "out/original.PNG", image());
    await assert.rejects(saveOutput(root, "out/original.PNG", image()), { code: "EEXIST" });
    assert.deepEqual(await readFile(original.path), png);
    for (const path of ["run.sh", "package.json", "AGENTS.md", "wrong.jpg"]) await assert.rejects(saveOutput(root, path, image()));
    await assert.rejects(saveOutput(root, "unsafe", new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } })));
    await assert.rejects(saveOutput(root, "script.ts", new Response("code", { headers: { "content-type": "video/mp2t" } })));
});

test("下载中断、空文件和 HTTP 失败不留下半成品", async t => {
    const root = await workspace(t);
    const headers = { "content-type": "image/png" };
    let started = false;
    const body = new ReadableStream({
        pull(controller) {
            if (started) return controller.error(new Error("interrupted"));
            controller.enqueue(png);
            started = true;
        },
    });
    await assert.rejects(saveOutput(root, "partial.png", new Response(body, { headers })), /interrupted/);
    await assert.rejects(saveOutput(root, "empty.png", new Response("", { headers })));
    await assert.rejects(saveOutput(root, "failed.png", new Response(png, { headers, status: 404 })));
    assert.deepEqual(await readdir(root), []);
});
