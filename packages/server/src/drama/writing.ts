import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { DramaGateError } from "./gates.js";
import { runDramaValidation, writingEpisodes } from "./validator.js";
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

export async function reviewDraft(store: DramaWorkspaceStore, project: DramaProjectState, gate: GateId, original: string, candidate?: string) {
    const dir = store.getProjectDir(project.id);
    const draft = draftFile(gate);
    const baseline = path.join(dir, ".draft-" + gate);
    if (candidate !== undefined) {
        await store.writeProjectFile(project.id, draft, candidate + "\n");
        await saveText(baseline, digest(original));
    }
    const text = (await store.readProjectFile(project.id, draft)).content;
    const validation = await runDramaValidation(dir, { kind: "g4", tier: project.tier, targetPath: draft });
    const latest = await store.getProject(project.id);
    if (latest.activeGate !== gate || latest.gates[gate].status === "GO" ||
        digest(original) !== await readFile(baseline, "utf8") ||
        (await store.readProjectFile(project.id, scriptFile)).content !== original ||
        (await store.readProjectFile(project.id, draft)).content !== text) {
        throw new DramaGateError("STALE", "原稿或步骤已变动，请重新生成草稿", 409);
    }
    const accept = candidate === undefined && validation.passed;
    if (accept) {
        const folder = path.join(dir, "04-剧本正文", ".snapshots");
        await mkdir(folder, { recursive: true });
        await writeFile(path.join(folder, randomUUID() + ".md"), original);
        await saveText(path.join(dir, scriptFile), text);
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
