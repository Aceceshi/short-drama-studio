import { buildTimeSlots, d3TrackSubDir, firstPromptPath } from "@infinite-canvas/shared/drama";
import { mkdir, mkdtemp, readdir, rename, rmdir, writeFile } from "node:fs/promises";
import { batchMemory, readBook, checkpoints, reviewDraft, saveText, scriptFile, verifyRange } from "./writing.js";
import { requireD3Spend } from "./spend.js";
import { PLACEHOLDER_PNG } from "./placeholder.js";
import { CANON_FILE, NAME_HEADER, syncNames } from "./canon.js";
import path from "node:path";
import { builtinCallScripts } from "@infinite-canvas/model-runtime/call-scripts/builtin";
import type { SavedCallScripts } from "@infinite-canvas/model-runtime/execute";
import { executeModel } from "../models/execute.js";
import type { FsStorage } from "../storage/fs-storage.js";
import { DramaGateError } from "./gates.js";
import { parseStoryboardSections, runDramaValidation, writingBatchSize, writingEpisodes } from "./validator.js";
import type { DramaWorkspaceStore } from "./workspace.js";
import type { DramaProjectState, GateId, ValidationRunSummary } from "./types.js";

export interface ModelSelection {
    groupId: string;
    model: string;
    scriptId: string;
}

export interface GateRunOptions {
    episodeCount?: number;
    specialApprover?: string;
    confirmScript?: boolean;
    acceptDraft?: boolean;
    model?: ModelSelection;
    track?: "J" | "S";
    shotDuration?: 15 | 30;
}

export interface GateRunResult {
    gate: GateId;
    outputFile: string;
    summary: string;
    project: DramaProjectState;
    validation?: ValidationRunSummary;
}

export async function callHostTextModel(storage: FsStorage, sel: ModelSelection | undefined, prompt: string): Promise<string> {
    if (!sel?.groupId || !sel.model || !sel.scriptId) {
        throw new DramaGateError("MODEL_REQUIRED", "请先在右侧选择一个可用的文本模型（需先在右上角「设置 → 渠道」配置）", 400);
    }
    const savedScriptsRecord = await storage.read<{ state: SavedCallScripts }>("scripts", "state");
    const savedScripts = savedScriptsRecord?.value?.state ?? {
        scripts: [],
        removedBuiltinIds: [],
        pluginScripts: [],
    };
    const resolvedScript =
        savedScripts.scripts.find((item) => item.id === sel.scriptId) ??
        savedScripts.pluginScripts.find((item) => item.id === sel.scriptId) ??
        (savedScripts.removedBuiltinIds.includes(sel.scriptId)
            ? undefined
            : builtinCallScripts.find((item) => item.id === sel.scriptId));

    if (!resolvedScript || resolvedScript.capability !== "text") {
        throw new DramaGateError("SCRIPT_NOT_FOUND", `找不到可用的文本模型调用脚本: ${sel.scriptId}`, 400);
    }

    const controller = new AbortController();
    const result = await executeModel(
        storage,
        {
            action: "text",
            call: { groupId: sel.groupId, model: sel.model, scriptId: sel.scriptId, script: resolvedScript.source, systemPrompt: "", reasoningEffort: "auto" },
            prompt,
            messages: [{ role: "user", content: prompt }],
        },
        controller.signal,
        () => {},
    );
    return typeof result === "string" ? result.trim() : JSON.stringify(result);
}

async function readIfExists(store: DramaWorkspaceStore, projectId: string, relPath: string): Promise<string> {
    try {
        const res = await store.readProjectFile(projectId, relPath);
        return res.content;
    } catch {
        return "";
    }
}

function stripMarkdownFence(text: string): string {
    const trimmed = text.trim();
    const match = trimmed.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
    return match ? match[1].trim() : trimmed;
}

function purifyDeliveryText(text: string): string {
    const replacements: Array<[RegExp, string]> = [
        [/Context\s*Pack/gi, "上下文资料"],
        [/Gate\s*G[0-9A-Z]*/gi, "阶段审核"],
        [/\bGate\b/gi, "审核节点"],
        [/\bCanon\b/gi, "设定圣经"],
        [/\bRecycle\b/gi, "返工修订"],
        [/\bB0[1-9]\b/g, "批次"],
        [/\bP0A?\b/g, "立项阶段"],
        [/\bP[1-3]\b/g, "筹备阶段"],
        [/\b(F|SC|PR|S|Q)0[1-9]\b/g, "编号"],
        [/\bOS([：:])/g, "os$1"],
        [/\bVO([：:])/g, "vo$1"],
    ];
    let out = text;
    for (const [pattern, target] of replacements) {
        out = out.replace(pattern, target);
    }
    return out;
}

async function markGateExecution(
    store: DramaWorkspaceStore,
    projectId: string,
    gate: GateId,
    validation?: ValidationRunSummary,
): Promise<DramaProjectState> {
    const project = await store.getProject(projectId);
    const now = new Date().toISOString();
    project.gates[gate].executed = true;
    project.gates[gate].updatedAt = now;
    if (validation) {
        project.gates[gate].validationPassed = validation.passed;
        project.lastValidation = validation;
    }
    project.updatedAt = now;
    await store.saveProject(project);
    return project;
}

export async function autofixGateValidation(
    store: DramaWorkspaceStore,
    storage: FsStorage | undefined,
    projectId: string,
    gate: GateId,
    options: GateRunOptions = {},
): Promise<GateRunResult> {
    if (!storage) {
        throw new DramaGateError("STORAGE_UNAVAILABLE", "宿主存储未就绪，无法调用文本模型", 500);
    }
    const project = await store.getProject(projectId);
    const projectDir = store.getProjectDir(projectId);
    if (gate === "G4" && !project.gates.G4.executed) {
        throw new DramaGateError("BATCH_INCOMPLETE", "剧本批次尚未全部完成", 409);
    }

    if (gate === "G4" || gate === "G6") {
        const scriptPath = "04-剧本正文/剧本正文.md";
        const original = await readIfExists(store, projectId, scriptPath);
        const draft = gate === "G6" ? await readIfExists(store, projectId, "修订草稿/G6.md") : "";
        const script = draft || original;
        const canon = (await readIfExists(store, projectId, "06-Canon圣经与伏笔台账.md"));
        const currentVal = await runDramaValidation(projectDir, { kind: "g4", targetPath: draft ? "修订草稿/G6.md" : scriptPath, tier: project.tier });
        if (currentVal.passed) {
            if (gate === "G6") throw new DramaGateError("REVIEW", "请审阅并采用精修草稿", 409);
            const updated = await markGateExecution(store, projectId, gate, currentVal);
            return { gate, outputFile: scriptPath, summary: "当前正文已通过 G4 校验，无需返修", project: updated, validation: currentVal };
        }
        const episodes = writingEpisodes(script);
        if (episodes.length < 3) throw new DramaGateError("BATCH_INCOMPLETE", "请先补齐正文并检查集号", 409);
        const checkpoint = checkpoints(projectDir, ["fix", gate, project.gates[gate].updatedAt, options.model],
            prompt => callHostTextModel(storage, options.model, prompt));
        const parts: string[] = [];
        for (let i = 0; i < episodes.length;) {
            const end = i + writingBatchSize(episodes.length - i);
            const report = batchReport(currentVal.report, parts.length);
            const prompt = [
                "你是竖屏短剧脚本修复专家。请严格根据以下 Python 自动校验器的硬拦截报告（BLOCK），定向修改剧本正文使其全部达标。",
                "重点修复要求：",
                "1. 彻底清除所有 BLK-10 提示的禁用原著旧名，全部替换为 Canon 映射表中的正式剧本新名（绝对不能出现任何原著旧名）。",
                project.tier === "2min" ? "2. 保持每集两分钟表演节奏，按专项审批标准修复。" : "2. 对所有 BLK-05 字数不足的集数扩充具体动作（△）与短平快台词，确保每集有效汉字都在 450–580 字之间（第 1 集 ≤ 620 字）。",
                "3. 保持工业格式 `# 第 N 集`、`N-1 日 内 场景`、`人物：`、`△`、`角色：台词`，严禁出现秒数标记和 AI 腔。",
                "只输出修复后的完整 Markdown 剧本，不要解释。",
                `\n【Python 校验拦截报告】：\n${JSON.stringify(report)}`,
                `\n【Canon 圣经与禁用旧名表】：\n${canon}`,
                `\n【待修复剧本】：\n${episodes.slice(i, end).join("\n")}`,
            ].join("\n");
            parts.push(stripMarkdownFence(await checkpoint(prompt, text => verifyRange(stripMarkdownFence(text), i+1, end-i))));
            i = end;
        }
        const fixed = parts.join("\n");
        return reviewDraft(store, project, gate, original, fixed);
    }

    if (gate === "G8") {
        const track = options.track === "S" ? "S" : "J";
        const first = firstPromptPath(await store.listFiles(projectId), track);
        if (!first) throw new DramaGateError("TARGET_NOT_FOUND", "当前轨道没有可返修的首个镜头包", 404);
        const { path: promptRelPath, duration } = first;
        const packRelDir = path.posix.dirname(promptRelPath);
        const currentText = await readIfExists(store, projectId, promptRelPath);
        const currentVal = await runDramaValidation(projectDir, { kind: "d3", targetPath: packRelDir, track });
        if (currentVal.passed) {
            const validation = await runDramaValidation(projectDir, { kind: "d3", track });
            const updated = await markGateExecution(store, projectId, gate, validation);
            const summary = validation.passed ? "全部提示词包已通过 G8 校验" : "首包已通过，请检查其余镜头包";
            return { gate, outputFile: promptRelPath, summary, project: updated, validation };
        }
        const prompt = [
            "请根据以下 D3 校验器的拦截报告修复提示词 Markdown，使其完全通过 check_d3_package.py 校验。",
            track === "S"
                ? `保留 Seedance 导演轨结构，在「## 连续镜头指令（${duration}秒）」下按“时间段：画面”逐行输出。`
                : `依次保留 # 01｜资产引用、# 02｜视觉风格、# 03｜禁止项、# 04｜分镜，分镜标题下一行写“视频时长：${duration}秒”，每个时间段用二级标题。`,
            `时间段依次为 ${buildTimeSlots(duration).join("、")}。只能引用 @角色_主角.png 和 @场景_主场景.png。`,
            "只输出修复后的完整 Markdown。",
            `\n【校验报告】：\n${JSON.stringify(currentVal.report, null, 2)}`,
            `\n【原提示词】：\n${currentText}`,
        ].join("\n");
        await requireD3Spend(store, projectId);
        const fixed = stripMarkdownFence(await callHostTextModel(storage, options.model, prompt));
        await store.writeProjectFile(projectId, promptRelPath, `${fixed}\n`);
        const nextVal = await runDramaValidation(projectDir, { kind: "d3", track });
        const updated = await markGateExecution(store, projectId, gate, nextVal);
        return {
            gate,
            outputFile: promptRelPath,
            summary: `已自动返修 D3 提示词并复检（exit=${nextVal.exitCode}，${nextVal.passed ? "通过" : "仍有拦截"}）`,
            project: updated,
            validation: nextVal,
        };
    }

    throw new DramaGateError("AUTOFIX_UNSUPPORTED", `门禁 ${gate} 不需要自动返修`, 400);
}

function parseJsonFromAi(raw: string): unknown {
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenced ? fenced[1].trim() : raw.trim();
    const firstBracket = candidate.indexOf("[");
    const firstBrace = candidate.indexOf("{");
    const start =
        firstBracket >= 0 && (firstBrace < 0 || firstBracket < firstBrace) ? firstBracket : firstBrace;
    const end = start === firstBracket ? candidate.lastIndexOf("]") : candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
        return JSON.parse(candidate.slice(start, end + 1));
    }
    return JSON.parse(candidate);
}

function batchReport(report: unknown, index: number) {
    if (report && typeof report === "object" && "batches" in report && Array.isArray(report.batches)) {
        return { batch: report.batches[index], blocks: "blocks" in report ? report.blocks : [] };
    }
    return report;
}

function splitScriptIntoEpisodes(script: string): Array<{ epNum: number; text: string }> {
    const matches = [...script.matchAll(/^#{0,3}\s*第\s*(\d+)\s*集[^\n]*$/gm)];
    if (matches.length === 0) {
        return [{ epNum: 1, text: script.trim() }];
    }
    const episodes: Array<{ epNum: number; text: string }> = [];
    for (let i = 0; i < matches.length; i += 1) {
        const start = matches[i].index ?? 0;
        const end = i + 1 < matches.length ? (matches[i + 1].index ?? script.length) : script.length;
        episodes.push({
            epNum: Number(matches[i][1]) || i + 1,
            text: script.slice(start, end).trim(),
        });
    }
    return episodes;
}

function verifyStoryboard(project: DramaProjectState, storyboardSections: ReturnType<typeof parseStoryboardSections>, episodes: ReturnType<typeof splitScriptIntoEpisodes>) {
    const seconds = project.tier === "2min" ? 120 : 60;
    const duration = project.d3ShotDuration ?? storyboardSections[0]?.duration;
    const perEpisode = seconds / (duration ?? 15);
    if (!duration || storyboardSections.length !== episodes.length * perEpisode ||
        storyboardSections.some((section, i) => !section.body || section.index !== i + 1 ||
            section.duration !== duration || section.epNum !== episodes[Math.floor(i / perEpisode)].epNum)) {
        throw new DramaGateError("INVALID_STORYBOARD", "文字分镜表的镜号、集数、时长或正文不完整，请检查 G7B 产物", 422);
    }
}

export async function verifyProjectStoryboard(store: DramaWorkspaceStore, project: DramaProjectState) {
    const storyboard = await store.readProjectFile(project.id, "08-AI制作衔接/文字分镜表.md");
    const script = await store.readProjectFile(project.id, scriptFile);
    verifyStoryboard(project, parseStoryboardSections(storyboard.content), splitScriptIntoEpisodes(script.content));
}

function extractShotText(item: unknown): string {
    if (typeof item === "string") return item.trim();
    if (item && typeof item === "object") {
        const record = item as Record<string, unknown>;
        for (const key of ["prompt", "description", "content", "text", "shot"]) {
            if (typeof record[key] === "string" && record[key].trim()) {
                return record[key].trim();
            }
        }
    }
    return "";
}

function buildTrackSMarkdown(params: {
    epNum: number;
    packIndex: number;
    duration?: 15 | 30;
    visualStyle: string;
    shots: string[];
}): string {
    const duration = params.duration === 30 ? 30 : 15;
    const timeSlots = buildTimeSlots(duration);
    const cleanStyle = params.visualStyle
        .replace(/Gate|Recycle|Context\s*Pack|TODO|TBD|待补充|占位符/gi, "")
        .trim() || "9:16 竖屏电影写实，Seedance 2.0 导演轨运镜，冷暖主辅光层次清晰。";
    const lines = [
        "# Seedance 2.0 导演轨提示词",
        "",
        "## 资产锚点",
        "- @角色_主角.png：主角形象锚点",
        "- @场景_主场景.png：主场景空间锚点",
        "",
        "## 画面基调与运镜",
        cleanStyle,
        "",
        `## 连续镜头指令（${duration}秒）`,
        "",
    ];
    for (let i = 0; i < timeSlots.length; i += 1) {
        const rawShot = (params.shots[i] ?? "").trim();
        let shot = rawShot
            .replace(/Gate|Recycle|Context\s*Pack|TODO|TBD|待补充|占位符|镜头目的[：:]|视频生成执行词[：:]|###\s*(?:景别|机位|构图|画面内容|表演|台词与声音|接戏|布光|镜头目的)/gi, "")
            .trim();
        if (!shot) {
            throw new DramaGateError(
                "INVALID_STORYBOARD",
                `第 ${params.epNum} 集镜头 ${params.packIndex} 第 ${i + 1} 镜为空，请重新运行 G8 生成分镜`,
                422,
            );
        }
        if (!shot.includes("@角色_主角.png")) shot = `@角色_主角.png ${shot}`;
        if (!shot.includes("@场景_主场景.png")) shot = `${shot} 场景参考 @场景_主场景.png。`;
        lines.push(`${timeSlots[i]}：${shot}`);
    }
    return `${lines.join("\n")}\n`;
}

function buildTrackSBgmCueSheet(projectName: string, durations: number[]): string {
    const lines = [
        `# ${projectName} BGM Cue Sheet（轨道 S · Seedance 2.0）`,
        "",
        "| 镜头包 | 时间段 | 情绪与配乐指令 | 音效节点 |",
        "| --- | --- | --- | --- |",
    ];
    for (const [i, duration] of durations.entries()) {
        lines.push(`| 镜头${i + 1}-${duration}秒 | 00:00-00:${duration} | 低频铺底后在第 9 秒拉升张力 | 脚步声、环境底噪、转场低音冲击 |`);
    }
    return `${lines.join("\n")}\n`;
}

function buildTrackJMarkdown(params: {
    epNum: number;
    packIndex: number;
    duration?: 15 | 30;
    visualStyle: string;
    shots: string[];
}): string {
    const duration = params.duration === 30 ? 30 : 15;
    const timeSlots = buildTimeSlots(duration);
    const cleanStyle = params.visualStyle
        .replace(/Gate|Recycle|Context\s*Pack|TODO|TBD|待补充|占位符/gi, "")
        .trim() || "9:16 竖屏影视写实风格，冷暖对比布光，浅景深电影质感。";

    const lines = [
        "# 01｜资产引用",
        "- @角色_主角.png：主角形象参考",
        "- @场景_主场景.png：主场景空间参考",
        "",
        "# 02｜视觉风格",
        cleanStyle,
        "",
        "# 03｜禁止项",
        "禁止出现文字水印、画面畸变、多手指与光影闪烁。",
        "",
        "# 04｜分镜",
        `视频时长：${duration}秒`,
        "",
    ];

    for (let i = 0; i < timeSlots.length; i += 1) {
        const rawShot = (params.shots[i] ?? "").trim();
        let shot = rawShot
            .replace(/Gate|Recycle|Context\s*Pack|TODO|TBD|待补充|占位符|镜头目的[：:]|视频生成执行词[：:]|###\s*(?:景别|机位|构图|画面内容|表演|台词与声音|接戏|布光|镜头目的)/gi, "")
            .trim();
        if (!shot) {
            throw new DramaGateError(
                "INVALID_STORYBOARD",
                `第 ${params.epNum} 集镜头 ${params.packIndex} 第 ${i + 1} 镜为空，请重新运行 G8 生成分镜`,
                422,
            );
        }
        if (!shot.includes("@角色_主角.png") && !shot.includes("@场景_主场景.png")) {
            shot = `@场景_主场景.png 中，@角色_主角.png ${shot}`;
        }
        if (shot.length > 420) {
            shot = `${shot.slice(0, 415)}。`;
        }
        lines.push(`## ${timeSlots[i]}`);
        lines.push(shot);
    }

    return `${lines.join("\n")}\n`;
}

export async function runGateStep(
    store: DramaWorkspaceStore,
    storage: FsStorage | undefined,
    projectId: string,
    gate: GateId,
    options: GateRunOptions = {},
    textModel?: (prompt: string) => Promise<string>,
): Promise<GateRunResult> {
    const project = await store.getProject(projectId);
    const gateRec = project.gates[gate];
    if (!gateRec) {
        throw new DramaGateError("INVALID_GATE", `未知门禁: ${gate}`, 400);
    }
    if (gateRec.status === "GO") throw new DramaGateError("GATE_ALREADY_PASSED", "已放行，请先返工", 409);
    if (gateRec.status === "LOCKED") {
        throw new DramaGateError("GATE_LOCKED", `门禁 ${gate} 尚未解锁，请先完成并放行前置门禁（G8 需在 G7B 放行后点击启动施工）`, 409);
    }
    if (gateRec.status === "SKIPPED") {
        throw new DramaGateError("GATE_SKIPPED", `原创项目跳过 ${gate}，无需执行`, 409);
    }
    if (gateRec.status === "ESCALATED") {
        throw new DramaGateError("PROJECT_ESCALATED", `门禁 ${gate} 已触发冻结，请先人工解冻`, 409);
    }

    const requireStorage = () => {
        if (!storage) throw new DramaGateError("STORAGE_UNAVAILABLE", "宿主存储未就绪，无法调用文本模型", 500);
        return storage;
    };

    const generateText = textModel ?? ((prompt: string) => callHostTextModel(requireStorage(), options.model, prompt));
    const projectDir = store.getProjectDir(projectId);

    const seconds = project.tier === "2min" ? 120 : 60;
    const checkpoint = checkpoints(projectDir, [gate, gateRec.updatedAt, project.totalRecycleCount, options.model, options.track, seconds], generateText);
    if (options.acceptDraft && (gate === "G4" || gate === "G6")) {
        return reviewDraft(store, project, gate, (await store.readProjectFile(projectId, scriptFile)).content);
    }
    if (gate === "G4" && seconds === 120 && !project.specialApprover) {
        const approver = typeof options.specialApprover === "string" && options.specialApprover.trim();
        if (!approver) throw new DramaGateError("APPROVAL", "两分钟档需先填写审批人并确认专项参数", 409);
        await saveText(path.join(projectDir, ".tier.json"), JSON.stringify({
            approver, date: new Date().toISOString(), seconds, scope: "全剧", version: "v1", shots: [15, 30],
        }));
        project.specialApprover = approver;
        await store.saveProject(project);
    }

    if (gate === "G1") {
        const source = (await readIfExists(store, projectId, "00-原始源文本.md")).replace(/^# 00 原始源文本\s*/, "");
        const book = await readBook(source, checkpoints(projectDir, ["book", options.model], generateText));
        const rawSource = book.summary;
        if (book.notes) await store.writeProjectFile(projectId, "01A-分章拆书记录.md", book.notes);
        const prompt = [
            "你是竖屏短剧立项责编。请根据以下项目信息与原始素材，直接输出一份规范的 Markdown《01 立项评分与分流卡》。",
            "要求包含：项目定位（细分题材、核心受众、一句话梗概）、立项九宫格评估（商业钩子、冲突密度、人设反差、情绪价值、可拍性）、前 3 集付费卡点建议与分流结论。",
            `项目名称：${project.name}，来源模式：${project.sourceMode}，档位：${project.tier}`,
            "题材：" + project.genre + "，一句话梗概：" + project.logline,
            rawSource ? `\n【原始素材】：\n${rawSource}` : "\n（无原始素材，请按原创立项给出方案）",
        ].join("\n");
        const content = stripMarkdownFence(await generateText(prompt));
        await store.writeProjectFile(projectId, "01-立项评分与分流卡.md", `${content}\n`);
        const updated = await markGateExecution(store, projectId, gate);
        return { gate, outputFile: "01-立项评分与分流卡.md", summary: "已由 AI 生成立项评分与分流卡", project: updated };
    }

    if (gate === "G1A") {
        const source = (await readIfExists(store, projectId, "00-原始源文本.md")).replace(/^# 00 原始源文本\s*/, "");
        const book = await readBook(source, checkpoints(projectDir, ["book", options.model], generateText));
        const rawSource = book.summary;
        if (book.notes) await store.writeProjectFile(projectId, "01A-分章拆书记录.md", book.notes);
        const g1Card = (await readIfExists(store, projectId, "01-立项评分与分流卡.md"));
        const prompt = [
            "你是短剧改编拆书专家。请根据原始小说/剧本内容，输出 Markdown《01A 改编源文本提取与拆书映射》。",
            "必须包含以下两个明确板块：",
            "1. 核心主线与爽点提取（保留的核心钩子、删减的支线）。",
            "2. 改编新旧人名唯一映射表（严格使用如下表头，为主要角色起全新短剧人名，避免原著旧名泄露）：",
            NAME_HEADER,
            "| --- | --- | --- | --- |",
            `\n【立项卡】：\n${g1Card}`,
            `\n【原始源文本】：\n${rawSource || "暂无原文，请基于立项卡拟定示例映射表。"}`,
        ].join("\n");
        const content = stripMarkdownFence(await generateText(prompt));
        const canon = await store.readProjectFile(projectId, CANON_FILE);
        const updatedCanon = syncNames(canon.content, content);
        await store.writeProjectFile(projectId, CANON_FILE, updatedCanon, "G1A");
        await store.writeProjectFile(projectId, "01A-改编源文本提取与拆书映射.md", `${content}\n`);
        const updated = await markGateExecution(store, projectId, gate);
        return {
            gate,
            outputFile: "01A-改编源文本提取与拆书映射.md",
            summary: "已生成改编拆书与新旧人名映射，并同步至 Canon 圣经",
            project: updated,
        };
    }

    if (gate === "G2") {
        const g1Card = (await readIfExists(store, projectId, "01-立项评分与分流卡.md"));
        const g1a = (await readIfExists(store, projectId, "01A-改编源文本提取与拆书映射.md")).split(NAME_HEADER)[0];
        const canon = await store.readProjectFile(projectId, CANON_FILE);
        const prompt = [
            "你是竖屏短剧总编剧。请基于立项卡与拆书映射，输出 Markdown《02 方向卡与两版大纲》。",
            "要求包含：",
            "1. 方向 A（强打脸快节奏版）与 方向 B（强悬念反转版）的核心卖点对比与推荐选择。",
            "2. 分别给出 A/B 两版全剧主线、结局、各阶段目标、高潮、付费卡点、伏笔埋设与回收，附原著章节依据。",
            "3. 标准人物与核心场景设定（严禁使用任何原著旧名，只能用剧本新名）。",
            `\n【立项卡】：\n${g1Card}`,
            g1a ? `\n【拆书摘要】：\n${g1a}` : "",
            `\n【唯一人物姓名依据，以此处剧本新名为准】：\n${canon.content}`,
        ].join("\n");
        const content = stripMarkdownFence(await generateText(prompt));
        await store.writeProjectFile(projectId, "02-方向卡与两版大纲.md", `${content}\n`);
        const updated = await markGateExecution(store, projectId, gate);
        return { gate, outputFile: "02-方向卡与两版大纲.md", summary: "已生成方向卡与 A/B 两版大纲", project: updated };
    }

    if (gate === "G3") {
        const count = options.episodeCount === undefined ? 10 : options.episodeCount;
        if (!Number.isSafeInteger(count) || count < 3) {
            throw new DramaGateError("INVALID_EPISODE_COUNT", "目标集数必须是至少 3 集的整数", 400);
        }
        const g2 = (await readIfExists(store, projectId, "02-方向卡与两版大纲.md"));
        const canon = (await readIfExists(store, projectId, "06-Canon圣经与伏笔台账.md"));
        const choice = project.direction;
        if (!choice) throw new DramaGateError("DIRECTION", "请先退回 G2 选择并锁定方向", 409);
        const plan = await checkpoint([
            `按已锁定方向「${choice}」规划全剧 ${count} 集。写明唯一结局，按连续集号划分阶段，注明每段冲突、关键反转、伏笔回收与对应原著章节。不得混用未选版本。`,
            g2, canon,
        ].join("\n"));
        await store.writeProjectFile(projectId, "03-故事卡/全剧阶段大纲.md", plan);
        const batches: string[] = [];
        for (let first = 1; first <= count;) {
            const size = writingBatchSize(count-first+1);
            const prompt = [
                `只生成第 ${first} 集至第 ${first+size-1} 集故事卡，每集以独立标题 # 第 N 集 开头，使用连续阿拉伯数字。`,
                "每集包含本集标题、对应原文、核心场景、开篇钩子、冲突推进、人物认知变化、伏笔与结尾卡点。只用正典新名。",
                "已锁定方向：" + choice, plan, canon, "上一批故事卡", batches.at(-1) ?? "无",
            ].join("\n");
            batches.push(stripMarkdownFence(await checkpoint(prompt, text => verifyRange(stripMarkdownFence(text), first, size))));
            first += size;
        }
        const content = batches.join("\n\n");
        const outputFile = "03-故事卡/分集故事卡.md";
        await store.writeProjectFile(projectId, outputFile, `${content}\n`);
        const updated = await markGateExecution(store, projectId, gate);
        updated.episodeCount = count;
        updated.reconcileScript = writingEpisodes(await readIfExists(store, projectId, scriptFile)).length > 0;
        await store.saveProject(updated);
        return { gate, outputFile, summary: `已生成 ${count} 集故事卡`, project: updated };
    }

    if (gate === "G4") {
        const scriptPath = "04-剧本正文/剧本正文.md";
        const cardText = (await store.readProjectFile(projectId, "03-故事卡/分集故事卡.md")).content;
        const cards = writingEpisodes(cardText);
        const canon = (await store.readProjectFile(projectId, CANON_FILE)).content;
        const remember = checkpoints(projectDir, ["memory", options.model], generateText);
        const previous = await readIfExists(store, projectId, scriptPath);
        const written = writingEpisodes(previous);
        if (project.reconcileScript) {
            if (written.length && !options.confirmScript) throw new DramaGateError("STALE", "请核对新版故事卡与已有正文", 409);
            project.reconcileScript = false;
            await store.saveProject(project);
        }
        const remaining = cards.length - written.length;
        if (cards.length < 3 || remaining < 0 || (remaining > 0 && remaining < 3)) {
            throw new DramaGateError("INVALID_BATCH", "请核对故事卡和现有正文集数，剩余集数需能分成每批 3–5 集", 409);
        }
        const first = written.length + 1;
        const last = written.length + writingBatchSize(remaining);
        if (remaining) {
            const { memory } = await batchMemory(written, canon, remember);
            const prompt = [
                "已锁定方向：" + (project.direction ?? "沿用既有大纲"), "前情与伏笔（以正典为准）", memory,
                `你是专业竖屏短剧编剧，请根据故事卡撰写第 ${first} 集至第 ${last} 集的完整分集剧本正文（档位：${project.tier}）。`,
                "【必须严格遵守以下工业格式与校验红线，否则会被脚本拦截】：",
                "1. 每集标题必须是独立一行的 # 第 N 集，N 使用连续阿拉伯数字。",
                "2. 场景头必须是 `1-1 日 内 场景名`（集号-场号 + 日/夜/黄昏/清晨/傍晚 + 内/外/内外 + 场景名），每集严格控制在 1-2 场。",
                "3. 每个场景头下一行必须写 `人物：角色A、角色B`。",
                "4. 动作行必须以 `△` 开头（每集 6-9 行动作），台词行必须是 `角色名：台词内容`（每集 12-16 句短平快台词，单句尽量不超过 15 字，内心独白用小写 `os`）。",
                seconds === 120 ? "5. 按两分钟完整表演节奏展开场景，不套用一分钟字数限制。" : "5. 每集正文有效汉字严格控制在 460-580 汉字之间（第 1 集绝对不能超过 620 字，也不能少于 380 字）。",
                "6. 严禁出现任何秒数或时间码（如 3秒、0:15）、严禁出现 TODO/待定 等占位符、严禁出现 Canon 映射表中的原著禁用旧名。",
                "7. 不要输出任何解释说明，直接输出完整剧本 Markdown。",
                `\n【上一集正文】：\n${written.at(-1) ?? "无"}`,
                `\n【故事卡】：\n${cards.slice(first - 1, last).join("")}`,
                `\n【Canon 圣经】：\n${canon}`,
            ].join("\n");
            const content = stripMarkdownFence(await checkpoint(prompt, text => verifyRange(stripMarkdownFence(text), first, last-first+1)));
            if (writingEpisodes(content, first).length !== last - first + 1) {
                throw new DramaGateError("BATCH_COUNT", `模型未返回第 ${first}–${last} 集完整正文，原稿已保留`, 422);
            }
            const next = written.length ? `${previous}\n${content}\n` : `${content}\n`;
            const review = await batchMemory(writingEpisodes(next), canon, remember);
            if ((await readIfExists(store, projectId, scriptPath)) !== previous ||
                (await store.readProjectFile(projectId, CANON_FILE)).content !== canon ||
                (await store.readProjectFile(projectId, "03-故事卡/分集故事卡.md")).content !== cardText) {
                throw new DramaGateError("SCRIPT_CHANGED", "生成期间正文已更新，请重新执行本批", 409);
            }
            await store.writeProjectFile(projectId, "04-批次审稿与伏笔.md", review.reviews);
            await store.writeProjectFile(projectId, scriptPath, next);
            if (last < cards.length) {
                const updated = await store.getProject(projectId);
                updated.gates.G4.executed = false;
                updated.gates.G4.validationPassed = false;
                await store.saveProject(updated);
                return { gate, outputFile: scriptPath, summary: `已写 ${last}/${cards.length} 集，请继续下一批`, project: updated };
            }
        }
        const validation = await runDramaValidation(projectDir, {
            kind: "g4",
            targetPath: scriptPath,
            tier: project.tier,
        });
        const updated = await markGateExecution(store, projectId, gate, validation);
        return {
            gate,
            outputFile: scriptPath,
            summary: `已完成 ${cards.length} 集正文分批校验（exit=${validation.exitCode}）`,
            project: updated,
            validation,
        };
    }

    if (gate === "G5") {
        const episodes = writingEpisodes((await store.readProjectFile(projectId, scriptFile)).content);
        if (!episodes.length) throw new DramaGateError("EMPTY", "正文为空");
        const canon = (await store.readProjectFile(projectId, CANON_FILE)).content;
        const review = await batchMemory(episodes, canon, checkpoints(projectDir, ["memory", options.model], generateText));
        await store.writeProjectFile(projectId, "04-批次审稿与伏笔.md", review.reviews);
        const reports: string[] = [];
        for (let i = 0; i < episodes.length;) {
            const end = i + writingBatchSize(episodes.length - i);
            const script = episodes.slice(i, end).join("\n");
            const valSummary = project.lastValidation ? JSON.stringify(batchReport(project.lastValidation.report, reports.length)) : "暂无";
            const prompt = [
                "请扮演四位互不客气的专业短剧审稿专家，对以下批次进行防和稀泥会诊，输出 Markdown《05 审稿与会诊记录》：",
                "1. 投流买量视角（前 3 秒钩子与付费卡点够不够狠）",
                "2. 导演可拍性视角（场景调度、动作可视化与道具成本）",
                "3. 编剧逻辑与爽感视角（人物动机、反转密度与节奏水分）",
                "4. 连贯性视角（人物认知与伏笔回收）。给出具体可执行的修改问题单（编号、所在集数、问题说明、修改建议）。",
                canon, review.memory,
                `\n【自动校验报告】：\n${valSummary}`,
                `\n【剧本正文】：\n${script}`,
            ].join("\n");
            const result = await checkpoint(prompt);
            reports.push(`## 第 ${i+1}–${end} 集\n${result}`);
            i = end;
        }
        const overview = await checkpoint(["全剧终审，核对主线、人物弧光、伏笔回收与结局兑现，列出证据和集号。", project.direction, canon, review.memory, ...reports].join("\n"));
        const content = ["# 全剧终审", overview, ...reports].join("\n\n");
        await store.writeProjectFile(projectId, "05-审稿与会诊记录.md", `${content}\n`);
        const updated = await markGateExecution(store, projectId, gate);
        return { gate, outputFile: "05-审稿与会诊记录.md", summary: "已完成四视角多维会诊并落盘问题单", project: updated };
    }

    if (gate === "G6") {
        const scriptPath = "04-剧本正文/剧本正文.md";
        const script = await readIfExists(store, projectId, scriptPath);
        const review = (await store.readProjectFile(projectId, "05-审稿与会诊记录.md")).content;
        const episodes = writingEpisodes(script);
        const parts: string[] = [];
        for (let i = 0; i < episodes.length;) {
            const end = i + writingBatchSize(episodes.length - i);
            const notes = review.split(/^## 第 (?=\d+–\d+ 集)/m).filter((part, index) => !index || part.startsWith(`${i+1}–${end} 集`));
            const prompt = [
                `请精修第 ${i+1} 至 ${end} 集台词，删除套话，保持剧情、人设和场次。每集 ${seconds} 秒，保留 # 第 N 集、场景头、人物：、△、角色：台词。只返回该批正文。`,
                ...notes, episodes.slice(i, end).join("\n"),
            ].join("\n");
            parts.push(stripMarkdownFence(await checkpoint(prompt, text => verifyRange(stripMarkdownFence(text), i+1, end-i))));
            i = end;
        }
        return reviewDraft(store, project, gate, script, parts.join("\n"));
    }

    if (gate === "G7") {
        const g1 = await readIfExists(store, projectId, "01-立项评分与分流卡.md");
        const g2 = await readIfExists(store, projectId, "02-方向卡与两版大纲.md");
        const g3 = await readIfExists(store, projectId, "03-故事卡/分集故事卡.md");
        const g4 = await readIfExists(store, projectId, "04-剧本正文/剧本正文.md");

        const deliveryFiles: Array<{ name: string; content: string }> = [
            {
                name: "01-故事梗概与亮点.md",
                content: purifyDeliveryText(`# ${project.name}：故事梗概与核心亮点\n\n- 题材类型：${project.genre}\n- 一句话梗概：${project.logline}\n\n${g1}`),
            },
            {
                name: "02-人物小传与全剧大纲.md",
                content: purifyDeliveryText(`# ${project.name}：人物小传与全剧大纲\n\n${g2}`),
            },
            {
                name: "03-分集梗概.md",
                content: purifyDeliveryText(`# ${project.name}：分集梗概\n\n${g3}`),
            },
            {
                name: "04-剧本正文全本.md",
                content: purifyDeliveryText(g4),
            },
            {
                name: "05-创作与合规说明.md",
                content: `# ${project.name}：创作与合规说明\n\n- 题材类型：${project.genre}\n- 自动检查结果见交付自检清单。内容合规与备案要求需由制作方人工核实。\n`,
            },
        ];

        for (const item of deliveryFiles) {
            await store.writeProjectFile(projectId, `07-交付包/${item.name}`, `${item.content.trim()}\n`);
        }

        const validation = await runDramaValidation(projectDir, {
            kind: "delivery",
            targetPath: "07-交付包",
        });

        await store.writeProjectFile(
            projectId,
            "07-交付自检清单.md",
            `# 07 交付自检清单\n\n- [x] 五件套文件已自动打包至 07-交付包/\n- [${validation.passed ? "x" : " "}] check_delivery.py 净化检查（exit=${validation.exitCode}）\n`,
        );

        const updated = await markGateExecution(store, projectId, gate, validation);
        return {
            gate,
            outputFile: "07-交付包/01-故事梗概与亮点.md",
            summary: `已生成 07-交付包 五件套并运行净化校验（${validation.passed ? "PASS" : "FAIL"}）`,
            project: updated,
            validation,
        };
    }

    if (gate === "G7B") {
        const shotDuration: 15 | 30 = options.shotDuration ?? project.d3ShotDuration ?? 15;
        const packsPerEp = seconds / shotDuration;
        const script = await readIfExists(store, projectId, "04-剧本正文/剧本正文.md");
        const episodes = splitScriptIntoEpisodes(script);
        const sections: string[] = [
            `# ${project.name} 文字分镜表`,
            "",
            `- 单个分镜时长：${shotDuration}秒`,
            `- 每集分镜数：${packsPerEp} 个（一个分镜对应下游一个视频提示词）`,
            "",
        ];
        let globalIndex = 0;
        for (const ep of episodes) {
            const prompt = [
                `你是短剧分镜导演。请将《第 ${ep.epNum} 集》剧本拆分为 ${packsPerEp} 个连续的 ${shotDuration} 秒文字分镜（完整覆盖本集开篇钩子、冲突推进到结尾卡点）。`,
                "每个分镜必须严格以如下二级标题开头，且编号从 1 开始递增：",
                `## 分镜 1（第${ep.epNum}集 · ${shotDuration}秒）`,
                "每个分镜正文包含：视觉风格、出场资产（如 @角色_主角.png、@场景_主场景.png）、景别与运镜、画面动作流程、台词与音效。",
                `\n【第 ${ep.epNum} 集剧本】：\n${ep.text}`,
            ].join("\n");
            const raw = await checkpoint(prompt, text => {
                const bodies = text.split(/^##\s*分镜\s*\d+[^\n]*/gm).slice(1);
                if (bodies.length !== packsPerEp || bodies.some(body => !body.trim()))
                    throw new DramaGateError("INVALID_STORYBOARD", `第 ${ep.epNum} 集分镜不完整，请继续执行`, 422);
            });
            const epMatches = [...raw.matchAll(/(?:^|\n)##\s*分镜\s*\d+[^\n]*/g)];
            if (epMatches.length !== packsPerEp) {
                throw new DramaGateError("INVALID_STORYBOARD", `第 ${ep.epNum} 集应有 ${packsPerEp} 个分镜，实际返回 ${epMatches.length} 个`, 422);
            }
            for (const [i, match] of epMatches.entries()) {
                const body = raw.slice(match.index! + match[0].length, epMatches[i + 1]?.index).trim();
                if (!body) throw new DramaGateError("INVALID_STORYBOARD", `第 ${ep.epNum} 集分镜 ${i + 1} 为空`, 422);
                globalIndex += 1;
                sections.push(`## 分镜 ${globalIndex}（第${ep.epNum}集 · ${shotDuration}秒）`, "", body, "");
            }
        }
        await store.writeProjectFile(projectId, "08-AI制作衔接/文字分镜表.md", `${sections.join("\n").trim()}\n`);
        const saved = await store.getProject(projectId);
        saved.d3ShotDuration = shotDuration;
        await store.saveProject(saved);
        const updated = await markGateExecution(store, projectId, gate);
        return {
            gate,
            outputFile: "08-AI制作衔接/文字分镜表.md",
            summary: `已按单个分镜 ${shotDuration} 秒拆出 ${globalIndex} 个文字分镜（请审核放行后进入 G8 生成视频提示词）`,
            project: updated,
        };
    }

    if (gate === "G8") {
        const track = options.track === "S" ? "S" : "J";
        const shotDuration: 15 | 30 = options.shotDuration ?? project.d3ShotDuration ?? 15;
        const storyboardMd = await readIfExists(store, projectId, "08-AI制作衔接/文字分镜表.md");
        const storyboardSections = parseStoryboardSections(storyboardMd);
        const script = await readIfExists(store, projectId, "04-剧本正文/剧本正文.md");
        const episodes = splitScriptIntoEpisodes(script);
        if (storyboardMd.trim() || project.d3ShotDuration) {
            verifyStoryboard(project, storyboardSections, episodes);
        }
        const useModel = Boolean(options.model?.groupId && options.model.model && options.model.scriptId);
        if (!useModel) {
            throw new DramaGateError("MODEL_REQUIRED", "运行 G8 生成分镜提示词前，请先选择文本模型", 400);
        }
        await requireD3Spend(store, projectId);
        const d3TrackRel = d3TrackSubDir(track);
        const d3RootAbs = path.join(projectDir, d3TrackRel);
        await mkdir(d3RootAbs, { recursive: true });

        const draft = await mkdtemp(path.join(projectDir, `D3-${track}-草稿-`));
        const outputDir = path.basename(draft);

        const durations: number[] = [];
        let firstPromptRelPath = "";

        if (storyboardSections.length > 0) {
            for (const section of storyboardSections) {
                const dur = section.duration;
                const segSec = dur === 30 ? 6 : 3;
                const aiPrompt = [
                    `你是 AI 视频提示词导演。请严格根据以下【单个文字分镜】，将其转化为 1 个 ${dur} 秒视频生成提示词包（拆为 5 段，每段 ${segSec} 秒）。`,
                    "请只输出合法 JSON 对象（不要输出解释文字），结构如下：",
                    `{ "visualStyle": "本段 9:16 竖屏电影视觉风格与布光描述", "shots": ["第1段画面描述，包含 @角色_主角.png 和 @场景_主场景.png", "第2段...", "第3段...", "第4段...", "第5段..."] }`,
                    "要求：每段描述 40–150 字，画面具象可拍，且必须使用 `@角色_主角.png` 和 `@场景_主场景.png` 引用资产，严禁出现 `### 景别`、`镜头目的：`、`Gate`、`TODO` 等字样。",
                    `\n【分镜 ${section.index}（第 ${section.epNum} 集 · ${dur} 秒）】：\n${section.body.slice(0, 3500)}`,
                ].join("\n");
                await requireD3Spend(store, projectId);
                const parsePack = (text: string) => {
                    const parsed = parseJsonFromAi(text);
                    const packObj = (Array.isArray(parsed) ? parsed[0] : parsed) as { visualStyle?: unknown; shots?: unknown[] } | null;
                    const shots = Array.isArray(packObj?.shots) ? packObj.shots.map(extractShotText).filter(Boolean) : [];
                    if (shots.length !== 5) throw new DramaGateError("INVALID_STORYBOARD", `分镜 ${section.index} 需要 5 条有效分镜段，请重试`, 422);
                    return { packObj, shots };
                };
                const { packObj, shots } = parsePack(await checkpoint(aiPrompt, parsePack));
                durations.push(dur);
                const packName = `镜头${durations.length}-${dur}秒`;
                const packRelDir = `${outputDir}/${packName}`;
                const packAbsDir = path.join(projectDir, packRelDir);
                await mkdir(packAbsDir);
                await writeFile(path.join(packAbsDir, "角色_主角.png"), PLACEHOLDER_PNG);
                await writeFile(path.join(packAbsDir, "场景_主场景.png"), PLACEHOLDER_PNG);

                const md = track === "S"
                    ? buildTrackSMarkdown({
                        epNum: section.epNum,
                        packIndex: durations.length,
                        duration: dur,
                        visualStyle: String(packObj?.visualStyle ?? ""),
                        shots,
                    })
                    : buildTrackJMarkdown({
                        epNum: section.epNum,
                        packIndex: durations.length,
                        duration: dur,
                        visualStyle: String(packObj?.visualStyle ?? ""),
                        shots,
                    });

                const promptRelPath = `${packRelDir}/视频生成提示词.md`;
                await store.writeProjectFile(projectId, promptRelPath, md);
                if (!firstPromptRelPath) firstPromptRelPath = promptRelPath;
            }
        } else {
            const packsPerEp = seconds / shotDuration;
            for (const ep of episodes) {
                const aiPrompt = [
                    `你是 AI 影视分镜导演。请将以下《第 ${ep.epNum} 集》完整剧本拆分为 ${packsPerEp} 个连续的 ${shotDuration} 秒视频生成包（共 ${seconds} 秒，完整覆盖本集开篇钩子、冲突推进到结尾卡点，不要遗漏剧情）。`,
                    "每个包拆分为 5 段镜头（shots 数组长度必须为 5）。",
                    "请只输出合法 JSON 数组（不要输出解释文字），结构如下：",
                    "[",
                    '  { "visualStyle": "本段 9:16 竖屏电影视觉风格与布光描述", "shots": ["第1段画面描述，包含 @角色_主角.png 和 @场景_主场景.png", "第2段...", "第3段...", "第4段...", "第5段..."] }',
                    "]",
                    "要求：每条镜头描述 40–150 字，画面具象可拍，且必须使用 `@角色_主角.png` 和 `@场景_主场景.png` 引用资产，严禁出现 `### 景别`、`镜头目的：`、`Gate`、`TODO` 等字样。",
                    `\n【第 ${ep.epNum} 集剧本】：\n${ep.text.slice(0, 3500)}`,
                ].join("\n");
                await requireD3Spend(store, projectId);
                const raw = await checkpoint(aiPrompt, text => {
                    const packs = parseJsonFromAi(text);
                    if (!Array.isArray(packs) || packs.length !== packsPerEp) throw new DramaGateError("INVALID_STORYBOARD", "请重试当前集", 422);
                });
                const parsed = parseJsonFromAi(raw);
                if (!Array.isArray(parsed) || parsed.length < packsPerEp) {
                    throw new DramaGateError("INVALID_STORYBOARD", `第 ${ep.epNum} 集分镜模型未返回完整的 ${packsPerEp} 个镜头包，请重试`, 422);
                }
                const epPacks = parsed as Array<{ visualStyle?: unknown; shots?: unknown[] }>;

                for (let p = 0; p < packsPerEp; p += 1) {
                    durations.push(shotDuration);
                    const packName = `镜头${durations.length}-${shotDuration}秒`;
                    const packRelDir = `${outputDir}/${packName}`;
                    const packAbsDir = path.join(projectDir, packRelDir);
                    await mkdir(packAbsDir);
                    await writeFile(path.join(packAbsDir, "角色_主角.png"), PLACEHOLDER_PNG);
                    await writeFile(path.join(packAbsDir, "场景_主场景.png"), PLACEHOLDER_PNG);

                    const packData = epPacks[p] ?? {};
                    const shots = Array.isArray(packData.shots) ? packData.shots.map(extractShotText).filter(Boolean) : [];
                    if (shots.length < 5) {
                        throw new DramaGateError("INVALID_STORYBOARD", `第 ${ep.epNum} 集第 ${p + 1} 个镜头包仅返回 ${shots.length} 条有效分镜（需 5 条），请重试`, 422);
                    }
                    const md = track === "S"
                        ? buildTrackSMarkdown({
                            epNum: ep.epNum,
                            packIndex: durations.length,
                            duration: shotDuration,
                            visualStyle: String(packData.visualStyle ?? ""),
                            shots,
                        })
                        : buildTrackJMarkdown({
                            epNum: ep.epNum,
                            packIndex: durations.length,
                            duration: shotDuration,
                            visualStyle: String(packData.visualStyle ?? ""),
                            shots,
                        });

                    const promptRelPath = `${packRelDir}/视频生成提示词.md`;
                    await store.writeProjectFile(projectId, promptRelPath, md);
                    if (!firstPromptRelPath) firstPromptRelPath = promptRelPath;
                }
            }
        }

        if (track === "S") {
            const project = await store.getProject(projectId);
            await store.writeProjectFile(projectId, `${outputDir}/BGM_Cue_Sheet.md`, buildTrackSBgmCueSheet(project.name, durations));
        }

        const validation = await runDramaValidation(projectDir, {
            kind: "d3",
            targetPath: outputDir,
            track,
        });
        if (!validation.passed || (await readdir(d3RootAbs)).length > 0) {
            return {
                gate, outputFile: firstPromptRelPath, validation, project: await store.getProject(projectId),
                summary: `已保存到 ${outputDir}（轨道 ${track}，校验 exit=${validation.exitCode}），当前镜头包和门禁状态保持不变`,
            };
        }
        // Windows requires an absent destination. rmdir refuses non-empty directories.
        await rmdir(d3RootAbs);
        await rename(draft, d3RootAbs);
        validation.targetPath = d3TrackRel;
        const updated = await markGateExecution(store, projectId, gate, validation);
        updated.d3Track = track;
        await store.saveProject(updated);
        return {
            gate,
            outputFile: firstPromptRelPath.replace(outputDir, validation.targetPath),
            summary: `已按 ${episodes.length} 集剧本在轨道 ${track} 拆出 ${durations.length} 个镜头包（共 ${durations.reduce((sum, duration) => sum + duration, 0)} 秒）并完成 G8 全量校验（exit=${validation.exitCode}）`,
            project: updated,
            validation,
        };
    }

    throw new DramaGateError("UNSUPPORTED_GATE", `暂不支持自动执行门禁: ${gate}`, 400);
}
