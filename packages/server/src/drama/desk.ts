import path from "node:path";
import { stat } from "node:fs/promises";
import { episodeNumber, inspectScript, replaceEpisode, tokenize } from "@infinite-canvas/shared/drama-script";
import { CANON_FILE, checkCanonContinuity } from "./canon.js";
import { DramaGateError } from "./gates.js";
import { digest, scriptFile } from "./writing.js";
import { checkBase, indexed, metadata, persist, revision, scriptPath } from "./revisions.js";
import type { DramaWorkspaceStore } from "./workspace.js";
import type { ModelSelection } from "./runner.js";
import type { ValidationRunSummary } from "./types.js";

interface Input {
    action: string;
    base: string;
    text: string;
    no: number;
    locked: boolean;
    issue: string;
    ids?: string[];
    id: string;
    model?: ModelSelection;
    instruction: string;
    range?: [number, number];
    source: string;
    note: string;
}
function requireValid(ok: unknown, message: string): asserts ok {
    if (!ok) throw new DramaGateError("DESK", message, 422);
}
function sourceFor(source: string, card: string, notes: string) {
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
    return notes ? "未能唯一映射，以下为完整分章记录\n" + notes : source;
}

function continuityBlocks(canon: string, text: string) {
    const report = checkCanonContinuity(canon, text, { report: {} } as ValidationRunSummary).report as {
        blocks?: unknown[];
    };
    return report.blocks ?? [];
}

export async function desk(
    store: DramaWorkspaceStore,
    id: string,
    input: Input,
    model: (prompt: string) => Promise<string>,
) {
    const project = await store.getProject(id),
        dir = store.getProjectDir(id);
    const { action, no } = input;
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
    if (action === "save") {
        requireValid(typeof input.text === "string", "正文无效");
        const source = ["采用候选", "历史恢复", "自动保存", "手动保存"].includes(input.source) ? input.source : "编辑";
        const canon = await read(CANON_FILE);
        if (text !== input.text)
            await store.writeProjectFile(id, scriptFile, input.text, "editor", {
                base: input.base,
                source,
                note: input.note,
                model: input.model?.model,
            });
        return {
            base: digest(input.text),
            ledger: continuityBlocks(canon, input.text),
            savedAt: (await stat(await scriptPath(dir))).mtime.toISOString(),
            ...(await metadata(dir)),
            project: await store.getProject(id),
        };
    }
    const episodes = indexed(text),
        ep = episodes.find((e) => e.no === no);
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
    if (action === "load") {
        return {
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
    requireValid(action === "generate" || action === "audit", "未知任务");
    const card = indexed(cards).find((e) => e.no === no)?.body;
    requireValid(Number.isSafeInteger(no) && no > 0 && (ep || card), "请先为目标集生成故事卡");
    if (action === "generate") {
        requireValid(!meta.locked.includes(no) && !project.upstreamReadOnly, "本集或项目已锁定");
        requireValid(
            !project.reconcileScript && !Object.values(project.gates).some((g) => g.status === "ESCALATED"),
            "请先解冻或核对新版故事卡",
        );
        if (!ep) requireValid(project.gates.G3.status === "GO", "请先审核放行故事卡");
    }
    const [setup, outline, plan, mapping, source, notes] = await Promise.all(
        [
            "01-立项评分与分流卡.md",
            "02-方向卡与两版大纲.md",
            "03-故事卡/全剧阶段大纲.md",
            "01A-改编源文本提取与拆书映射.md",
            "00-原始源文本.md",
            "01A-分章拆书记录.md",
        ].map(read),
    );
    const context = [
        "处理第 " + no + " 集。" + [project.name, project.genre, project.logline, project.tier].join(" · "),
        setup,
        "唯一锁定方向",
        project.direction,
        "备选大纲（只按锁定方向）",
        outline,
        "全剧及阶段大纲",
        plan,
        "本集故事卡",
        card,
        "原著映射",
        mapping,
        "对应原文或拆书记录",
        sourceFor(source, card ?? "", notes),
        "正典与伏笔台账",
        canon,
        "当前阶段 " + project.activeGate + " · 本集参考资产（仅用于连续性核对）",
        ...((project.references?.[project.d3Track ?? "J"] ?? [])
            .filter(row => row.match && (ep?.body.includes(row.match) || card?.includes(row.match)))
            .map(row => row.file + "：" + row.prompt)),
        "批次人物状态、身份关系、认知边界、时间线、场景道具归属和回收要求（可能滞后，以正文及正典为准；勿泄露未来信息）",
        memory,
        "前集（开头承接其结尾）",
        episodes.find((e) => e.no === no - 1)?.body,
        "后集（结尾必须导向其开头）",
        episodes.find((e) => e.no === no + 1)?.body,
        "当前正文",
        ep?.body,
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
                        typeof i.reason === "string" &&
                        typeof i.advice === "string",
                ),
            "审稿缺少可核实原文，未采信",
        );
        return { audit: data };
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
        "保留姓名、身份关系、认知、事件和既有格式。V22 独立标题 # 第 N 集，N-1 日 内 地点，下一行人物：，△动作，姓名：短台词。禁止时间码、旧名、解释和代码围栏。",
        project.tier === "1min" ? "目标450–580有效汉字，1–2场。" : "按两分钟专项审批节奏。",
        input.instruction,
        ...issues.map((i) => [i.line, i.excerpt, i.reason, i.advice].join(" ")),
        input.range
            ? "只返回以下选区的替换文本，不重复前后文。选区起止 " +
              start +
              "–" +
              end +
              "\n" +
              original.slice(start, end)
            : "仅输出目标集完整正文。",
    ].join("\n");
    const raw = (await model(prompt)).trim().replace(/^\x60{3}(?:markdown|md)?\s*|\s*\x60{3}$/gi, "");
    requireValid(raw.trim(), "模型返回为空，原文已保留");
    const body = original.slice(0, start) + raw + original.slice(end);
    const parts = indexed(body);
    requireValid(parts.length === 1 && parts[0].no === no && parts[0].start === 0, "模型返回的集号或范围错误，未采用");
    const tokens = tokenize(body);
    if (!input.range)
        requireValid(
            ["scene", "roster", "action", "dialog"].every((k) => tokens.some((t) => t.kind === k)) &&
                body.replace(/\s/g, "").length >= 200,
            "候选稿过短或缺少场头、人物、动作、台词，原稿保留",
        );
    const result = inspectScript(replaceEpisode(text, no, body), project.tier, project.genre).find((e) => e.no === no)!;
    return { body, checks: result.issues.filter((i) => i.level === "BLOCK" || i.level === "ERROR") };
}
