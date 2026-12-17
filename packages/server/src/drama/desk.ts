import { materialBook, changeMaterial, type MaterialInput } from "./materials.js";
import { askWriter, writerKey, writerSources } from "./writer.js";
import { writingGate, createSchedule, currentSchedule, type ScheduleInput } from "./schedule.js";
import { checkTaskActive } from "./drama-tasks.js";
import { runDramaValidation, writingBatchSize } from "./validator.js";
import type { GateFinding, GateReview } from "@infinite-canvas/shared/drama-script";
import { randomUUID } from "node:crypto";
import type { RewriteWork } from "@infinite-canvas/shared/drama-script";
import path from "node:path";
import { stat } from "node:fs/promises";
import { episodeNumber, inspectScript, replaceEpisode, tokenize } from "@infinite-canvas/shared/drama-script";
import { CANON_FILE, episodeCanon, checkCanonContinuity } from "./canon.js";
import { DramaGateError } from "./gates.js";
import { digest, scriptFile } from "./writing.js";
import { checkBase, indexed, metadata, persist, revision, scriptPath, scriptWrite, selectedCandidates } from "./revisions.js";
import type { DramaWorkspaceStore } from "./workspace.js";
import type { ValidationRunSummary } from "./types.js";

interface Input extends ScheduleInput, MaterialInput {
    candidateIds?: string[];
    writerKey?: string;
    turns?: unknown;
    projectId: string;
    previous: string | null;
    body: string;
    work?: RewriteWork;
    action: string;
    text: string;
    no: number;
    locked: boolean;
    issue: string;
    ids?: string[];
    id: string;
    range?: [number, number];
    source: string;
    note: string;
}
function requireValid(ok: unknown, message: string): asserts ok {
    if (!ok) throw new DramaGateError("DESK", message, 422);
}
function sourceFor(source: string, card: string) {
    const chapter = /第\s*([〇零一二三四五六七八九十百千万两\d]+)\s*章/g;
    const ranges = [
        ...card.matchAll(
            /第?\s*([〇零一二三四五六七八九十百千万两\d]+)\s*章?(?:\s*[-—–~至到]\s*第?\s*([〇零一二三四五六七八九十百千万两\d]+))?\s*章/g,
        ),
    ];
    try {
        const heads = [...source.matchAll(new RegExp("^[ \\t#]*" + chapter.source, "gm"))];
        const sections = heads.flatMap((h, i) => {
            const number = episodeNumber(h[1]);
            return ranges.some((r) => number >= episodeNumber(r[1]) && number <= episodeNumber(r[2] || r[1]))
                ? [source.slice(h.index, heads[i + 1]?.index)]
                : [];
        });
        if (sections.length) return sections.join("\n");
    } catch {
        /* Ambiguous chapter numbers must never be guessed. */
    }
    return "";
}

function continuityBlocks(canon: string, text: string) {
    const report = checkCanonContinuity(canon, text, { report: {} } as ValidationRunSummary).report as {
        blocks?: unknown[];
    };
    return report.blocks ?? [];
}

function normalizeCandidate(raw: string, no: number) {
    const lines = raw
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map((line) => {
            let s = line.trimEnd();
            s = s.replace(/^(\s*)[-*•]\s+(?=(?:人物\s*[:：]|[△▲●]|\d+\s*[-—－]\s*\d+|场景\s*[:：]|内景|外景))/, "$1");
            s = s.replace(/^(\s*)\*\*([^*\n]+)\*\*(\s*[:：]?)/, "$1$2$3");
            s = s.replace(/^(\s*)出场人物\s*[:：]/, "$1人物：");
            return s;
        });
    const tailEnd = new RegExp(`^[ \\t]*#{0,3}[ \\t]*[（(【\\[]?第[ \\t]*${no}[ \\t]*集[ \\t]*(?:完|结束|终|完结|[（(](?:完|结束|终|完结)[）)])[）)】\\]]?[。.！!]*[ \\t]*$`);
    while (lines.length && (!lines[lines.length - 1].trim() || tailEnd.test(lines[lines.length - 1]))) lines.pop();
    return lines.join("\n").trim();
}

function formatIssueTask(i: ReturnType<typeof inspectScript>[number]["issues"][number]) {
    switch (i.code) {
        case "words":
            return `- [整集字数/${i.level}] ${i.reason}。请通过补充具体冲突动作与短促对白将本集有效汉字（动作+台词+独白中的汉字）调整到建议区间内。`;
        case "bracket":
            return `- [整集表演提示/${i.level}] ${i.reason}。请为全集至少 70% 的对白行加上简短括号表演提示，格式如 角色名（冷笑）：台词。`;
        case "colloquial":
            return `- [整集口语感/${i.level}] ${i.reason}。请在全集至少 25% 的对白行中自然融入符合角色口吻的口语语气词（如 呢、吧、呀、嘛、呗、啦、哈、啥、咋、哦）。`;
        case "punch":
            return `- [整集情绪张力/${i.level}] ${i.reason}。请让全集至少一半对白行以问号/感叹号收尾，或带有明确情绪表演提示（如 怒、厉声、震惊、哽咽）。`;
        case "switch":
            return `- [整集对白换手/${i.level}] ${i.reason}。请穿插对手反击或打断，减少同角色连续独说，使换手率达到 75% 以上。`;
        case "action":
            return `- [整集动作比例/${i.level}] ${i.reason}。请保持全集 △ 动作行数量在对白+独白总行数的 50%–140% 之间。`;
        case "os":
            return `- [整集独白占比/${i.level}] ${i.reason}。请将部分独白改为可拍动作或直接对白，使独白占比不超过 35%。`;
        case "roster":
            return `- [L${i.line} 人物表/${i.level}] ${i.reason}（原行：${i.excerpt}）。请将该发言角色名补进本场「人物：」行，或给场外声音标（画外）。`;
        case "longLine":
            return `- [L${i.line} 单句过长/${i.level}] ${i.reason}（原行：${i.excerpt}）。请用标点拆短，确保每个分句不超过 15 字。`;
        case "longRow":
            return `- [L${i.line} 整行过长/${i.level}] ${i.reason}（原行：${i.excerpt}）。请精简或拆分，确保单行台词去空白后不超过 25 字。`;
        case "abstract":
            return `- [L${i.line} 不可拍描写/${i.level}] ${i.reason}（原行：${i.excerpt}）。请改为镜头可见的动作、表情或道具变化，禁止抽象心理/气氛描写。`;
        default:
            return `- [L${i.line}/${i.level}] ${i.reason}（原行：${i.excerpt}）。修复要求：${i.advice}。`;
    }
}

/** Python counts lines from the preface for a single file, but resets at each split batch. */
function gateFindings(text: string, report: unknown): GateFinding[] {
    requireValid(report && typeof report === "object" && "blocks" in report && "warnings" in report,
        "G4 未返回完整报告，请重新校验");
    const episodes = indexed(text);
    const offsets = new Map<number, number>();
    const ranges = new Map<object, [number, number]>();
    const batches = "batches" in report && Array.isArray(report.batches) ? report.batches : [];
    let offset = text.slice(0, episodes[0]?.start).split("\n").length - 1;
    let next = 0;
    episodes.forEach((ep, index) => {
        if (episodes.length > 5 && index === next) {
            offset = 0;
            next += writingBatchSize(episodes.length - index);
            // Aggregated rows retain their identity from the original batch report.
            const batch = batches.find(b => b.episodes?.[0]?.ep_num === ep.no);
            if (batch) {
                for (const row of [...batch.blocks, ...batch.warnings]) ranges.set(row, [ep.no, next]);
            }
        }
        offsets.set(ep.no, offset);
        offset += ep.raw.split("\n").length - 1;
    });
    const findings: GateFinding[] = [];
    function append(rows: unknown, level: GateFinding["level"]) {
        requireValid(Array.isArray(rows), "G4 诊断列表无效");
        for (const row of rows) {
            requireValid(typeof row?.rule === "string" && typeof row.detail === "string", "G4 诊断内容无效");
            const no = offsets.has(row.ep) ? Number(row.ep) : 0;
            const line = no && Number.isInteger(row.line) ? row.line - (offsets.get(no) ?? 0) : 0;
            const detail = row.target ? row.target + " · " + row.detail : row.detail;
            findings.push({ no, line: line > 1 ? line : 0, level, rule: row.rule, detail,
                batch: no ? undefined : ranges.get(row) });
        }
    }
    append(report.blocks, "BLOCK");
    append(report.warnings, "WARNING");
    return findings;
}

export async function desk(
    store: DramaWorkspaceStore,
    id: string,
    input: Input,
    model: (prompt: string) => Promise<string>,
) {
    const execute = () => handleDesk(store, id, input, model);
    return ["load", "lock", "ignore", "candidate", "discard", "schedule", "clearSchedule"].includes(input.action)
        ? scriptWrite(store.getProjectDir(id), execute) : execute();
}

async function handleDesk(store: DramaWorkspaceStore, id: string, input: Input,
    model: (prompt: string) => Promise<string>, scheduled = false): Promise<object> {
    const project = await store.getProject(id),
        dir = store.getProjectDir(id);
    let { action, no } = input;
    if (action === "version") return revision(dir, input.id);
    const read = async (file: string) => {
        try {
            return (await store.readProjectFile(id, file)).content;
        } catch (e) {
            if (e instanceof DramaGateError && e.code === "FILE_NOT_FOUND") return "";
            throw e;
        }
    };
    const text = await read(scriptFile),
        meta = await metadata(dir);
    if (action !== "load") checkBase(text, input.base);
    async function contextKey() {
        const [current, canon, cards, source] = await Promise.all([
            store.getProject(id), read(CANON_FILE), read("03-故事卡/分集故事卡.md"), read("00-原始源文本.md"),
        ]);
        return writerKey(current, canon, cards, source);
    }
    async function verifyWriter() {
        if (input.projectId !== id || input.writerKey !== await contextKey())
            throw new DramaGateError("WRITER_SCOPE", "项目、阶段或资料已变化，请重新载入", 409);
        checkBase(await read(scriptFile), input.base);
        checkTaskActive();
    }
    if (action === "g4") {
        const result = await runDramaValidation(dir, { kind: "g4", tier: project.tier });
        checkBase(await read(scriptFile), input.base);
        const findings = gateFindings(text, result.report);
        return { base: input.base, passed: result.passed, findings } satisfies GateReview;
    }
    if (action === "save") {
        requireValid(typeof input.text === "string", "正文无效");
        const source = ["采用候选", "历史恢复", "自动保存", "手动保存"].includes(input.source) ? input.source : "编辑";
        const canon = await read(CANON_FILE);
        if (source === "采用候选") {
            writingGate(project);
            const key = await contextKey();
            const selected = selectedCandidates(meta, id, input.candidateIds);
            requireValid(selected.every(c => !c.writerKey || c.writerKey === key), "候选依据已变化，请重新生成");
        }
        if (text !== input.text || source === "采用候选")
            await store.writeProjectFile(id, scriptFile, input.text, "editor", {
                base: input.base,
                source,
                note: input.note,
                model: typeof input.model === "string" ? input.model : input.model?.model,
                candidateIds: source === "采用候选" ? input.candidateIds : undefined,
            });
        return {
            base: digest(input.text),
            writerKey: await contextKey(),
            ledger: continuityBlocks(canon, input.text),
            savedAt: (await stat(await scriptPath(dir))).mtime.toISOString(),
            ...(await metadata(dir)),
            project: await store.getProject(id),
        };
    }
    if (action === "schedule" || action === "clearSchedule") {
        if (action === "schedule") {
            meta.schedule = createSchedule(project, meta, input, text, await read("03-故事卡/分集故事卡.md"));
        } else {
            currentSchedule(project, meta, input, true);
            delete meta.schedule;
        }
        await persist(dir, meta);
        return { schedule: meta.schedule ?? null };
    }
    if (action === "step") {
        const plan = currentSchedule(project, meta, input);
        no = plan.targets[plan.cursor];
        if (meta.locked.includes(no) || meta.candidates.some(c => c.no === no)) {
            return scriptWrite(dir, async () => {
                const latest = await metadata(dir);
                const current = currentSchedule(await store.getProject(id), latest, input);
                checkBase(await read(scriptFile), input.base);
                checkTaskActive();
                current.skipped.push(no);
                current.cursor++;
                await persist(dir, latest);
                return { schedule: current, candidates: latest.candidates };
            });
        }
        action = "generate";
        scheduled = true;
        const goal = plan.goal === "draft" ? "根据本集故事卡首次生成完整正文" : "精修本集，保留主线与伏笔";
        input = { ...input, action, no, range: undefined, ids: undefined, instruction: goal + " " + plan.instruction };
    }
    const episodes = indexed(text),
        ep = episodes.find((e) => e.no === no);
    if (action === "discard") {
        const entries = selectedCandidates(meta, id, input.candidateIds);
        meta.candidates = meta.candidates.filter(c => !entries.includes(c));
        await persist(dir, meta);
        return { candidates: meta.candidates };
    }
    if (action === "candidate") {
        if (input.writerKey !== undefined) {
            await verifyWriter();
            writingGate(project);
        }
        requireValid(input.projectId === id && Number.isSafeInteger(no) && no > 0, "项目或集号不匹配");
        requireValid(!meta.locked.includes(no) && !project.upstreamReadOnly && !project.reconcileScript &&
            !Object.values(project.gates).some(g => g.status === "ESCALATED"), "当前项目或剧集不可修改");
        const previous = meta.candidates.find(c => c.no === no);
        if ((previous?.id ?? null) !== input.previous)
            throw new DramaGateError("CANDIDATE", "候选已更新，请重新载入", 409);
        const { body, note, work } = input;
        requireValid(typeof body === "string" && typeof note === "string", "候选内容无效");
        const parts = indexed(body);
        requireValid(parts.length === 1 && parts[0].no === no && parts[0].body === body, "候选集号或边界错误");
        const before = ep?.body ?? "";
        requireValid(before !== body, "候选与原稿相同，无需保存");
        if (work) {
            requireValid(work.no === no && typeof work.instruction === "string" &&
                (work.ids === undefined || (Array.isArray(work.ids) && work.ids.every(v => typeof v === "string"))),
                "改写任务无效");
            if (work.range !== undefined) {
                requireValid(Array.isArray(work.range) && work.range.length === 2, "选区无效");
                const [start, end] = work.range;
                requireValid(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end &&
                    end <= before.length && body.length > start + before.length - end &&
                    body.startsWith(before.slice(0, start)) && body.endsWith(before.slice(end)), "选区外正文已变化");
            }
        }
        meta.candidates = meta.candidates.filter(c => c.no !== no);
        meta.candidates.push({
            id: randomUUID(), projectId: id, no, base: input.base, before, body, note, writerKey: input.writerKey,
            model: typeof input.model?.model === "string" ? input.model.model : undefined,
            work: work ? { no, instruction: work.instruction, ids: work.ids, range: work.range } : undefined,
        });
        if (scheduled) {
            const plan = currentSchedule(project, meta, input);
            requireValid(plan.targets[plan.cursor] === no, "当前集已变化");
            checkTaskActive();
            plan.cursor++;
        }
        await persist(dir, meta);
        return { candidates: meta.candidates, schedule: meta.schedule };
    }
    if (action === "lock" || action === "ignore") {
        if (action === "lock") {
            requireValid(ep && typeof input.locked === "boolean", "只能锁定已有集");
            meta.locked = meta.locked.filter((n) => n !== no);
            if (input.locked) meta.locked.push(no);
        } else {
            requireValid(typeof input.issue === "string", "问题编号无效");
            meta.ignored = meta.ignored.includes(input.issue)
                ? meta.ignored.filter((i) => i !== input.issue)
                : meta.ignored.concat(input.issue);
        }
        await persist(dir, meta);
        return meta;
    }
    const [cards, canon, memory, review] = await Promise.all(
        ["03-故事卡/分集故事卡.md", CANON_FILE, "04-批次审稿与伏笔.md", "05-审稿与会诊记录.md"].map(read),
    );
    if (action === "materialPreview" || action === "materialSave") {
        const result = await changeMaterial(store, project, input, canon, text, cards);
        return action === "materialSave" ? { ...result, writerKey: await contextKey() } : result;
    }
    const source = await read("00-原始源文本.md");
    const key = writerKey(project, canon, cards, source);
    if (action === "load") {
        return {
            writerKey: key,
            materials: materialBook(canon),
            text,
            base: digest(text),
            savedAt: (await stat(await scriptPath(dir))).mtime.toISOString(),
            cards,
            memory,
            review,
            ledger: continuityBlocks(canon, text),
            project,
            ...meta,
        };
    }
    const query = action === "writerContext" || action === "writerAsk";
    requireValid(action === "generate" || action === "audit" || query, "未知任务");
    if (query || input.writerKey !== undefined) {
        requireValid(input.projectId === id && input.writerKey === key, "编剧上下文已变化，请重新载入");
    }
    const card = indexed(cards).find((e) => e.no === no)?.body;
    requireValid(Number.isSafeInteger(no) && no > 0 && (ep || card), "请先为目标集生成故事卡");
    if (action === "generate") {
        writingGate(project);
        requireValid(!meta.locked.includes(no) && !project.upstreamReadOnly, "本集或项目已锁定");
        requireValid(
            !project.reconcileScript && !Object.values(project.gates).some((g) => g.status === "ESCALATED"),
            "请先解冻或核对新版故事卡",
        );
        if (!ep) requireValid(project.gates.G3.status === "GO", "请先审核放行故事卡");
    }
    const sources = writerSources(no, ep?.body ?? "", card ?? "",
        episodes.find(e => e.no === no - 1)?.body ?? "",
        episodeCanon(canon, no, [card, ep?.body].join("\n")), sourceFor(source, card ?? ""), input.range);
    if (query) {
        if (action === "writerContext") return { sources };
        const scope = digest(JSON.stringify([key, input.base, no, input.range]));
        const turn = await askWriter(sources, scope, project, no, input.instruction, input.turns ?? [], model);
        await verifyWriter();
        return { sources, turn };
    }
    const context = [
        "处理第 " + no + " 集。" + [project.name, project.activeGate, project.genre, project.tier].join(" · "),
        "只按本集已知信息写作，不得把其他人物的认知当作本角色已知。倒叙按剧情时间核对。",
        ...sources.filter(s => s.id !== "selection").map(s => s.label + "\n" + s.text),
    ].join("\n");
    if (action === "audit") {
        requireValid(ep, "本集尚无正文");
        const raw = await model(
            context +
                '\n检查姓名、身份关系、认知越界、死亡离场后重现、时间、场景、道具、上下集断裂、伏笔提前揭露或超期、重复剧情台词、故事卡偏离。只输出 JSON 数组，每项 {"quote":"本集连续原文","reason":"问题及对应冲突证据","advice":"建议"}，无问题返回 []。',
        );
        let data;
        try {
            data = JSON.parse(raw.replace(/^\x60{3}json\s*|\x60{3}$/gi, ""));
        } catch {
            throw new DramaGateError("AUDIT", "审稿未返回有效 JSON，请重试", 422);
        }
        requireValid(
            Array.isArray(data) &&
                data.every(
                    (i) =>
                        typeof i?.quote === "string" &&
                        i.quote.trim() &&
                        ep.body.includes(i.quote) &&
                        typeof i.reason === "string" && i.reason.trim() &&
                        typeof i.advice === "string" && i.advice.trim(),
                ),
            "审稿缺少可核实原文，未采信",
        );
        checkBase(await read(scriptFile), input.base);
        return { base: input.base, audit: data };
    }
    const original = ep?.body ?? "";
    const issues =
        inspectScript(text, project.tier, project.genre)
            .find((e) => e.no === no)
            ?.issues.filter((i) => input.ids?.includes(i.id) && !meta.ignored.includes(i.id)) ?? [];
    requireValid(!input.ids?.length || issues.length === input.ids.length, "体检问题已变化，请重新勾选");
    const [start, end] = input.range ?? [0, original.length];
    if (input.range)
        requireValid(
            Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= original.length,
            "选区失效",
        );
    const prompt = [
        context,
        issues.length
            ? "保留主线剧情、姓名、身份关系、认知与核心伏笔；允许为修复下列体检问题扩写细节、补表演提示与调整台词句式。禁止时间码、旧名、解释、代码围栏、Markdown 加粗（**）和列表符（- / *）。"
            : "保留姓名、身份关系、认知、事件和既有格式。禁止时间码、旧名、解释、代码围栏、Markdown 加粗（**）和列表符（- / *）。",
        input.range
            ? "V22 格式：场头为 N-1 日 内 地点，下一行 人物：，动作以 △ 开头，台词为 姓名：短台词。"
            : [
                  `全篇仅在第一行写一次 # 第 ${no} 集，结尾禁止写“第 ${no} 集完”或重复集号标题。`,
                  "严格按以下 V22 纯文本格式输出：",
                  `# 第 ${no} 集`,
                  `${no}-1 日 内 地点名`,
                  "人物：角色甲、角色乙",
                  "△ 可拍摄动作描写。",
                  "角色甲（表演提示）：短台词。",
              ].join("\n"),
        project.tier === "1min" ? "目标450–580有效汉字，1–2场。" : "按两分钟专项审批节奏。",
        input.instruction,
        ...(issues.length
            ? [
                  "=== 必须逐条彻底修复的体检问题（优先消除 BLOCK / ERROR / WARNING） ===",
                  ...issues.map(formatIssueTask),
                  "=== 防回退红线（修复时必须同时守住，不得引入新扣分） ===",
                  "1. 每句台词按标点切分不超过 15 字，单行台词去空白不超过 25 字。",
                  "2. 动作行（△）只写镜头可见行为，禁止使用“空气、气氛、氛围、沉默、心中、内心、感到、情绪低落/复杂”等抽象词。",
                  "3. 全集 △ 动作行数量保持在对白与独白总行数的 50%–140% 之间。",
                  "4. 本场所有发言角色均须写入本场「人物：」行（不含场外/画外声音）。",
              ]
            : []),
        input.range
            ? "只返回以下选区的替换文本，不重复前后文。选区起止 " +
              start +
              "–" +
              end +
              "\n" +
              original.slice(start, end)
            : "仅输出目标集完整正文。",
    ].join("\n");
    const cleaned = (await model(prompt)).trim().replace(/^\x60{3}(?:markdown|md)?\s*|\s*\x60{3}$/gi, "");
    if (input.writerKey !== undefined) await verifyWriter();
    const newline = (original || text).includes("\r\n") ? "\r\n" : "\n";
    const raw = (input.range ? cleaned : normalizeCandidate(cleaned, no)).replace(/\r?\n/g, newline);
    requireValid(raw.trim(), "模型返回为空，原文已保留");
    const body = original.slice(0, start) + raw + original.slice(end);
    let parts;
    try {
        parts = indexed(body);
    } catch (e) {
        const detail = e instanceof Error ? e.message.replace(/^Error:\s*/, "") : String(e);
        throw new DramaGateError("EPISODE_ORDER", "模型返回的候选稿集号异常，未采用（" + detail + "）", 422);
    }
    requireValid(parts.length === 1 && parts[0].no === no && parts[0].start === 0, "模型返回的集号或范围错误，未采用");
    const tokens = tokenize(body);
    if (!input.range) {
        const missing: string[] = [];
        if (!tokens.some((t) => t.kind === "scene")) missing.push("场头（如 " + no + "-1 日 内 地点）");
        if (!tokens.some((t) => t.kind === "roster")) missing.push("人物行（需以 人物： 开头）");
        if (!tokens.some((t) => t.kind === "action")) missing.push("动作行（需以 △ 开头）");
        if (!tokens.some((t) => t.kind === "dialog")) missing.push("台词行（姓名：台词）");
        const chars = body.replace(/\s/g, "").length;
        if (chars < 200) missing.push("正文不足200字（当前 " + chars + " 字）");
        requireValid(!missing.length, "模型返回的候选稿未通过校验：缺少" + missing.join("、") + "，原稿保留");
    }
    if (scheduled) {
        checkTaskActive();
        return scriptWrite(dir, () => handleDesk(store, id, {
            ...input, action: "candidate", projectId: id, previous: null, no, body,
            note: input.instruction, work: { no, instruction: input.instruction },
        }, model, true));
    }
    const result = inspectScript(replaceEpisode(text, no, body), project.tier, project.genre).find((e) => e.no === no)!;
    return { body, checks: result.issues.filter((i) => i.level === "BLOCK" || i.level === "ERROR") };
}
