import { d3TrackSubDir, validReferences, type DramaReference } from "@infinite-canvas/shared/drama";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { CanvasDocument } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { Express, NextFunction, Request, Response } from "express";
import type { ModelChannel } from "@infinite-canvas/shared/channels";
import { ModelExecutionError } from "@infinite-canvas/shared/model-http";
import { builtinCallScripts } from "@infinite-canvas/model-runtime/call-scripts/builtin";
import type { SavedCallScripts } from "@infinite-canvas/model-runtime/execute";
import { desk } from "./desk.js";
import { requireD3Spend } from "./spend.js";
import { exclusive, control } from "./drama-tasks.js";
import { isScript, checkBase } from "./revisions.js";
import { digest, checkpoints, readBook } from "./writing.js";
import type { FsStorage } from "../storage/fs-storage.js";
import { applyGateTransition, DramaGateError, GATE_ORDER, resetForRevalidation } from "./gates.js";
import { PLACEHOLDER_PNG } from "./placeholder.js";
import { verifyProjectStoryboard, autofixGateValidation, callHostTextModel, runGateStep } from "./runner.js";
import { runDramaValidation } from "./validator.js";
import { DramaWorkspaceStore, resolveDramaWorkspaceRoot, resolveSafeProjectPath } from "./workspace.js";
import type { AvailableTextModel, DramaMediaAsset, DramaMediaKind, DramaTrack, GateId } from "./types.js";

function handleRoute(fn: (req: Request, res: Response) => Promise<void>) {
    return (req: Request, res: Response, next: NextFunction) => {
        const id = String(req.params.id || "").toLowerCase();
        const run = () => fn(req, res);
        const write = id && req.method !== "GET" && !req.path.endsWith("/task");
        void (write ? exclusive(id, run, req.body?.requestId) : run()).catch((error: unknown) => {
            if (error instanceof DramaGateError) {
                return void res.status(error.status).json({
                    ok: false,
                    error: { code: error.code, message: error.message },
                });
            }
            if (error instanceof ModelExecutionError) {
                return void res.status(502).json({
                    ok: false,
                    error: { code: error.code, message: error.message },
                });
            }
            next(error);
        });
    };
}

function extractJsonObject(raw: string): Record<string, unknown> {
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenced ? fenced[1].trim() : raw.trim();
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
        return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
    }
    return JSON.parse(candidate) as Record<string, unknown>;
}

export function mountDrama(app: Express, options?: { workspaceRoot?: string; fallbackDataDir?: string; storage?: FsStorage }) {
    const store = new DramaWorkspaceStore(
        options?.workspaceRoot ?? resolveDramaWorkspaceRoot(options?.fallbackDataDir),
    );

    app.post("/api/drama/projects/:id/task", handleRoute(async (req, res) => {
        res.json({ task: control(String(req.params.id).toLowerCase(), req.body?.action, req.body?.requestId) });
    }));
    app.post("/api/drama/projects/:id/desk", handleRoute(async (req, res) => {
        res.json(await desk(store, String(req.params.id), req.body, prompt => {
            if (!options?.storage) throw new DramaGateError("MODEL_REQUIRED", "文本模型不可用", 400);
            return callHostTextModel(options.storage, req.body.model, prompt);
        }));
    }));

    app.get(
        "/api/drama/text-models",
        handleRoute(async (_req, res) => {
            if (!options?.storage) {
                return void res.json({ ok: true, models: [] });
            }
            const record = await options.storage.read<ModelChannel[]>("privateChannels", "channels");
            const models: AvailableTextModel[] = [];
            for (const channel of record?.value ?? []) {
                if (!channel.baseUrl) continue;
                for (const group of channel.groups ?? []) {
                    if (!group.apiKey) continue;
                    for (const model of group.models ?? []) {
                        if (model.capability !== "text" || !model.scriptId) continue;
                        models.push({
                            channelId: channel.id,
                            channelName: channel.name,
                            groupId: group.id,
                            groupName: group.name,
                            model: model.name,
                            scriptId: model.scriptId,
                        });
                    }
                }
            }
            res.json({ ok: true, models });
        }),
    );

    app.get(
        "/api/drama/projects",
        handleRoute(async (_req, res) => {
            const projects = await store.listProjects();
            res.json({ ok: true, workspaceRoot: store.rootDir, projects });
        }),
    );

    app.post(
        "/api/drama/projects",
        handleRoute(async (req, res) => {
            const project = await store.createProject(req.body ?? {});
            const files = await store.listFiles(project.id);
            res.status(201).json({ ok: true, project, files });
        }),
    );

    app.get(
        "/api/drama/projects/:id",
        handleRoute(async (req, res) => {
            const id = String(req.params.id);
            const project = await store.getProject(id);
            const files = await store.listFiles(id);
            res.json({ ok: true, project, files, gateOrder: GATE_ORDER });
        }),
    );

    async function checkGateWork(id: string, gate: GateId) {
        const project = await store.getProject(id);
        if (GATE_ORDER.some((key) => project.gates[key].status === "ESCALATED")) {
            throw new DramaGateError("PROJECT_ESCALATED", "请先由人工审批解冻后再执行", 409);
        }
        if (!project.gates[gate] || (gate !== "G8" && project.activeGate !== gate) || !["IN_PROGRESS", "RECYCLE"].includes(project.gates[gate].status)) {
            throw new DramaGateError("GATE_NOT_ACTIVE", "仅可执行当前施工步骤，已放行请先返工", 409);
        }
    }

    app.post(
        "/api/drama/projects/:id/gates/:gate/run",
        handleRoute(async (req, res) => {
            const id = String(req.params.id);
            const gateId = String(req.params.gate).toUpperCase() as GateId;
            await checkGateWork(id, gateId);
            const result = await runGateStep(store, options?.storage, id, gateId, {
                episodeCount: req.body?.episodeCount,
                specialApprover: req.body?.specialApprover,
                confirmScript: req.body?.confirmScript === true,
                acceptDraft: req.body?.acceptDraft === true,
                model: req.body?.model,
                track: req.body?.track,
                shotDuration: req.body?.shotDuration === 30 || req.body?.shotDuration === 15 ? req.body.shotDuration : undefined,
            });
            const files = await store.listFiles(id);
            res.json({ ok: true, ...result, files });
        }),
    );

    app.post(
        "/api/drama/projects/:id/gates/:gate/autofix",
        handleRoute(async (req, res) => {
            const id = String(req.params.id);
            const gateId = String(req.params.gate).toUpperCase() as GateId;
            await checkGateWork(id, gateId);
            const result = await autofixGateValidation(store, options?.storage, id, gateId, {
                model: req.body?.model,
                track: req.body?.track,
            });
            const files = await store.listFiles(id);
            res.json({ ok: true, ...result, files });
        }),
    );

    app.post(
        "/api/drama/projects/:id/gates/:gate/transition",
        handleRoute(async (req, res) => {
            const id = String(req.params.id);
            const gateId = String(req.params.gate).toUpperCase() as GateId;
            const current = await store.getProject(id);
            if (req.body?.action === "go" && gateId === "G7B") await verifyProjectStoryboard(store, current);
            if (req.body?.action === "go" && gateId === "G4" && current.reconcileScript)
                throw new DramaGateError("STALE", "请先执行 G4 核对新版故事卡与已有正文", 409);
            const updated = applyGateTransition(current, gateId, req.body ?? {});
            if (req.body?.action === "go" && gateId === "G2") {
                const choice = req.body.direction;
                if (typeof choice !== "string" || !choice.trim()) throw new DramaGateError("DIRECTION", "请选择并锁定创作方向");
                updated.direction = choice.trim();
            }
            if (req.body?.action === "go" && ["G4", "G6", "G7"].includes(gateId)) {
                const validation = await runDramaValidation(store.getProjectDir(id), {
                    kind: gateId === "G7" ? "delivery" : "g4", tier: current.tier,
                });
                if (!validation.passed) {
                    current.gates[gateId].validationPassed = false;
                    current.lastValidation = validation;
                    await store.saveProject(current);
                    throw new DramaGateError("RECHECK", "当前文件复检失败，请查看校验报告", 409);
                }
                updated.lastValidation = validation;
            }
            if (gateId === "G8" && req.body?.action === "go") {
                const validation = await runDramaValidation(store.getProjectDir(id), { kind: "d3", track: current.d3Track });
                if (!validation.passed) {
                    current.lastValidation = validation;
                    current.gates.G8.validationPassed = false;
                    await store.saveProject(current);
                    throw new DramaGateError("GATE_REQUIREMENTS_UNMET", "当前轨道镜头包复检失败，请重新校验并修复", 409);
                }
                updated.lastValidation = validation;
            }
            await store.saveProject(updated);
            const files = await store.listFiles(id);
            res.json({ ok: true, project: updated, files });
        }),
    );

    app.get(
        "/api/drama/projects/:id/files",
        handleRoute(async (req, res) => {
            const id = String(req.params.id);
            const relPath = String(req.query.path ?? "");
            if (!relPath) {
                const files = await store.listFiles(id);
                return void res.json({ ok: true, files });
            }
            const file = await store.readProjectFile(id, relPath);
            res.json({ ok: true, file: { ...file, base: digest(file.content) } });
        }),
    );

    app.put(
        "/api/drama/projects/:id/files",
        handleRoute(async (req, res) => {
            const id = String(req.params.id);
            const relPath = String(req.body?.path ?? "");
            const content = String(req.body?.content ?? "");
            const before = await store.readProjectFile(id, relPath);
            if (before.path.split("/").some(part => part.startsWith("."))) throw new DramaGateError("PRIVATE", "内部状态只读", 403);
            const project = await store.getProject(id);
            if (isScript(before.path) || req.body?.base !== undefined) checkBase(before.content, req.body?.base);
            const owner = [
                ["00-", "G1"], ["01-", "G1"], ["01A-", "G1A"], ["02-", "G2"], ["03-", "G3"],

                ["05-", "G5"], ["07-", "G7"], ["08-AI制作衔接/文字分镜表.md", "G7B"],
            ].find(([prefix]) => before.path.startsWith(prefix))?.[1] as GateId | undefined;
            if (before.content !== content && owner && !before.readOnly) {
                if (GATE_ORDER.some(key => project.gates[key].status === "ESCALATED")) throw new DramaGateError("FROZEN", "请先解冻", 409);
                if (owner === "G3") project.reconcileScript = true;
                const record = project.gates[owner];
                if (record.status === "GO") {
                    resetForRevalidation(project, owner, new Date().toISOString());
                    record.executed = !before.path.startsWith("00-") && owner !== "G4";
                }
                if (before.path.startsWith("00-")) record.executed = false;
                record.validationPassed = undefined;
                project.lastValidation = undefined;
                await store.saveProject(project);
            }
            const saved = await store.writeProjectFile(id, relPath, content, "editor", { source: "文件编辑", base: req.body?.base });
            res.json({ ok: true, saved });
        }),
    );

    app.post(
        "/api/drama/projects/:id/validate",
        handleRoute(async (req, res) => {
            const id = String(req.params.id);
            const project = await store.getProject(id);
            const projectDir = store.getProjectDir(id);
            const validation = await runDramaValidation(projectDir, {
                kind: req.body?.kind,
                targetPath: req.body?.targetPath,
                tier: project.tier,
                track: req.body?.track ?? project.d3Track,
                maxShotDuration: req.body?.maxShotDuration,
            });
            if (validation.kind === "d3" && validation.targetPath !== "08-AI制作衔接" &&
                validation.targetPath !== d3TrackSubDir(project.d3Track ?? "J")) {
                res.json({ ok: true, validation, project });
                return;
            }
            project.lastValidation = validation;
            if (req.body?.kind === "g4") {
                if (project.activeGate === "G4" || project.gates.G4.status === "IN_PROGRESS" || project.gates.G4.status === "RECYCLE") {
                    project.gates.G4.validationPassed = validation.passed;
                }
                if (project.activeGate === "G6" || project.gates.G6.status === "IN_PROGRESS" || project.gates.G6.status === "RECYCLE") {
                    project.gates.G6.validationPassed = validation.passed;
                }
            } else if (req.body?.kind === "delivery") {
                project.gates.G7.validationPassed = validation.passed;
            } else if (req.body?.kind === "d3") {
                project.gates.G8.validationPassed = validation.passed;
                if (validation.passed && ["IN_PROGRESS", "RECYCLE"].includes(project.gates.G8.status)) project.gates.G8.executed = true;
            }
            project.updatedAt = validation.executedAt;
            await store.saveProject(project);
            res.json({ ok: true, validation, project });
        }),
    );

    app.post(
        "/api/drama/projects/:id/extract-summary",
        handleRoute(async (req, res) => {
            if (!options?.storage) {
                throw new DramaGateError("STORAGE_UNAVAILABLE", "宿主存储未就绪，无法读取模型渠道", 500);
            }
            const id = String(req.params.id);
            const project = await store.getProject(id);
            const groupId = String(req.body?.groupId ?? "");
            const model = String(req.body?.model ?? "");
            const scriptId = String(req.body?.scriptId ?? "");
            if (!groupId || !model || !scriptId) {
                throw new DramaGateError("MODEL_REQUIRED", "请先在宿主「设置 → 渠道」配置文本模型并选择要使用的模型", 400);
            }

            await checkGateWork(id, "G1");
            let sourceText = String(req.body?.text ?? "").trim();
            const filePath = String(req.body?.filePath ?? "").trim();
            if (!sourceText && filePath) {
                const file = await store.readProjectFile(id, filePath);
                sourceText = file.content.trim();
            }
            if (!sourceText) {
                throw new DramaGateError("SOURCE_TEXT_REQUIRED", "请先粘贴或上传剧本/小说原文后再执行 AI 提炼", 400);
            }

            // Persist latest pasted raw text to 00-原始源文本.md when text is supplied directly
            if (String(req.body?.text ?? "").trim() && !project.upstreamReadOnly) {
                await store.writeProjectFile(id, "00-原始源文本.md", `# 00 原始源文本\n\n${sourceText}\n`);
            }

            const selection = { groupId, model, scriptId };
            const generate = checkpoints(store.getProjectDir(id), ["book", selection], prompt => callHostTextModel(options.storage!, selection, prompt));
            const { summary: excerpt } = await readBook(sourceText.replace(/^# 00 原始源文本\s*/, ""), generate);
            const prompt = [
                "你是专业短剧立项责编。请阅读以下剧本或小说原文片段，提炼立项摘要，并且只输出合法 JSON，不要输出其他解释文字。",
                "JSON 字段要求：",
                '{ "genre": "细分题材（如现代都市逆袭/古装权谋/悬疑反转，10字以内）", "logline": "一句话梗概与核心钩子（40-90字，包含主角困境、反转与爽点）", "hooks": ["开篇钩子1", "核心反转2", "付费卡点3"], "characters": ["角色名：定位与核心反差"] }',
                "",
                "【原文内容】：",
                excerpt,
            ].join("\n");

            const rawText = await callHostTextModel(options.storage, selection, prompt);
            let parsed: Record<string, unknown>;
            try {
                parsed = extractJsonObject(rawText);
            } catch {
                throw new DramaGateError("AI_PARSE_FAILED", `模型返回内容无法解析为 JSON，请重试。原始返回片段：${rawText.slice(0, 200)}`, 502);
            }

            const genre = String(parsed.genre ?? "").trim() || project.genre;
            const logline = String(parsed.logline ?? "").trim() || project.logline;
            const hooks = Array.isArray(parsed.hooks) ? parsed.hooks.map(String).filter(Boolean) : [];
            const characters = Array.isArray(parsed.characters) ? parsed.characters.map(String).filter(Boolean) : [];

            project.genre = genre;
            project.logline = logline;
            project.gates.G1.executed = false;
            project.updatedAt = new Date().toISOString();
            await store.saveProject(project);

            // Sync extracted summary into 01-立项评分与分流卡.md when upstream is writable
            if (!project.upstreamReadOnly) {
                const cardLines = [
                    "# 01 立项评分与分流卡",
                    "",
                    `- 项目名称：${project.name}`,
                    `- 来源模式：${project.sourceMode}`,
                    `- 时长档位：${project.tier}`,
                    `- 细分题材（AI提炼）：${genre}`,
                    `- 一句话梗概与钩子（AI提炼）：${logline}`,
                    `- 当前门禁：${project.activeGate}`,
                    "",
                    "## AI 提炼核心钩子",
                    ...(hooks.length > 0 ? hooks.map((h) => `- ${h}`) : ["- 待补充"]),
                    "",
                    "## AI 提炼核心人物",
                    ...(characters.length > 0 ? characters.map((c) => `- ${c}`) : ["- 待补充"]),
                    "",
                    "## 立项九宫格与分流结论",
                    "",
                    "- [ ] 核心爽点与受众确认",
                    "- [ ] 商业化钩子与付费卡点规划",
                    "- [ ] G1 人工拍板结论：待评审",
                    "",
                ];
                await store.writeProjectFile(id, "01-立项评分与分流卡.md", cardLines.join("\n"));
            }

            const files = await store.listFiles(id);
            res.json({
                ok: true,
                project,
                files,
                summary: { genre, logline, hooks, characters },
            });
        }),
    );

    app.post(
        "/api/drama/projects/:id/d3/assets/suggest",
        handleRoute(async (req, res) => {
            const { track, asset, instruction, model } = req.body ?? {};
            const rows: unknown = [asset];
            if (!validReferences(rows) || typeof instruction !== "string" || !instruction.trim() ||
                ![model?.groupId, model?.model, model?.scriptId].every(v => typeof v === "string" && v.trim())) {
                throw new DramaGateError("INVALID_SUGGESTION", "请核对资产、改写要求和模型", 400);
            }
            const project = await store.getProject(String(req.params.id));
            if (track !== (project.d3Track ?? "J")) throw new DramaGateError("TRACK_CHANGED", "制作轨道已切换", 409);
            if (!options?.storage) throw new DramaGateError("MODEL_REQUIRED", "文本模型不可用", 400);
            await requireD3Spend(store, project.id);
            const prompt = (await callHostTextModel(options.storage, model, [
                "按要求调整一项短剧参考图设定。保持角色身份、场景与道具连续性，只返回新的设定提示词。",
                project.name, project.genre, project.logline, "制作轨道 " + track,
                rows[0].file, rows[0].prompt, instruction,
            ].join("\n"))).trim();
            if (!prompt) throw new DramaGateError("EMPTY_SUGGESTION", "没有返回设定提示词", 422);
            res.json({ prompt });
        }),
    );

    app.post(
        "/api/drama/projects/:id/d3/assets",
        handleRoute(async (req, res) => {
            const { track, base, assets } = req.body ?? {};
            if ((track !== "S" && track !== "J") || !validReferences(base) || !validReferences(assets)) {
                throw new DramaGateError("INVALID_ASSETS", "请检查参考图文件名、重复项与提示词", 400);
            }
            const project = await store.getProject(String(req.params.id));
            const key: DramaTrack = track;
            const current = project.references?.[key] ?? [];
            if (current.length !== base.length || current.some((row, i) =>
                row.file !== base[i].file || row.prompt !== base[i].prompt || row.match !== base[i].match)) {
                throw new DramaGateError("STALE_ASSETS", "资产已变动，请刷新后重新核对", 409);
            }
            project.references ??= {};
            project.references[key] = assets.map(({ file, prompt, match }: DramaReference) => ({ file, prompt, match }));
            project.updatedAt = new Date().toISOString();
            await store.saveProject(project);
            res.json({ ok: true, project });
        }),
    );

    app.post(
        "/api/drama/projects/:id/d3/canvas",
        handleRoute(async (req, res) => {
            const canvasId = req.body?.canvasId;
            if (typeof canvasId !== "string" || !canvasId.trim()) {
                throw new DramaGateError("INVALID_CANVAS_ID", "缺少画布 ID", 400);
            }
            const project = await store.getProject(String(req.params.id));
            const canvas = (await options?.storage?.read<CanvasDocument>("projects", canvasId))?.value;
            if (!canvas || canvas.id !== canvasId) {
                throw new DramaGateError("CANVAS_NOT_FOUND", "画布尚未保存", 404);
            }
            const track: DramaTrack = req.body.track;
            if ((track !== "S" && track !== "J") || track !== (project.d3Track ?? "J")) {
                throw new DramaGateError("TRACK_CHANGED", "请刷新后重新核对制作轨道", 409);
            }
            project.d3Canvases ??= {};
            if (project.d3CanvasId) {
                const old = (await options?.storage?.read<CanvasDocument>("projects", project.d3CanvasId))?.value;
                const original = old?.nodes.find(n => n.metadata?.dramaRole === "episode-script")?.metadata?.dramaTrack;
                if (original !== "J" && original !== "S") throw new DramaGateError("CANVAS_CONFLICT", "请先恢复原轨道画布", 409);
                project.d3Canvases[original] = project.d3CanvasId;
                delete project.d3CanvasId;
            }
            if ((project.d3Canvases[track] ?? null) !== req.body.previous ||
                canvas.title !== `【短剧】${project.name} · D3-4 · ${track}` ||
                !canvas.nodes.some(n => n.metadata?.dramaRole === "episode-script" &&
                    n.metadata.dramaTrack === track && n.metadata.dramaProjectId === project.id) ||
                (await store.listProjects()).some(item => item.d3CanvasId === canvasId ||
                    Object.values(item.d3Canvases ?? {}).includes(canvasId))) {
                throw new DramaGateError("CANVAS_CONFLICT", "画布与短剧项目不匹配或关联已变化，请刷新", 409);
            }
            project.d3Canvases[track] = canvasId;
            await store.saveProject(project);
            res.json({ ok: true, project });
        }),
    );

    app.post(
        "/api/drama/projects/:id/d3/authorize",
        handleRoute(async (req, res) => {
            const id = String(req.params.id);
            const project = await store.getProject(id);
            const authorized = req.body?.authorized;
            if (typeof authorized !== "boolean") {
                throw new DramaGateError("INVALID_AUTHORIZATION", "消费授权必须为布尔值", 400);
            }
            if (authorized && (project.gates.G7B.status !== "GO" || !project.d3Enabled || ["LOCKED", "ESCALATED"].includes(project.gates.G8.status))) {
                throw new DramaGateError(
                    "D3_SPEND_LOCKED",
                    "请先放行 G7B 并启动 G8，再开启消费授权",
                    409,
                );
            }
            project.d3SpendAuthorized = authorized;
            project.updatedAt = new Date().toISOString();
            await store.saveProject(project);
            res.json({ ok: true, project });
        }),
    );

    app.post(
        "/api/drama/projects/:id/d3/track",
        handleRoute(async (req, res) => {
            const track = req.body?.track;
            if (track !== "S" && track !== "J") {
                throw new DramaGateError("INVALID_TRACK", "轨道必须为 S 或 J", 400);
            }
            const project = await store.getProject(String(req.params.id));
            if ((project.d3Track ?? "J") !== track) {
                project.gates.G8.validationPassed = undefined;
                if (project.lastValidation?.kind === "d3") project.lastValidation = undefined;
            }
            project.d3Track = track;
            project.updatedAt = new Date().toISOString();
            await store.saveProject(project);
            res.json({ ok: true, project });
        }),
    );

    app.post(
        "/api/drama/projects/:id/d3/media",
        handleRoute(async (req, res) => {
            const id = String(req.params.id);
            const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
            const kind = req.body?.kind as DramaMediaKind;
            const filePath = typeof req.body?.filePath === "string" ? req.body.filePath.trim() : "";
            const track: DramaTrack = req.body?.track === "S" ? "S" : "J";
            const canvasNodeId = typeof req.body?.canvasNodeId === "string" ? req.body.canvasNodeId.trim() || undefined : undefined;
            if (!name || !filePath || !["image", "video", "audio"].includes(kind)) {
                throw new DramaGateError("INVALID_MEDIA_ASSET", "媒体资产需要提供有效 name、kind 和 filePath", 400);
            }
            const project = await store.getProject(id);
            const absPath = resolveSafeProjectPath(store.getProjectDir(id), filePath);
            const bytes = await readFile(absPath).catch(() => {
                throw new DramaGateError("MEDIA_FILE_NOT_FOUND", `媒体文件不存在: ${filePath}`, 404);
            });
            const isPlaceholder = bytes.equals(PLACEHOLDER_PNG);
            const now = new Date().toISOString();
            const asset: DramaMediaAsset = {
                id: randomUUID(),
                name,
                kind,
                track,
                currentVersion: "V01",
                filePath,
                isPlaceholder,
                canvasNodeId,
                versions: [{ version: "V01", filePath, isPlaceholder, createdAt: now }],
                updatedAt: now,
            };
            project.mediaAssets = [...(project.mediaAssets ?? []), asset];
            project.updatedAt = now;
            await store.saveProject(project);
            res.status(201).json({ ok: true, asset, project });
        }),
    );

    app.post(
        "/api/drama/projects/:id/d3/media/:assetId/upgrade",
        handleRoute(async (req, res) => {
            const id = String(req.params.id);
            const assetId = String(req.params.assetId);
            const filePath = typeof req.body?.filePath === "string" ? req.body.filePath.trim() : "";
            const note = typeof req.body?.note === "string" ? req.body.note.trim() || undefined : undefined;
            if (!filePath) {
                throw new DramaGateError("INVALID_MEDIA_ASSET", "升版必须提供新的 filePath", 400);
            }
            const project = await store.getProject(id);
            const asset = (project.mediaAssets ?? []).find((item) => item.id === assetId);
            if (!asset) {
                throw new DramaGateError("MEDIA_ASSET_NOT_FOUND", "未找到对应媒体资产", 404);
            }
            if (asset.versions.some((v) => v.filePath === filePath)) {
                throw new DramaGateError("MEDIA_VERSION_CONFLICT", "升版必须指向新文件，不能覆盖已有只读版本", 409);
            }
            const absPath = resolveSafeProjectPath(store.getProjectDir(id), filePath);
            const bytes = await readFile(absPath).catch(() => {
                throw new DramaGateError("MEDIA_FILE_NOT_FOUND", `媒体文件不存在: ${filePath}`, 404);
            });
            if (bytes.equals(PLACEHOLDER_PNG)) {
                throw new DramaGateError("PLACEHOLDER_MEDIA_REJECTED", "占位图不能作为真实媒体升版", 400);
            }
            const nextVersion = `V${String(asset.versions.length + 1).padStart(2, "0")}`;
            const now = new Date().toISOString();
            asset.versions.push({ version: nextVersion, filePath, isPlaceholder: false, note, createdAt: now });
            asset.currentVersion = nextVersion;
            asset.filePath = filePath;
            asset.isPlaceholder = false;
            asset.updatedAt = now;
            project.updatedAt = now;
            await store.saveProject(project);
            res.json({ ok: true, asset, project });
        }),
    );
}
