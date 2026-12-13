import path from "node:path";
import { readFile, mkdir, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { inspectScript, scriptIndex, type Issue } from "@infinite-canvas/shared/drama-script";
import { digest, saveText, scriptFile } from "./writing.js";
import type { DramaProjectState } from "./types.js";
import { DramaGateError, resetForRevalidation } from "./gates.js";

export const legacyFile = "04-剧本正文/第001-003集.md";
export const isScript = (file: string) => [scriptFile, legacyFile].includes(file);
export interface Change {
    source: string;
    note?: string;
    model?: string;
    base?: string;
}
interface History extends Change {
    id: string;
    at: string;
    numbers: number[];
}
interface Meta {
    locked: number[];
    ignored: string[];
    resolved: Issue[];
    history: History[];
}
export async function metadata(dir: string): Promise<Meta> {
    try {
        return JSON.parse(await readFile(path.join(dir, ".desk.json"), "utf8"));
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        return { locked: [], ignored: [], resolved: [], history: [] };
    }
}
export function persist(dir: string, value: Meta) {
    return saveText(path.join(dir, ".desk.json"), JSON.stringify(value));
}
export function checkBase(content: string, base: string) {
    if (base !== digest(content)) throw new DramaGateError("STALE", "正文已变动，请保留草稿，重新载入后对照合并", 409);
}
export function indexed(text: string) {
    try {
        return scriptIndex(text);
    } catch (e) {
        throw new DramaGateError("EPISODE_ORDER", String(e), 422);
    }
}
export async function scriptPath(dir: string) {
    const file = path.join(dir, scriptFile);
    try {
        await stat(file);
        return file;
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        return path.join(dir, legacyFile);
    }
}
export async function protectLocked(dir: string, before: string, proposed: string) {
    const { locked } = await metadata(dir);
    const old = indexed(before),
        next = indexed(proposed);
    if (old.some((e) => !next.some((n) => n.no === e.no)))
        throw new DramaGateError("MISSING", "修订稿缺集，请检查集号", 422);
    for (const e of next.reverse()) {
        if (locked.includes(e.no)) {
            const original = old.find((o) => o.no === e.no);
            if (!original) throw new DramaGateError("LOCKED", "锁定集索引已变化", 409);
            proposed = proposed.slice(0, e.start) + original.body + proposed.slice(e.end);
        }
    }
    return proposed;
}

export async function writeScript(dir: string, project: DramaProjectState, text: string, change: Change) {
    const file = await scriptPath(dir);
    const before = await readFile(file, "utf8");
    if (change.base !== undefined) checkBase(before, change.base);
    if (before === text) return;
    if (project.upstreamReadOnly || Object.values(project.gates).some((g) => g.status === "ESCALATED"))
        throw new DramaGateError("FROZEN", "当前项目只读，请先返工或解冻", 409);
    const meta = await metadata(dir);
    const old = indexed(before),
        next = indexed(text);
    const numbers = [...new Set([...old, ...next].map((e) => e.no))].filter(
        (n) => old.find((e) => e.no === n)?.body !== next.find((e) => e.no === n)?.body,
    );
    if (numbers.some((n) => meta.locked.includes(n))) throw new DramaGateError("LOCKED", "请先解锁涉及的集数", 409);
    const at = new Date().toISOString(),
        id = randomUUID();
    const record = { ...change, id, at, numbers };
    const results = [before, text].map((value) =>
        inspectScript(value, project.tier, project.genre)
            .filter((e) => numbers.includes(e.no))
            .map(({ no, issues, score }) => ({ no, issues, score })),
    );
    const current = new Set(results[1].flatMap((e) => e.issues.map((i) => i.id)));
    const resolved = results[0]
        .flatMap((e) => e.issues)
        .filter((i) => !current.has(i.id))
        .map((i) => ({ ...i, resolved: true }));
    meta.resolved = [
        ...new Map([...meta.resolved, ...resolved].filter((i) => !current.has(i.id)).map((i) => [i.id, i])).values(),
    ];
    const folder = path.join(dir, "04-剧本正文", ".snapshots");
    await mkdir(folder, { recursive: true });
    await saveText(path.join(folder, id + ".json"), JSON.stringify({ before, after: text, results, ...record }));
    checkBase(await readFile(file, "utf8"), digest(before));
    if (change.source !== "批次续写" && change.source !== "采用门禁草稿") {
        const gate = project.activeGate === "G6" ? "G6" : "G4";
        if (project.gates[gate].status === "GO") resetForRevalidation(project, gate, at);
        project.gates[gate].validationPassed = undefined;
        project.lastValidation = undefined;
    }
    meta.history.unshift(record);
    await persist(dir, meta);
    await saveText(file, text);
}
export async function revision(dir: string, id: string) {
    if (!(await metadata(dir)).history.some((item) => item.id === id))
        throw new DramaGateError("VERSION", "未找到版本", 404);
    return JSON.parse(await readFile(path.join(dir, "04-剧本正文", ".snapshots", id + ".json"), "utf8"));
}
