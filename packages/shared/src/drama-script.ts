// Offsets are UTF-16 indices, exactly as in textarea.selectionStart.
export function episodeNumber(value: string) {
    if (/^\d+$/.test(value) && Number.isSafeInteger(+value) && +value > 0) return +value;
    const n = value.replaceAll("两", "二").replaceAll("〇", "零");
    const digits = "零一二三四五六七八九";
    if (/^[一二三四五六七八九零]+$/.test(n) && n.length > 1 && n.includes("零")) {
        const num = Number([...n].map((c) => digits.indexOf(c)).join(""));
        if (Number.isSafeInteger(num) && num > 0) return num;
    }
    let result = 0,
        unit = 100000,
        cur = 0;
    for (const c of n) {
        const scale = (
            {
                万: 10000,
                千: 1000,
                百: 100,
                十: 10,
            } as Record<string, number>
        )[c];
        if (scale) {
            if (scale >= unit || (!cur && !(c === "十" && !result))) throw Error("无法确认集号 " + value);
            result += (cur || 1) * scale;
            unit = scale;
            cur = 0;
        } else {
            if (cur || digits.indexOf(c) < 0) throw Error("无法确认集号 " + value);
            cur = digits.indexOf(c);
        }
    }
    if ((!result && !cur) || n.endsWith("零") || /零零|^零|[百千万][一二三四五六七八九]$/.test(n))
        throw Error("无法确认集号 " + value);
    return result + cur;
}

export function scriptIndex(text: string) {
    const heads = [
        ...text.matchAll(/^[ \t]*#{0,3}[ \t]*第[ \t]*([^\s集：:，。]{1,18})[ \t]*集(?![\p{L}\p{N}_])(.*)$/gmu),
    ];
    return heads.map((h, i) => {
        const no = episodeNumber(h[1]);
        if (i && no <= episodeNumber(heads[i - 1][1])) throw Error("重复或乱序集号 " + no);
        const start = h.index!,
            raw = text.slice(start, heads[i + 1]?.index);
        const body = raw.replace(/(?:\r?\n)+$/, "");
        return {
            no,
            start,
            end: start + body.length,
            body,
            title: h[2].replace(/^[：:\s]+/, ""),
            raw,
        };
    });
}
export function replaceEpisode(text: string, no: number, body: string) {
    const indexes = scriptIndex(text),
        entry = indexes.find((e) => e.no === no);
    const parts = scriptIndex(body);
    if (parts.length !== 1 || parts[0].start !== 0 || parts[0].no !== no)
        throw Error("请保留且仅保留第 " + no + " 集标题");
    if (entry) return text.slice(0, entry.start) + body + text.slice(entry.end);
    const at = indexes.find((e) => e.no > no)?.start ?? text.length;
    const newline = text.includes("\r\n") ? "\r\n" : "\n";
    const prefix = text.slice(0, at);
    return prefix + (prefix && !prefix.endsWith("\n") ? newline : "") + body + newline + text.slice(at);
}

export function tokenize(body: string) {
    let scene = 0,
        offset = 0;
    return body.split("\n").map((raw, i) => {
        const s = raw.trim(),
            start = offset;
        offset += raw.length + 1;
        let kind = "text",
            speaker = "",
            cue = "",
            text = s;
        const voice = s.match(/^([^：:（(【]{1,24}?)([（(].*?[）)])?\s*[：:]\s*(.+)$/);
        if (!s) kind = "blank";
        else if (!i && /^#*\s*第.+集/.test(s)) kind = "episode";
        else if (/【\s*集末卡点\s*】/.test(s)) kind = "hook";
        else if (/^(?:#{0,3}\s*\d+\s*(?:[-—－]\s*\d+|[:：])|场景[:：]|内景|外景)/.test(s)) {
            kind = "scene";
            scene++;
        } else if (/^[△▲●]/.test(s)) kind = "action";
        else if (/^人物\s*[:：]/.test(s)) kind = "roster";
        else if (/^[（(].+[：:].+[）)]$/.test(s)) kind = "entrance";
        else if (/^(?:【?转场|切至|淡入|淡出|闪回|黑场)/.test(s)) kind = "transition";
        else if (/^(?:【?(?:旁白|画外音)|VO[:：])/i.test(s)) kind = "narration";
        else if (voice) {
            speaker = voice[1].trim();
            cue = voice[2] || "";
            text = voice[3];
            kind = /^(?:OS\s*系统)$|(?:OS|ＯＳ)$|[（(]OS[）)]/i.test(speaker + cue) ? "os" : "dialog";
            if (kind === "os")
                speaker = speaker
                    .replace(/^OS\s*系统$/i, "系统")
                    .replace(/(?:OS|ＯＳ)$/i, "")
                    .trim();
        } else if (/^[（(].+[）)]$/.test(s)) kind = "cue";
        return {
            line: i + 1,
            scene,
            start,
            raw: raw.replace(/\r$/, ""),
            kind,
            text,
            speaker,
            cue,
        };
    });
}
export const fixes = {
    words: "按档位补足事件细节或精简重复，保留关键事件",
    scenes: "合并同时同地的戏，保留标准场头和人物行",
    hook: "强化现有冲突的悬念，不增加人物和设定",
    longLine: "单句控制在15字左右，保留关键信息",
    longRow: "拆短长行，压缩重复信息",
    punch: "用反问、拒绝或行动形成情绪对比，不堆标点",
    switch: "让对手作出有效回应，保留必要独白",
    bracket: "在动机转折处补充具体表演提示",
    os: "将解释性独白转为对话或视觉动作",
    osStreak: "用现场反应打断连续独白",
    action: "平衡动作和台词，只留能推进事件的可拍动作",
    sameSpeaker: "适当穿插对方反应",
    openAction: "人物行后尝试用△动作建立画面",
    stiff: "按身份将书面词换成自然口语",
    colloquial: "按角色调整停顿和口语句式，不堆语气词",
    abstract: "改成镜头可见的行为、表情或环境变化",
    repeat: "核实是否有意呼应，精简重复表达",
    roster: "按正典核对姓名及本场人物，保留场外声音",
    format: "按 V22 补齐场头、人物、△动作和台词",
};
export interface GateFinding {
    batch?: [number, number];
    no: number;
    line: number;
    level: "BLOCK" | "WARNING";
    rule: string;
    detail: string;
}
export interface GateReview {
    base: string;
    passed: boolean;
    findings: GateFinding[];
}

export type Issue = {
    id: string;
    no: number;
    code: keyof typeof fixes;
    level: "BLOCK" | "ERROR" | "WARNING" | "INFO";
    scene: number;
    line: number;
    excerpt: string;
    reason: string;
    advice: string;
    automatic: boolean;
    ignored: boolean;
    resolved: boolean;
};
export function inspectScript(script: string, tier: string, genre: string) {
    const repeated = new Map<string, number>();
    return scriptIndex(script).map((ep) => {
        const { no, body } = ep,
            lines = tokenize(body);
        const by = (k: string) => lines.filter((l) => l.kind === k);
        const p = by("dialog"),
            os = by("os"),
            a = by("action"),
            sc = by("scene"),
            m = lines.filter((l) => ["dialog", "os"].includes(l.kind));
        const issues: Issue[] = [];
        const add = (code: Issue["code"], reason: string, l = lines[0], level: Issue["level"] = "INFO") => {
            issues.push({
                id: JSON.stringify([no, code, l.line, l.raw, reason]),
                no,
                code,
                level,
                scene: l.scene,
                line: l.line,
                excerpt: l.raw,
                reason,
                advice: fixes[code],
                automatic: true,
                ignored: false,
                resolved: false,
            });
        };
        const short = tier === "1min",
            period = /古装|历史|仙侠|文言/.test(genre);
        const words = [...a, ...m].reduce((sum, l) => sum + (l.text.match(/[\u4e00-\u9fff]/g)?.length || 0), 0);
        const [low, high] = short ? [450, no === 1 ? 620 : 600] : [900, 1200];
        if (words < low || words > high)
            add(
                "words",
                words + " 个有效汉字，建议 " + low + "–" + high,
                lines[0],
                short && (words < 250 || words > 850 || (no === 1 && words > 650)) ? "BLOCK" : "WARNING",
            );
        if (!sc.length) add("scenes", "缺少场头", lines[0], "BLOCK");
        else if (sc.length > (short ? 2 : 4)) add("scenes", "场次偏多", sc[short ? 2 : 4], "WARNING");
        if (!a.length || !m.length || !by("roster").length) add("format", "缺少动作、人物或台词", lines[0], "BLOCK");
        const hooks = by("hook"),
            last = lines.filter((l) => l.kind !== "blank").at(-1)!;
        if (hooks.length > 1) add("hook", "多处集末卡点", hooks[1], "WARNING");
        else if (!hooks.length && !["action", "dialog", "os"].includes(last.kind))
            add("hook", "请核对结尾是否有动作或台词承载悬念", last);
        const cast = new Set<string>(),
            voices = new Map<string, number>();
        let roster: string[] = [],
            previous = "",
            streak = 0,
            osRun = 0,
            opening = false;
        for (const l of lines) {
            if (l.kind === "blank") continue;
            if (l.kind === "scene") {
                opening = true;
                roster = [];
                if (!new RegExp("^" + no + "-\\d+\\s+(日|夜|黄昏|清晨|傍晚)\\s+(内|外|内外)\\s+.+").test(l.raw.trim()))
                    add("format", "场头与 V22 格式或集号不符", l, "ERROR");
            } else if (l.kind === "roster") {
                roster = l.raw
                    .split(/[:：]/)
                    .slice(1)
                    .join("")
                    .split(/[，,、\s]+/)
                    .map((n) => n.replace(/[（(][^）)]*[）)]$/g, "").trim())
                    .filter(Boolean);
                roster.forEach((n) => cast.add(n));
            } else if (opening && l.kind !== "entrance") {
                if (l.kind !== "action") add("openAction", "本场未以动作起手", l);
                opening = false;
            }
            if (l.kind === "os") {
                if (++osRun === 3) add("osStreak", "连续三条独白", l, "WARNING");
            } else osRun = 0;
            if (
                l.kind === "action" &&
                /空气|气氛|弥漫|氛围(?!感)|沉默(?:良久|片刻)?$|心中|内心|感到|情绪(?:低落|复杂)/.test(l.text)
            )
                add("abstract", "可能存在不可拍描写", l, "WARNING");
            if (["dialog", "action"].includes(l.kind) && l.text.length >= 10) {
                const prior = repeated.get(l.text);
                if (prior) add("repeat", "与第 " + prior + " 集出现相同" + (l.kind === "dialog" ? "台词" : "动作"), l);
                else repeated.set(l.text, no);
            }
            if (l.kind !== "dialog") {
                previous = "";
                continue;
            }
            cast.add(l.speaker);
            voices.set(l.speaker, (voices.get(l.speaker) || 0) + 1);
            if (roster.length && !roster.includes(l.speaker) && !/画外|VO/i.test(l.cue))
                add("roster", "发言者不在本场人物表", l);
            streak = previous === l.speaker ? streak + 1 : 1;
            previous = l.speaker;
            if (streak === 3) add("sameSpeaker", "同角色连续发言", l);
            if (l.text.split(/[，,。！!？?；;、…—\s]+/).some((s) => s.replace(/\p{P}/gu, "").length > 15))
                add("longLine", "单句超过15字", l, "WARNING");
            if (l.text.replace(/\s/g, "").length > 25) add("longRow", "整行超过25字", l);
            if (
                !period &&
                /倘若|莫非|实乃|甚是|岂能|未曾|如此这般|难道说|委实|故而|因此|然而|于是乎|不禁|仿佛|似乎/.test(l.text)
            )
                add("stiff", "可能偏书面", l);
        }
        const energy = p.filter((l) => /[！!？?]$/.test(l.text) || /喊|怒|哽咽|哭|震惊|厉声/.test(l.cue)).length;
        const switches = p.slice(1).filter((l, i) => l.speaker !== p[i].speaker).length;
        if (p.length >= 6) {
            if (energy * 2 < p.length) add("punch", "强语气或激烈表演提示不足一半，请结合情境判断", p[0]);
            if (p.filter((l) => l.cue).length < p.length * 0.7) add("bracket", "表演提示比例低于70%", p[0]);
        }
        if (p.length >= 4 && switches < (p.length - 1) * 0.75) add("switch", "换手率低于75%", p[0], "WARNING");
        if (m.length >= 6) {
            if (os.length > 0.35 * m.length) add("os", "独白占比超过35%", os[0], "WARNING");
            if (a.length < 0.5 * m.length) add("action", "动作行不足对白和独白的一半", m[0], "WARNING");
            if (a.length > 1.4 * m.length) add("action", "动作行超过对白和独白的140%", a[0]);
        }
        if (
            !period &&
            p.length >= 8 &&
            p.filter((l) => /[啥咋呗嘛哦呀啦嘞哈呢吧哟]/.test(l.text)).length * 4 < p.length
        )
            add("colloquial", "语气词较少，复核角色口吻", p[0]);
        const group = (c: string) =>
            ["words", "format", "scenes"].includes(c)
                ? "格式"
                : ["abstract", "action", "openAction"].includes(c)
                  ? "可拍性"
                  : "台词节奏";
        const score = (list: Issue[]) =>
            Math.max(
                0,
                100 -
                    list.reduce(
                        (v, l) =>
                            v +
                            {
                                BLOCK: 20,
                                ERROR: 20,
                                WARNING: 8,
                                INFO: 3,
                            }[l.level],
                        0,
                    ),
            );
        const metrics = Object.fromEntries(
            ["格式", "台词节奏", "可拍性", ...Object.keys(fixes)].map((k) => [
                k,
                score(issues.filter((l) => group(l.code) === k || l.code === k)),
            ]),
        );
        return {
            ...ep,
            issues,
            score: score(issues),
            metrics,
            words,
            scenes: sc.length,
            dialog: p.length,
            actions: a.length,
            os: os.length,
            energy,
            switches,
            voices: Object.fromEntries(voices),
            cast: [...cast],
        };
    });
}

export interface RewriteWork {
    no: number;
    ids?: string[];
    range?: [number, number];
    instruction: string;
    audit?: boolean;
}

export interface ScriptCandidate {
    writerKey?: string;
    id: string;
    projectId: string;
    no: number;
    base: string;
    before: string;
    body: string;
    note: string;
    model?: string;
    work?: RewriteWork;
}

export interface EpisodeSchedule {
    id: string;
    projectId: string;
    base: string;
    gate: "G4" | "G6";
    mode: "guided" | "auto";
    goal: "draft" | "revise";
    model: { groupId: string; scriptId: string; model: string };
    instruction: string;
    targets: number[];
    cursor: number;
    skipped: number[];
}

/** Use the same target list for the cost preview and server-side dispatch. */
export function scheduleTargets(goal: EpisodeSchedule["goal"], from: number, to: number,
    episodes: { no: number }[], cards: { no: number }[], locked: number[], candidates: { no: number }[]) {
    const excluded = new Set([...locked, ...candidates.map(c => c.no)]);
    if (goal === "draft") for (const ep of episodes) excluded.add(ep.no);
    return (goal === "draft" ? cards : episodes).map(e => e.no)
        .filter(no => no >= from && no <= to && !excluded.has(no));
}

export interface WriterSource {
    id: string;
    label: string;
    text: string;
}

export interface WriterTurn {
    scope: string;
    question: string;
    answer: string;
    citations: { id: string; quote: string }[];
}

export interface WriterResult {
    sources: WriterSource[];
    turn?: WriterTurn;
}
