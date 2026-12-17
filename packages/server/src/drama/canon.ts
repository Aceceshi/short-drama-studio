import { kinds, materialsAt, clueState, type Material, type Clue } from "@infinite-canvas/shared/drama-materials";
import { scriptIndex } from "@infinite-canvas/shared/drama-script";
import { DramaGateError } from "./gates.js";
import type { ValidationRunSummary } from "./types.js";

export const CANON_FILE = "06-Canon圣经与伏笔台账.md";
export const NAME_HEADER = "| 原著姓名 | 禁用旧称谓 | 剧本新名 | 角色定位 |";
const ledgerHeader = "| 伏笔编号 | 埋设集数与场次 | 伏笔内容 | 计划回收窗口 | 最迟回收集数 | 延期原因与批准人 | 实际回收集数与场次或回删记录 | 当前状态 | 影响批次 |";
const oldLedgerHeader = "| 编号 | 埋设集数 | 伏笔内容 | 计划回收 | 当前状态 |";

export function createCanon(now: string) {
    return `# 06 Canon 圣经与伏笔台账

- Canon 版本：v1.0
- 状态截至集数：0
- 更新时间：${now}
- 更新人：系统
- 触发事件：立项

## 人物档案与禁用旧名映射

${NAME_HEADER}
| --- | --- | --- | --- |

## 伏笔台账

窗口填起止集数（如 3-5），最迟回收填集号。状态选未到期、窗口内/临近到期、部分揭示、逾期、已回收、已废弃。回收填集数与场次（如 5-1），废弃填批准人与源头回删记录。

${ledgerHeader}
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
`;
}

function cells(line: string) {
    return line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim().replace(/^`|`$/g, ""));
}

const versionLine = /^- Canon 版本：[ \t]*v(\d+)\.(\d+)(?:\.\d+)?[ \t]*$/m;

export function canonVersion(text: string) {
    return versionLine.exec(text)?.[0].split("：")[1].trim();
}

/** Ignore stale editor metadata when deciding whether prose changed. */
export function reviseCanon(previous: string, content: string, now: string, source: "G1A" | "editor") {
    const metadata = /^- (?:Canon 版本|更新时间|更新人|触发事件)：.*$/gm;
    const body = (text: string) => text.replace(/\r\n/g, "\n").replace(metadata, "");
    if (body(previous) === body(content)) return previous;
    const version = versionLine.exec(previous);
    if (!version || !versionLine.test(content)) {
        throw new DramaGateError("INVALID_CANON", "请保留 Canon 版本行", 422);
    }
    const table = nameTable(content);
    if (table || previous.includes("原著姓名")) {
        validateNames(table, source === "G1A" || nameTableHasRows(previous));
    }
    ledgerRows(content);
    const previousRows = materialRows(previous);
    const nextRows = materialRows(content);
    if (JSON.stringify(previousRows) !== JSON.stringify(nextRows.slice(0, previousRows.length))) {
        throw new DramaGateError("MATERIAL_HISTORY", "请保留既有素材记录，在素材中心追加版本", 409);
    }
    return content
        .replace(versionLine, `- Canon 版本：v${version[1]}.${Number(version[2]) + 1}`)
        .replace(/^- 更新时间：.*$/m, `- 更新时间：${now}`)
        .replace(/^- 更新人：.*$/m, `- 更新人：${source === "G1A" ? "AI 执笔" : "工作台编辑"}`)
        .replace(/^- 触发事件：.*$/m, `- 触发事件：${source === "G1A" ? "G1A 同步人物映射" : "编辑正典"}`);
}

function findTable(text: string, header: string) {
    const lines = text.split(/\r?\n/);
    const expected = cells(header).join("|");
    const headers = lines.flatMap((line, index) => line.trim().startsWith("|") && cells(line).join("|") === expected ? [index] : []);
    if (headers.length > 1) {
        if (header === materialHeader) throw new DramaGateError("MATERIAL", "请保留唯一素材表", 422);
        if (header === NAME_HEADER) throw new DramaGateError("AMBIGUOUS_NAMES", "存在多份人物映射，请先合并为一份", 422);
        throw new DramaGateError("INVALID_LEDGER", "请合并重复的伏笔台账", 422);
    }
    const start = headers[0];
    if (start === undefined) return "";
    let end = start + 1;
    while (lines[end]?.trim().startsWith("|")) end++;
    return lines.slice(start, end).join("\n");
}

function nameTable(text: string) {
    return findTable(text, NAME_HEADER);
}

function nameTableHasRows(text: string) {
    return text.split(/\r?\n/).some((line, index, lines) =>
        line.includes("原著姓名") && lines[index + 2]?.trim().startsWith("|"));
}

function validDivider(line: string | undefined, columns: number) {
    if (!line) return false;
    const values = cells(line);
    return values.length === columns && values.every((cell) => /^:?-{2,}:?$/.test(cell));
}

function validateNames(table: string, required: boolean) {
    const [, separator, ...rows] = table.split("\n");
    if ((required && !rows.length) || !validDivider(separator, 4)) {
        throw new DramaGateError("MISSING_NAMES", "G1A 缺少有效的人物改名映射表", 422);
    }
    const names = new Set<string>();
    for (const row of rows) {
        const fields = cells(row);
        const [oldName, aliases, newName] = fields;
        if (fields.length !== 4 || !oldName || !newName || ["无", "-", "不适用", "N/A"].includes(newName)) {
            throw new DramaGateError("INVALID_NAMES", "请填写原著姓名和剧本新名", 422);
        }
        const forbidden = [oldName, aliases].flatMap((field) =>
            ["", "无", "-", "不适用", "N/A"].includes(field) ? [] : field.split(/[/、,，;；\s]+/).filter(Boolean));
        for (const name of [...new Set(forbidden), newName]) {
            if (names.has(name)) throw new DramaGateError("CONFLICTING_NAMES", `姓名或称谓冲突：${name}`, 422);
            names.add(name);
        }
    }
}

/** Only replace the named table, preserving other tables and manually maintained notes. */
export function syncNames(canon: string, adaptation: string) {
    const table = nameTable(adaptation);
    validateNames(table, true);
    const normalized = canon.replace(/\r\n/g, "\n");
    const existing = nameTable(normalized);
    return existing ? normalized.replace(existing, () => table) : `${normalized.trimEnd()}\n\n## 改编新旧人名唯一映射表\n\n${table}\n`;
}

function ledgerRows(canon: string) {
    const table = findTable(canon, ledgerHeader);
    const oldTable = findTable(canon, oldLedgerHeader);
    const [, divider, ...rows] = (table || oldTable).split("\n");
    if ((table && oldTable) || !validDivider(divider, table ? 9 : 5)) {
        throw new DramaGateError("INVALID_LEDGER", "请保留唯一的伏笔台账、表头与分隔行", 422);
    }
    return rows.map((row) => {
        const fields = cells(row);
        if (table || fields.length !== 5) return fields;
        const [id, planted, clue, window, status] = fields;
        return [id, planted, clue, window, window.match(/\d+/g)?.at(-1) ?? "", "", "", status, "原批次"];
    });
}

/** Merge continuity issues into the batch report without discarding the Python checks. */
export function checkCanonContinuity(canon: string, script: string, validation: ValidationRunSummary): ValidationRunSummary {
    const end = scriptIndex(script).at(-1)?.no ?? 0;
    const issues: Array<{ rule: string; target: string; detail: string }> = [];
    const ids = new Set<string>();
    let rows: string[][] = [];
    try {
        rows = ledgerRows(canon);
        const names = nameTable(canon);
        if (names) validateNames(names, false);
    } catch (error) {
        if (!(error instanceof DramaGateError)) throw error;
        issues.push({ rule: error.code, target: CANON_FILE, detail: error.message });
    }
    for (const fields of rows) {
        const [id, planted, clue, window, deadline, approval, evidence, status, batch] = fields;
        const due = Number(/^第?\s*(\d+)\s*集?$/.exec(deadline)?.[1]);
        const range = window?.match(/\d+/g)?.map(Number) ?? [];
        let detail = "";
        if (fields.length !== 9 || !id || ids.has(id) || !planted || !clue || !range[0] ||
            range[0] > (range[1] ?? range[0]) || (range[1] ?? range[0]) > due || !due || !batch ||
            !["未到期", "窗口内/临近到期", "部分揭示", "逾期", "已回收", "已废弃"].includes(status)) {
            detail = "请检查编号唯一性、埋设、回收窗口、最迟回收集数、状态和影响批次";
        } else if (status === "已回收") {
            const recovered = /(\d+)\s*(?:集\s*第?|[-－])\s*[1-9]\d*/.exec(evidence);
            if (!recovered || Number(recovered[1]) > end) detail = "请登记已写集数内的实际回收集数与场次";
        } else if (status === "已废弃") {
            if (!approval || /^(无|-|待定|不适用)$/.test(approval) || !/回删|改写/.test(evidence)) {
                detail = "请登记废弃批准人与源头回删或改写记录";
            }
        } else if (status === "逾期" || end > due) {
            detail = `伏笔最迟应在第 ${due} 集回收，当前校验至第 ${end} 集，请提交 G5 复核`;
        }
        ids.add(id);
        if (detail) issues.push({ rule: "CANON-LEDGER", target: id || CANON_FILE, detail });
    }
    if (!issues.length) return validation;
    const report = validation.report;
    const data = report && typeof report === "object" ? report : {};
    const blocks = "blocks" in data && Array.isArray(data.blocks) ? data.blocks : [];
    return {
        ...validation, passed: false, exitCode: 2,
        report: { ...data, verdict: "BLOCK", blocks: [...blocks, ...issues] },
    };
}

const materialHeader = "| 素材ID | 类别 | 生效集 | 名称 | 别名 | 设定 | 剧情时间 | 持有或知情人 | 媒体ID | 轨道 | 参考文件 | 伏笔编号 |";

/** Only store plain cells. Reference labels are never file-system inputs. */
export function parseMaterial(value: unknown): Material {
    const invalid = () => new DramaGateError("MATERIAL", "请核对素材类型、生效集和必填项，单行内容不能含竖线或反引号", 422);
    if (!value || typeof value !== "object") throw invalid();
    const record = value as Record<string, unknown>;
    function field(key: keyof Material) {
        const v = record[key];
        if (typeof v !== "string" || /[|\r\n\x60]/.test(v)) throw invalid();
        return v.trim();
    }
    const id = field("id"), name = field("name"), detail = field("detail"), track = field("track");
    const kind = kinds.find(k => k === record.kind);
    const from = record.from;
    if (!kind || typeof from !== "number" || !Number.isSafeInteger(from) || from < 1 || !name || !detail ||
        (track !== "" && track !== "S" && track !== "J")) throw invalid();
    return { id, kind, from, name, aliases: field("aliases"), detail, time: field("time"),
        holder: field("holder"), mediaId: field("mediaId"), track, file: field("file"), clueId: field("clueId") };
}

export function materialRows(canon: string): Material[] {
    const table = findTable(canon, materialHeader);
    if (!table) return [];
    const [, divider, ...rows] = table.split("\n");
    if (!validDivider(divider, 12)) throw new DramaGateError("MATERIAL", "请保留素材表头和分隔行", 422);
    return rows.map(line => {
        const fields = cells(line);
        const [id, kind, from, name, aliases, detail, time, holder, mediaId, track, file, clueId] = fields;
        if (fields.length !== 12 || !id) throw new DramaGateError("MATERIAL", "素材记录不完整", 422);
        return parseMaterial({ id, kind, from: Number(from), name, aliases, detail, time, holder, mediaId, track, file, clueId });
    });
}

export function appendMaterial(canon: string, row: Material) {
    const newline = canon.includes("\r\n") ? "\r\n" : "\n";
    const table = findTable(canon, materialHeader).replace(/\n/g, newline);
    const entry = "| " + [row.id, row.kind, row.from, row.name, row.aliases, row.detail, row.time,
        row.holder, row.mediaId, row.track, row.file, row.clueId].join(" | ") + " |";
    if (table) return canon.replace(table, () => table + newline + entry);
    return [canon, "", "## 分集素材版本", "", materialHeader, "|" + " --- |".repeat(12), entry, ""].join(newline);
}

export function clueTimeline(canon: string): Clue[] {
    if (!canon) return [];
    const episode = (value: string) => Number(/^第?\s*(\d+)(?:\s*集|\s*[-－]|$)/.exec(value)?.[1] ?? 0);
    let rows: string[][];
    try {
        rows = ledgerRows(canon);
    } catch (e) {
        // Keep legacy projects readable. The formal continuity check still reports malformed tables.
        if (e instanceof DramaGateError && e.code === "INVALID_LEDGER") return [];
        throw e;
    }
    return rows.map(([id, planted, , , deadline, , evidence, status]) => ({
        id, from: episode(planted), due: episode(deadline),
        recovered: status === "已回收" ? episode(evidence) : 0,
    })).filter(c => c.id && c.from > 0);
}

/** Omit undated prose, private media metadata, future aliases and eventual ledger outcomes. */
export function episodeCanon(canon: string, no: number, episodeText: string) {
    const names = nameTable(canon).split("\n").slice(2).map(cells)
        .filter(([old, aliases, current]) => current && [old, current, ...(aliases ?? "").split(/[、,，;/]/)]
            .some(name => name && !["无", "-", "不适用", "N/A"].includes(name) && episodeText.includes(name)))
        .map(([, , current]) => current);
    const clues = clueTimeline(canon).filter(c => c.from <= no)
        .map(c => "伏笔 " + c.id + " · " + clueState(c, no));
    const facts = materialsAt(materialRows(canon), no).map(row =>
        [row.kind, row.name, row.aliases && "别名 " + row.aliases, row.detail,
            row.time && "剧情时间 " + row.time, row.holder && "持有或知情人 " + row.holder]
            .filter(Boolean).join(" · "));
    return ["正式角色名：" + names.join("、"), ...clues, ...facts].join("\n");
}
