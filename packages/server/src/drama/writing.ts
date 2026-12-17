import { episodeCanon } from "./canon.js";
import { protectLocked } from "./revisions.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { DramaGateError } from "./gates.js";
import { runDramaValidation, writingBatchSize, writingEpisodes } from "./validator.js";
import type { DramaProjectState, GateId } from "./types.js";
import type { DramaWorkspaceStore } from "./workspace.js";

export function digest(text: string) {
    return createHash("sha256").update(text).digest("hex");
}

export async function saveText(file: string, text: string) {
    const tmp = file + "." + randomUUID();
    await writeFile(tmp, text);
    await rename(tmp, file);
}

// Only persist completed units. Invalid model output must be retried.
export function checkpoints(dir: string, identity: unknown, generate: (prompt: string) => Promise<string>) {
    return async (prompt: string, check?: (text: string) => void) => {
        const folder = path.join(dir, ".writing");
        const file = path.join(folder, digest(JSON.stringify([identity, prompt])) + ".md");
        try {
            const saved = await readFile(file, "utf8");
            check?.(saved);
            return saved;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        const result = (await generate(prompt)).trim();
        if (!result) throw new DramaGateError("EMPTY", "模型返回空内容，请继续执行以重试", 422);
        check?.(result);
        await mkdir(folder, { recursive: true });
        await saveText(file, result);
        return result;
    };
}

export const scriptFile = "04-剧本正文/剧本正文.md";
export function draftFile(gate: GateId) { return "修订草稿/" + gate + ".md"; }

export async function reviewDraft(store: DramaWorkspaceStore, project: DramaProjectState, gate: GateId, original: string, candidate?: string, model?: string) {
    const dir = store.getProjectDir(project.id);
    const draft = draftFile(gate);
    const baseline = path.join(dir, ".draft-" + gate);
    const fingerprint = (state: DramaProjectState) =>
        digest(JSON.stringify([original, state.gates[gate].updatedAt, state.totalRecycleCount, state.direction]));
    if (candidate !== undefined) {
        candidate = await protectLocked(dir, original, candidate);
        await store.writeProjectFile(project.id, draft, candidate + "\n");
        await saveText(baseline + ".model", model ?? "");
        await saveText(baseline, fingerprint(project));
    }
    const text = (await store.readProjectFile(project.id, draft)).content;
    const validation = await runDramaValidation(dir, { kind: "g4", tier: project.tier, targetPath: draft });
    const latest = await store.getProject(project.id);
    if (latest.activeGate !== gate || latest.gates[gate].status === "GO" ||
        fingerprint(latest) !== await readFile(baseline, "utf8") ||
        (await store.readProjectFile(project.id, scriptFile)).content !== original ||
        (await store.readProjectFile(project.id, draft)).content !== text) {
        throw new DramaGateError("STALE", "原稿或步骤已变动，请重新生成草稿", 409);
    }
    const accept = candidate === undefined && validation.passed;
    if (accept) {
        await store.writeProjectFile(project.id, scriptFile, text, "editor", {
            source: "采用门禁草稿", note: gate, base: digest(original),
            model: await readFile(baseline + ".model", "utf8").catch(() => ""),
        });
        latest.updatedAt = new Date().toISOString();
        validation.targetPath = scriptFile;
    }
    latest.gates[gate].executed = accept || gate === "G4";
    latest.gates[gate].validationPassed = accept;
    latest.lastValidation = validation;
    await store.saveProject(latest);
    return { gate, project: latest, validation, outputFile: accept ? scriptFile : draft,
        summary: accept ? "已备份并采用修订稿" : validation.passed ? "草稿通过校验，请审阅后采用" : "草稿未通过，原稿保留，可编辑草稿后重新校验采用" };
}

export function verifyRange(text: string, first: number, count: number) {
    if (writingEpisodes(text, first).length !== count) throw new DramaGateError("RANGE", "返回集数不完整，请继续执行以重试该批", 422);
}

type Generate = ReturnType<typeof checkpoints>;

// Keep the existing extraction window, carrying every chapter into the reduction.
export async function readBook(source: string, generate: Generate) {
    const window = 12000;
    if (source.length <= window) return { summary: source, notes: "" };
    const chunks: string[] = [];
    let buffer = "";
    for (const chapter of source.split(/(?=^(?:#+\s*)?第[零〇一二三四五六七八九十百千万两\d]+[章节卷回])/mu)) {
        if (buffer && buffer.length + chapter.length > window) {
            chunks.push(buffer);
            buffer = "";
        }
        buffer += chapter;
        while (buffer.length > window) {
            let end = buffer.lastIndexOf("\n", window - 1) + 1 || window;
            if (/[\uD800-\uDBFF]/.test(buffer[end - 1])) end--;
            chunks.push(buffer.slice(0, end));
            buffer = buffer.slice(end);
        }
    }
    if (buffer) chunks.push(buffer);
    const notes: string[] = [];
    for (const [index, chunk] of chunks.entries()) {
        const note = await generate(`拆书片段 ${index+1}/${chunks.length}。记录原章节范围、人物关系、时间线、反转、道具、伏笔及回收证据和结局。不得补写。\n${chunk}`);
        notes.push(`## 原文片段 ${index+1}\n${note}`);
    }
    let level = notes;
    while (level.length > 1) {
        const next: string[] = [];
        for (let i = 0; i < level.length; i += 5) {
            next.push(await generate("按原顺序汇总以下拆书记录，保留关键人物、章节索引、伏笔及最终结局，不推测缺失信息。\n" + level.slice(i, i+5).join("\n")));
        }
        level = next;
    }
    return { summary: level[0], notes: notes.join("\n\n") };
}

export async function batchMemory(episodes: string[], canon: string, generate: Generate) {
    let memory = "";
    const reviews: string[] = [];
    for (let start = 0; start < episodes.length;) {
        const end = start + writingBatchSize(episodes.length - start);
        const prompt = [
            `逐集审核第 ${start+1}–${end} 集。列出集号、场次、冲突、钩子、因果问题与修改建议。然后单独一行写 ## 连续性记忆。`,
            "在该标题后更新累计人物关系、认知、道具归属、时间线和伏笔台账。逐条保留未回收线索的编号、埋设集、回收期限、状态、证据，标注超期与矛盾。不得改写正典。",
            "本批起始正典", episodeCanon(canon, start + 1, episodes.slice(start, end).join("")), "上批记忆", memory, "本批正文", episodes.slice(start, end).map(episode => episode.trim()).join("\n"),
        ].join("\n");
        const marker = /^## 连续性记忆[ \t]*$/m;
        const result = await generate(prompt, text => {
            const parts = text.split(marker);
            if (parts.length !== 2 || !parts.every(part => part.trim())) throw new DramaGateError("MEMORY", "批审未返回完整记忆，请重试", 422);
        });
        memory = result.split(marker)[1].trim();
        reviews.push(`# 第 ${start+1}–${end} 集批审\n${result}`);
        start = end;
    }
    return { memory, reviews: reviews.join("\n\n") };
}
