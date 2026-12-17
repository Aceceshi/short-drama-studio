import { useWriter, WriterPanel } from "./writer";
import { materialsAt } from "@infinite-canvas/shared/drama-materials";
import { Materials } from "./materials";
import { useNavigate } from "react-router-dom";
import { StudioNav } from "./studio-nav";
import type { GateId } from "./api";
import { useEffect, useMemo, useRef, useState } from "react";
import { episodeNumber, inspectScript, replaceEpisode, scriptIndex, type GateReview } from "@infinite-canvas/shared/drama-script";
import type { AvailableTextModel } from "./api";
import { useScript, message, post, type Desk, type Version } from "./use-script";
import { useSchedule, ScheduleSetup, ScheduleProgress } from "./schedule";
import { useRewrites, type Candidate, type Work } from "./use-rewrites";
import { reviewFindings, scopeLabel, wholeEpisode, type Finding } from "./review";
import { Diff, IssuePanel, Statistics, btn, field, primary, percent } from "./script-report";

const commands = [
    "润色",
    "改写台词",
    "扩写",
    "缩写",
    "去 AI 腔",
    "加强情绪",
    "增加冲突",
    "改成可拍摄动作",
    "优化钩子",
    "自定义",
];
const states = ["未创作", "生成中", "草稿", "待审核", "已完成", "已锁定", "存在问题", "生成失败"];
const tabs = ["AI 编剧", "素材", "体检", "审稿", "数据", "历史"] as const;
type Props = {
    initialEpisode?: number;
    id: string;
    close: () => void;
    visit: (gate: GateId) => void;
    models: AvailableTextModel[];
    model?: AvailableTextModel;
    select: (key: string) => void;
};
function offset(text: string, index: number) {
    return text.split("\r\n").length === 1
        ? index
        : text.slice(0, index).length + text.replace(/\r\n/g, "\n").slice(0, index).split("\n").length - 1;
}
function batchNumber(total: number, no: number) {
    let first = 1,
        batch = 1;
    while (total >= 3) {
        const size = total <= 5 ? total : Math.min(5, total - 3);
        if (first + size > no || size === total) return batch + "（" + first + "–" + (first + size - 1) + " 集）";
        total -= size;
        first += size;
        batch++;
    }
    return "尚未分批";
}

export function ScriptDesk({ id, close, models, model, select, visit, initialEpisode }: Props) {
    const navigate = useNavigate();
    const [group, setGroup] = useState("");
    const [logOpen, setLogOpen] = useState(false);
    const doc = useScript(id),
        { data, text, dirty, saving, setError } = doc;
    const schedule = useSchedule(data, model, doc.update);
    const jobs = useRewrites(data, model, setError, doc.update);
    const [no, setNo] = useState(() => {
        if (initialEpisode) return initialEpisode;
        try { return Number(localStorage.getItem("drama:episode:" + id)) || 1; } catch { return 1; }
    }),
        [full, setFull] = useState(false),
        [story, setStory] = useState(true);
    const [left, setLeft] = useState(() => window.innerWidth >= 900),
        [right, setRight] = useState(() => window.innerWidth >= 1150);
    useEffect(() => {
        const directory = window.matchMedia("(min-width: 900px)");
        const tools = window.matchMedia("(min-width: 1150px)");
        const collapse = () => {
            if (!directory.matches) setLeft(false);
            if (!tools.matches) setRight(false);
        };
        directory.addEventListener("change", collapse);
        tools.addEventListener("change", collapse);
        return () => {
            directory.removeEventListener("change", collapse);
            tools.removeEventListener("change", collapse);
        };
    }, []);
    const [query, setQuery] = useState(""),
        [filter, setFilter] = useState("");
    const [tab, setTab] = useState<(typeof tabs)[number]>("AI 编剧");
    const [gate, setGate] = useState<GateReview>();
    const [checkingGate, setCheckingGate] = useState(false);
    const [gateError, setGateError] = useState("");
    useEffect(() => {
        setGate(undefined);
        setGateError("");
    }, [data?.materials.digest]);
    const [queue, setQueue] = useState<string[]>([]);
    useEffect(() => setQueue([]), [data?.base]);
    const [issueScope, setIssueScope] = useState<number>();
    const [command, setCommand] = useState(commands[0]),
        [instruction, setInstruction] = useState("");
    const [view, setView] = useState<"编辑" | "候选" | "版本">("编辑");
    const [history, setHistory] = useState<{ before: string; after: string; version: Version }>();
    const [notice, setNotice] = useState(""),
        [loading, setLoading] = useState(false);
    const [range, setRange] = useState<[number, number]>();
    const [crossEpisode, setCrossEpisode] = useState(false);
    const invalidSelection = full && crossEpisode;
    const writer = useWriter(data, no, range, model);
    const transferred = useRef(false);
    useEffect(() => {
        if (transferred.current) {
            setInstruction("");
            transferred.current = false;
        }
    }, [writer.scope]);
    const editor = useRef<HTMLTextAreaElement>(null);
    const [revision, setRevision] = useState(0);
    const { report, cards, problem } = useMemo(() => {
        try {
            return {
                report: inspectScript(text, data?.project.tier ?? "", data?.project.genre ?? ""),
                cards: scriptIndex(data?.cards ?? ""),
                problem: "",
            };
        } catch (e) {
            return { report: [], cards: [], problem: message(e) };
        }
    }, [text, data, revision]);
    const issues = useMemo(
        () => report.flatMap((e) => e.issues.map((i) => ({ ...i, ignored: !!data?.ignored.includes(i.id) }))),
        [report, data],
    );
    const external = useMemo(() => reviewFindings(report, jobs.audits, gate, dirty ? "" : data?.base ?? ""),
        [report, jobs.audits, gate, dirty, data?.base]);
    const ep = report.find((e) => e.no === no),
        card = cards.find((e) => e.no === no);
    const busy = writer.running || doc.reloading || saving || loading || jobs.running || schedule.running;
    const blocked = dirty || busy || !!problem;
    const locked = !!data?.locked.includes(no);
    const candidate = jobs.candidates.find((c) => c.no === no);
    const stale = candidate && (candidate.base !== data?.base || (!!candidate.writerKey && candidate.writerKey !== data?.writerKey));
    const canAcceptAll = !blocked && !jobs.candidates.some(c => c.base !== data?.base || (c.writerKey && c.writerKey !== data?.writerKey) || data?.locked.includes(c.no));
    const focus = useRef<{ start: number; end: number } | undefined>(undefined);
    useEffect(() => {
        const area = editor.current,
            target = focus.current;
        if (!area || !target) return;
        focus.current = undefined;
        area.focus();
        area.setSelectionRange(target.start, target.end);
        const mirror = document.createElement("div");
        const style = getComputedStyle(area);
        Object.assign(mirror.style, {
            position: "absolute",
            visibility: "hidden",
            whiteSpace: "pre-wrap",
            overflowWrap: "break-word",
            font: style.font,
            lineHeight: style.lineHeight,
            width: area.clientWidth + "px",
            padding: style.padding,
        });
        mirror.textContent = area.value.slice(0, target.start) + "\u200b";
        document.body.appendChild(mirror);
        area.scrollTop = Math.max(0, mirror.offsetHeight - area.clientHeight / 3);
        mirror.remove();
    }, [view, no, full, revision]);
    useEffect(() => {
        if (!data) return;
        const count = data.project.episodeCount || cards.at(-1)?.no || report.at(-1)?.no;
        if (count && no > count && !report.some(e => e.no === no)) setNo(1);
        else try { localStorage.setItem("drama:episode:" + id, String(no)); } catch { /* 偏好不可写 */ }
    }, [data, cards, report, id, no]);
    if (!data)
        return (
            <div className="m-auto space-x-3 text-sm">
                {doc.error || "正在读取剧本…"}
                {doc.error && (
                    <button className={btn} onClick={() => void doc.load()}>
                        重试
                    </button>
                )}
                <button className={btn} onClick={close}>
                    返回流程
                </button>
            </div>
        );
    const info = data;
    const { project, history: versions } = info;
    const total = project.episodeCount || cards.at(-1)?.no || 0;
    const numbers = [...new Set([...Array.from({ length: total }, (_, i) => i + 1), ...report.map((e) => e.no)])].sort(
        (a, b) => a - b,
    );
    const words = report.reduce((s, e) => s + e.words, 0);
    const done = report.filter((e) => e.dialog + e.actions + e.os > 0).length;
    const pending = issues.filter((i) => !i.ignored);
    const epPending = pending.filter((i) => i.no === no);
    function openIssues(targetNo = 0) {
        setRight(true);
        if (window.innerWidth < 900) setLeft(false);
        setTab("体检");
        setIssueScope(targetNo);
    }
    const first = numbers.find((n) => !report.some((e) => e.no === n)) ?? numbers.at(-1) ?? 1;
    const readOnly = project.upstreamReadOnly || Object.values(project.gates).some((g) => g.status === "ESCALATED");
    const current = jobs.pending[0];
    const requested = [...new Set(Array.from(instruction.matchAll(/第\s*([〇零一二三四五六七八九十百千万两\d]+)\s*集/g), m => {
        try { return episodeNumber(m[1]); } catch { return 0; }
    }))];
    const canGenerate = !invalidSelection && !blocked && !readOnly && !locked && !!model;
    function confirmTarget() {
        return !requested.some(n => n !== no) || window.confirm("要求中提到了其他集。本次只改第 " + no + " 集，确认生成候选？");
    }
    const track = project.d3Track ?? "J";
    const assets = materialsAt(info.materials.rows, no).map(row => row.name);
    const duration = project.d3ShotDuration;
    const perEpisode = duration && (project.tier === "2min" ? 120 : 60) / duration;
    function leave(action: () => void) {
        if (dirty || busy) return;
        if ((jobs.pending.length || queue.length) &&
            !window.confirm("离开后返修队列和未完成的任务将被清除，已保存的候选会保留，确认离开？")) return;
        action();
    }
    const audit = jobs.audits[no];
    function go(n: number, start = 0, end = 0) {
        if (dirty || saving) {
            setError("请等待保存完成再切换剧集");
            return;
        }
        if (window.innerWidth < 900) setLeft(false);
        if (window.innerWidth < 1150) setRight(false);
        setNo(n);
        setFull(false);
        const keepCandidate = view === "候选" && !start && !end && jobs.candidates.some((c) => c.no === n);
        if (!keepCandidate) setView("编辑");
        setRange(undefined);
        focus.current = { start, end };
        setRevision((x) => x + 1);
    }
    function jump(i: Finding) {
        const body = report.find((e) => e.no === i.no)?.body.replace(/\r\n/g, "\n");
        if (!body || i.resolved) return;
        if (wholeEpisode(i)) {
            go(i.no);
            return;
        }
        const pos = body
            .split("\n")
            .slice(0, i.line - 1)
            .reduce((n, l) => n + l.length + 1, 0);
        const start = pos + (i.column ?? 0);
        go(i.no, start, start + i.excerpt.replace(/\r/g, "").length);
    }
    async function reviewGate() {
        setLoading(true);
        setCheckingGate(true);
        setGate(undefined);
        setGateError("");
        try {
            const result = await post<GateReview>(id, { action: "g4", base: info.base });
            setGate(result);
        } catch (e) {
            setGateError(message(e));
        } finally {
            setCheckingGate(false);
            setLoading(false);
        }
    }
    async function mutate(payload: object, nextView?: "候选" | "编辑") {
        setLoading(true);
        setError("");
        try {
            doc.update({ ...info, ...(await post<Partial<Desk>>(id, { base: info.base, ...payload })) });
            if (nextView) setView(nextView);
        } catch (e) {
            setError(message(e));
        } finally {
            setLoading(false);
        }
    }
    async function run(tasks: Work[]) {
        if (!tasks.length || blocked) return;
        setNotice("");
        setRange(undefined);
        const res = await jobs.run(tasks);
        if (res.ok) {
            const failNote = res.failed ? `，另有 ${res.failed} 集失败` : "";
            if (!tasks[0].audit) {
                setView("候选");
                setNo(tasks[0].no);
                setFull(false);
                setNotice(`已完成 ${res.done} 集优化${failNote}，请在下方对比后点击「采用」`);
            } else {
                setNotice(`已完成 ${res.done} 集语义审稿${failNote}`);
            }
        }
    }
    function optimize(entries: Finding[]) {
        void run(
            [...new Set(entries.map((i) => i.no))].map((n) => ({
                no: n,
                instruction:
                    "按体检问题清单逐条彻底修复，保留主线剧情与核心伏笔。" +
                    (instruction.trim() ? "补充要求：" + instruction.trim() : "") +
                    entries.filter(i => i.no === n && i.source)
                        .map(i => "\n" + [i.source, scopeLabel(i), i.excerpt, i.reason, i.advice].join(" · ")).join(""),
                ids: entries.filter((i) => i.no === n && !i.source).map((i) => i.id),
            })),
        );
    }
    function put(body: string) {
        void mutate({
            action: "candidate", projectId: id, no, body, note: "历史版本 " + history?.version.at,
            previous: candidate?.id ?? null,
        }, "候选");
    }
    function discard(entries: Candidate[]) {
        void mutate({ action: "discard", candidateIds: entries.map(c => c.id) }, "编辑");
    }
    async function accept(entries: Candidate[], source = "采用候选") {
        try {
            let updated = info.text;
            for (const c of entries) {
                if (
                    c.projectId !== id || c.base !== info.base ||
                    info.locked.includes(c.no) ||
                    c.before !== (report.find((e) => e.no === c.no)?.body ?? "")
                )
                    throw Error("原稿已变化或已锁定，请重新生成");
                updated = replaceEpisode(updated, c.no, c.body);
            }
            const base = await doc.save(updated, {
                source,
                model: entries[0].model,
                candidateIds: source === "采用候选" ? entries.map(c => c.id) : undefined,
                note: entries.map((e) => "第" + e.no + "集 " + e.note).join("；"),
            });
            if (base) {
                setView("编辑");
                setFull(false);
                setNotice("已备份原稿并保存，请复核上下集衔接");
            }
        } catch (e) {
            setError(message(e));
        }
    }
    async function openVersion(version: Version) {
        setLoading(true);
        try {
            const v = await post<{ before: string; after: string }>(id, { action: "version", id: version.id });
            const get = (value: string) => scriptIndex(value).find((e) => e.no === no)?.body ?? "";
            setHistory({ before: get(v.before), after: get(v.after), version });
            setView("版本");
        } catch (e) {
            setError(message(e));
        } finally {
            setLoading(false);
        }
    }
    function historical(body: string): Candidate {
        return { id: history!.version.id, projectId: id, no, body, before: ep?.body ?? "", base: info.base, note: "历史版本 " + history?.version.at };
    }
    function selectText(area: HTMLTextAreaElement) {
        setCrossEpisode(false);
        const { selectionStart: a, selectionEnd: b } = area;
        if (a === b) {
            setRange(undefined);
            return;
        }
        const value = full ? text : (ep?.body ?? "");
        const start = offset(value, a),
            end = offset(value, b);
        if (!full) {
            setRange([start, end]);
            return;
        }
        const target = report.find((e) => start >= e.start && end <= e.end);
        if (target) {
            setNo(target.no);
            setRange([start - target.start, end - target.start]);
        } else {
            setRange(undefined);
            setCrossEpisode(true);
            setNotice("选区须在同一集内");
        }
    }
    const display = full ? text : (ep?.body ?? "");
    function manual(value: string) {
        setRange(undefined);
        setNotice("");
        if (display.includes("\r\n")) value = value.replace(/\n/g, "\r\n");
        if (full) doc.edit(value);
        else if (ep) {
            try {
                doc.edit(replaceEpisode(text, no, value));
            } catch (e) {
                setError(message(e) + "，如需修改集号请切至全文");
            }
        }
    }
    const plan = info.schedule;
    const currentStatus = schedule.running ? schedule.status || "调度中"
        : plan && !current ? (plan.cursor === plan.targets.length ? "调度完成" : "调度暂停")
        : jobs.running
        ? jobs.paused
            ? "暂停中"
            : "生成中"
        : current
          ? jobs.failed[current.no]
              ? "生成失败"
              : "已暂停或停止"
          : "空闲";
    return (
        <div className="flex h-full min-h-0 w-full flex-col bg-background text-xs text-foreground">
            <header className="max-h-[40%] shrink-0 space-y-2 overflow-auto border-b bg-card/50 px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                    <button className={btn} disabled={dirty || busy} onClick={() => leave(() => navigate("/drama"))}>项目列表</button>
                    <button className={btn} disabled={dirty || busy} onClick={() => leave(close)}>
                        高级流程
                    </button>
                    <strong className="max-w-60 truncate text-sm">{project.name}</strong>
                    <span>
                        {project.activeGate} · {project.gates[project.activeGate].label} ·{" "}
                        {project.tier === "2min" ? "两分钟" : "一分钟"}
                    </span>
                    <select
                        aria-label="文本模型"
                        className={field + " ml-auto max-w-52"}
                        disabled={busy}
                        value={model ? [model.groupId, model.model, model.scriptId].join("::") : ""}
                        onChange={(e) => select(e.target.value)}
                    >
                        {!models.length && <option value="">未配置文本模型</option>}
                        {models.map((m) => {
                            const k = [m.groupId, m.model, m.scriptId].join("::");
                            return (
                                <option value={k} key={k}>
                                    {m.channelName} / {m.model}
                                </option>
                            );
                        })}
                    </select>
                    <span aria-live="polite">
                        {saving ? "保存中" : dirty ? (doc.error ? "未保存" : "等待自动保存") : "已保存"} ·{" "}
                        {new Date(info.savedAt).toLocaleString()}
                    </span>
                    <button className={primary} disabled={busy || !dirty || !!problem} onClick={() => void doc.save()}>
                        {doc.error ? "重试保存" : "立即保存"}
                    </button>
                </div>
                <StudioNav selected="G4" project={project} disabled={dirty || busy}
                    visit={gate => { if (gate !== "G4") leave(() => visit(gate)); }} />
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
                    <span className="text-foreground">
                        已写 {done} / {total || "未定"} 集 · {percent(done, total)}
                    </span>
                    {!!total && <progress className="h-1.5 w-24 accent-primary" max={total} value={done} />}
                    <span>
                        待写 {total ? Math.max(0, total - done) : "未定"} · 批次 {batchNumber(total, first)}
                    </span>
                    <span>
                        {words} 有效汉字 · 集均 {done ? Math.round(words / done) : "—"}
                    </span>
                    <span>
                        锁定 {info.locked.length} ·{" "}
                        <button className="underline-offset-2 hover:text-foreground hover:underline" onClick={() => openIssues(0)}>
                            待处理 {pending.length}
                        </button>
                    </span>
                    <span>
                        任务 {currentStatus}
                        {current && " · 第 " + current.no + " 集"}
                        {!plan && jobs.total > 0
                            ? " · 完成 " +
                              (jobs.total - jobs.pending.length) +
                              " / " +
                              jobs.total +
                              " · 剩余 " +
                              jobs.pending.length
                            : ""}
                    </span>
                    {jobs.running && (
                        <>
                            <button className={btn} onClick={() => void jobs.control(jobs.paused ? "resume" : "pause")}>
                                {jobs.paused ? "继续" : "暂停"}
                            </button>
                            <button className={btn} onClick={() => void jobs.control("stop")}>
                                停止
                            </button>
                        </>
                    )}
                    {!jobs.running && current && (
                        <button
                            className={btn}
                            disabled={blocked}
                            onClick={() =>
                                void jobs.run().then((res) => {
                                    if (res.ok && !current.audit) {
                                        setView("候选");
                                        setNo(current.no);
                                        setFull(false);
                                        setNotice(`已完成 ${res.done} 集优化，请在下方对比后点击「采用」`);
                                    }
                                })
                            }
                        >
                            {jobs.failed[current.no] ? "重试失败项并继续" : "继续任务"}
                        </button>
                    )}
                </div>
                <ScheduleProgress data={info} model={model} controller={schedule} blocked={blocked} />
                {(doc.error || problem || notice || (current && jobs.failed[current.no])) && (
                    <div
                        role="status"
                        className={
                            doc.error || problem || (current && jobs.failed[current.no])
                                ? "text-destructive"
                                : "text-primary"
                        }
                    >
                        {doc.error || problem || jobs.failed[current?.no] || notice}
                        {doc.error && (
                            <button className={btn} disabled={busy} onClick={() => void doc.load()}>
                                保留本地草稿并重载
                            </button>
                        )}
                    </div>
                )}
                {Object.entries(doc.drafts).map(([key, d]) => (
                    <details key={key}>
                        <summary>
                            发现本机未保存草稿 · {d.base === info.base ? "可恢复" : "原稿有变动，请复制后合并"}
                        </summary>
                        <textarea className="w-full" readOnly value={d.text} />
                        <button
                            className={btn}
                            disabled={blocked || d.base !== info.base || readOnly}
                            onClick={() => {
                                setFull(true);
                                setView("编辑");
                                doc.edit(d.text);
                            }}
                        >
                            恢复到编辑器
                        </button>
                        <button className={btn} onClick={() => void doc.discard(key)}>
                            移除此草稿
                        </button>
                    </details>
                ))}
            </header>
            <div className="relative flex min-h-0 flex-1 overflow-auto">
                {left && (
                    <aside className="flex w-56 shrink-0 flex-col overflow-auto border-r bg-card max-[899px]:absolute max-[899px]:inset-y-0 max-[899px]:left-0 max-[899px]:z-10">
                        <button className={btn + " min-[900px]:hidden"} onClick={() => setLeft(false)}>关闭目录</button>
                        <div className="grid gap-1 border-b p-3">
                            <strong>项目资料</strong>
                            {(["G1", "G2", "G3", "G7"] as const).map(g =>
                                <button key={g} disabled={dirty || busy} className="rounded p-1 text-left hover:bg-accent"
                                    onClick={() => leave(() => visit(g))}>{project.gates[g].label}</button>)}
                        </div>
                        <div className="grid grid-cols-2 gap-1 p-2">
                            <input
                                className={field}
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                                    placeholder="集号或标题"
                            />
                            <select
                                aria-label="创作状态"
                                className={field}
                                value={filter}
                                onChange={(e) => setFilter(e.target.value)}
                            >
                                <option value="">全部状态</option>
                                {states.map((s) => (
                                    <option key={s}>{s}</option>
                                ))}
                            </select>
                        </div>
                        {numbers.length > 10 && <select className={field + " mx-2 mb-2"} value={group}
                            aria-label="分集分组" onChange={e => setGroup(e.target.value)}>
                            <option value="">全部集数</option>
                            {[...new Set(numbers.map(n => Math.floor((n - 1) / 10)))].map(i =>
                                <option key={i} value={i}>{i * 10 + 1}–{i * 10 + 10} 集</option>)}
                        </select>}
                        <div className="min-h-0 flex-1 overflow-auto">
                            {!numbers.length && (
                                <p className="p-3 text-muted-foreground">
                                    完成 G3 故事卡后可按集创作。已有正文可在全文模式编辑。
                                </p>
                            )}
                            {numbers.map((n) => {
                                const e = report.find((r) => r.no === n),
                                    lock = info.locked.includes(n),
                                    epIssues = pending.filter((i) => i.no === n),
                                    count = epIssues.length;
                                const issueTip = epIssues.length
                                    ? epIssues.slice(0, 4).map((i) => `${i.level} L${i.line}: ${i.reason}`).join("\n")
                                    : undefined;
                                const status =
                                    jobs.running && current?.no === n
                                        ? "生成中"
                                        : jobs.failed[n]
                                          ? "生成失败"
                                          : lock
                                            ? "已锁定"
                                            : jobs.candidates.some((c) => c.no === n)
                                              ? "待审核"
                                              : !e
                                                ? "未创作"
                                                : e.issues.some(
                                                        (i) => !info.ignored.includes(i.id) && i.level !== "INFO",
                                                    )
                                                  ? "存在问题"
                                                  : project.gates.G4.status === "GO"
                                                    ? "已完成"
                                                    : project.gates.G4.executed
                                                      ? "待审核"
                                                      : "草稿";
                                const title = e?.title || cards.find(c => c.no === n)?.title || "";
                                if ((filter && filter !== status) || (group && Number(group) !== Math.floor((n - 1) / 10)) ||
                                    !("第 " + n + " 集 " + title).includes(query.trim())) return null;
                                return (
                                    <button
                                        key={n}
                                        title={issueTip}
                                        className={
                                            "block w-full space-y-1 border-b px-3 py-2.5 text-left hover:bg-accent " +
                                            (n === no ? "bg-primary/10" : "")
                                        }
                                        onClick={() => go(n)}
                                    >
                                        <div className="flex justify-between gap-1">
                                            <strong className="truncate">
                                                第 {n} 集 {e?.title || cards.find((c) => c.no === n)?.title}
                                            </strong>
                                            <span className="shrink-0 text-primary">{status}</span>
                                        </div>
                                        <div className="text-muted-foreground">
                                            {e
                                                ? e.words +
                                                  "字 · " +
                                                  e.scenes +
                                                  "场 · " +
                                                  e.score +
                                                  "分 · " +
                                                  count +
                                                  "项"
                                                : "尚无正文"}
                                            {lock && status !== "已锁定" ? " · 锁定" : ""}
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    </aside>
                )}
                <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
                    <div className="flex items-center justify-between gap-2 border-b bg-card px-4 py-3">
                        <h2 className="truncate text-lg font-semibold">{full ? "全剧正文" : "第 " + no + " 集  " + (ep?.title || card?.title || "")}</h2>
                        <button className={btn} onClick={() => { setLeft(!(left || right) && window.innerWidth >= 900); setRight(!(left || right)); }}>
                            {left || right ? "专注写作" : "恢复侧栏"}
                        </button>
                    </div>
                    <nav className="flex flex-wrap items-center gap-1 border-b p-2">
                        <button className={btn} onClick={() => { setLeft(!left); if (window.innerWidth < 900) setRight(false); }}>
                            {left ? "收起目录" : "分集目录"}
                        </button>
                        <button
                            className={btn}
                            disabled={!!problem && full}
                            onClick={() => {
                                setCrossEpisode(false);
                                setFull(problem ? true : !full);
                                setView("编辑");
                                setRange(undefined);
                            }}
                        >
                            {full ? "返回单集" : "连续阅读 / 全文"}
                        </button>
                        <button className={btn} onClick={() => setStory(!story)}>
                            故事卡
                        </button>
                        <button
                            className={btn}
                            disabled={!ep}
                            onClick={() =>
                                void navigator.clipboard.writeText(ep!.body).then(
                                    () => setNotice("已复制本集"),
                                    () => setError("复制失败，请手动选择正文"),
                                )
                            }
                        >
                            复制本集
                        </button>
                        <button
                            className={btn}
                            disabled={blocked || !ep || readOnly}
                            onClick={() => void mutate({ action: "lock", no, locked: !locked })}
                        >
                            {locked ? "解锁" : "锁定"}
                        </button>
                        <button
                            className={jobs.candidates.length && view === "编辑" ? primary : btn}
                            disabled={!jobs.candidates.length && view === "编辑"}
                            onClick={() => {
                                if (view === "编辑" && !candidate && jobs.candidates.length) setNo(jobs.candidates[0].no);
                                setView(view === "编辑" ? "候选" : "编辑");
                            }}
                        >
                            {view === "编辑" ? "候选 " + jobs.candidates.length : "回正文"}
                        </button>
                        <button className={btn + " ml-auto"} onClick={() => { setRight(!right); if (window.innerWidth < 900) setLeft(false); }}>
                            {right ? "收起侧栏" : "AI 编剧与工具"}
                        </button>
                    </nav>
                    {story && (
                        <pre className="max-h-40 overflow-auto whitespace-pre-wrap border-b bg-muted/30 p-3 font-sans leading-6">
                            {card?.body || "本集尚无故事卡"}
                        </pre>
                    )}
                    {jobs.running && (
                        <div className="flex flex-wrap items-center gap-2 border-b bg-primary/10 px-4 py-2 text-foreground">
                            <span>
                                {jobs.paused ? "已暂停" : "正在" + (current?.audit ? "审稿" : "生成/优化")}第 {current?.no ?? no} 集 · 已完成{" "}
                                {jobs.total - jobs.pending.length} / {jobs.total}
                            </span>
                            {jobs.total > 0 && (
                                <progress
                                    className="h-2 w-28 accent-primary"
                                    max={jobs.total}
                                    value={jobs.total - jobs.pending.length}
                                />
                            )}
                            <button className={btn + " ml-auto"} onClick={() => void jobs.control(jobs.paused ? "resume" : "pause")}>
                                {jobs.paused ? "继续" : "暂停"}
                            </button>
                            <button className={btn} onClick={() => void jobs.control("stop")}>
                                停止
                            </button>
                        </div>
                    )}
                    {!jobs.running && view !== "候选" && jobs.candidates.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 border-b bg-primary/10 px-4 py-2 text-foreground">
                            <span>
                                已有 {jobs.candidates.length} 集候选已保存，重开可继续对比
                            </span>
                            <button
                                className={primary + " ml-auto"}
                                onClick={() => {
                                    if (!candidate) setNo(jobs.candidates[0].no);
                                    setView("候选");
                                    setFull(false);
                                }}
                            >
                                查看候选对比
                            </button>
                            <button
                                className={btn}
                                disabled={!canAcceptAll || readOnly}
                                onClick={() => void accept(jobs.candidates)}
                            >
                                全部采用
                            </button>
                        </div>
                    )}
                    {!jobs.running && view === "编辑" && !full && epPending.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2 text-muted-foreground">
                            <span className="min-w-0 flex-1 truncate">
                                第 {no} 集存在 {epPending.length} 项问题：{epPending.slice(0, 2).map((i) => i.reason).join("；")}
                                {epPending.length > 2 ? "…" : ""}
                            </span>
                            <button className={btn + " shrink-0 text-foreground"} onClick={() => openIssues(no)}>
                                查看本集全部 {epPending.length} 项
                            </button>
                        </div>
                    )}
                    {view === "编辑" ? (
                        <>
                            {ep || full ? (
                                <textarea
                                    ref={editor}
                                    aria-label="剧本正文"
                                    spellCheck={false}
                                    className="min-h-32 w-full flex-1 resize-none bg-background px-[6%] py-6 text-base leading-8 outline-none selection:bg-primary/30 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/40"
                                    value={display}
                                    readOnly={
                                        readOnly || writer.running || (!full && locked) || schedule.running || jobs.running || loading || doc.reloading || (saving && !dirty)
                                    }
                                    onChange={(e) => manual(e.target.value)}
                                    onSelect={(e) => selectText(e.currentTarget)}
                                    onKeyDown={(e) => {
                                        if ((e.ctrlKey || e.metaKey) && e.key === "s") {
                                            e.preventDefault();
                                            if (!busy && dirty) void doc.save();
                                        }
                                    }}
                                />
                            ) : (
                                <div className="m-auto p-4 text-muted-foreground">
                                    第 {no} 集尚无正文。可根据已放行的故事卡生成，或切到全文手写。
                                </div>
                            )}
                            <div className="flex flex-wrap items-center gap-2 border-t p-3">
                                <input
                                    className={field + " min-w-36 flex-1"}
                                    value={instruction}
                                    onChange={(e) => setInstruction(e.target.value)}
                                    placeholder="修改要求，如保留剧情、加强结尾悬念"
                                />
                                <select
                                    aria-label="改写方式"
                                    className={field}
                                    value={command}
                                    onChange={(e) => setCommand(e.target.value)}
                                >
                                    {commands.map((k) => (
                                        <option key={k}>{k}</option>
                                    ))}
                                </select>
                                <button
                                    className={btn}
                                    disabled={!ep || !canGenerate || (command === "自定义" && !instruction.trim())}
                                    onClick={() => confirmTarget() && void run([{ no, range, instruction: command + " " + instruction }])}
                                >
                                    {range ? "修改选区" : "修改整集"}
                                </button>
                                <button
                                    className={primary}
                                    disabled={!canGenerate || (!ep && !card)}
                                    onClick={() => confirmTarget() && void run([{ no, instruction: (ep ? "重写整集 " : "根据本集故事卡首次生成完整正文 ") + instruction }])}
                                >
                                    {ep ? "重写" : "生成"}第 {no} 集
                                </button>
                            </div>
                        </>
                    ) : view === "候选" ? (
                        <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
                            <div className="flex flex-wrap gap-1">
                                {jobs.candidates.map((c) => (
                                    <button
                                        key={c.no}
                                        className={c.no === no ? primary : btn}
                                        onClick={() => setNo(c.no)}
                                    >
                                        第 {c.no} 集
                                    </button>
                                ))}
                            </div>
                            {candidate ? (
                                <>
                                    <p className="line-clamp-2 shrink-0 [overflow-wrap:anywhere]" title={candidate.note}>
                                        {stale ? "候选已过期，仅可对比或拒绝" : "已保存 · " + candidate.base.slice(0, 10)} · {candidate.note}
                                    </p>
                                    <div className="flex shrink-0 flex-wrap gap-1">
                                        <button
                                            className={primary}
                                            disabled={blocked || locked || readOnly || stale}
                                            onClick={() => void accept([candidate])}
                                        >
                                            采用本集
                                        </button>
                                        <button
                                            className={btn}
                                            disabled={!canAcceptAll || readOnly}
                                            onClick={() => void accept(jobs.candidates)}
                                        >
                                            全部采用
                                        </button>
                                        <button
                                            className={btn}
                                            disabled={!canGenerate || !candidate.work || stale}
                                            onClick={() => void run([candidate.work!])}
                                        >
                                            重新生成
                                        </button>
                                        <button
                                            className={btn}
                                            disabled={busy}
                                            onClick={() => discard([candidate])}
                                        >
                                            拒绝本集
                                        </button>
                                        <button
                                            className={btn}
                                            disabled={busy}
                                            onClick={() => discard(jobs.candidates)}
                                        >
                                            全部拒绝
                                        </button>
                                    </div>
                                    <Diff before={candidate.before} after={candidate.body} data={info} />
                                </>
                            ) : (
                                <p>请从上方选择已有候选，或返回正文。</p>
                            )}
                        </div>
                    ) : (
                        history && (
                            <div className="flex min-h-0 flex-col gap-2 p-3">
                                <p>
                                    第 {no} 集 · {history.version.source} · {history.version.note}{" "}
                                    {history.version.model}
                                </p>
                                <div className="flex flex-wrap gap-1">
                                    {[history.before, history.after].map(
                                        (v, i) =>
                                            v && (
                                                <div className="flex gap-1" key={i}>
                                                    <button
                                                        disabled={blocked || locked || readOnly}
                                                        className={btn}
                                                        onClick={() => void accept([historical(v)], "历史恢复")}
                                                    >
                                                        恢复{i ? "修改后" : "修改前"}
                                                    </button>
                                                    <button
                                                        className={btn}
                                                        disabled={blocked}
                                                        onClick={() => put(v)}
                                                    >
                                                        转候选
                                                    </button>
                                                </div>
                                            ),
                                    )}
                                </div>
                                <Diff before={history.before} after={history.after} data={info} />
                            </div>
                        )
                    )}
                </main>
                {right && (
                    <aside className="flex w-80 max-w-full shrink-0 flex-col border-l bg-card max-[1149px]:absolute max-[1149px]:inset-y-0 max-[1149px]:right-0 max-[1149px]:z-10">
                        <button className={btn + " min-[1150px]:hidden"} onClick={() => setRight(false)}>关闭工具</button>
                        <div className="grid grid-cols-3 gap-1 border-b p-2">
                            {tabs.map((k) => (
                                <button key={k} className={k === tab ? primary : btn} onClick={() => setTab(k)}>
                                    {k === "体检" && pending.length > 0 ? `${k} ${pending.length}` : k}
                                </button>
                            ))}
                        </div>
                        <div className="min-h-0 flex-1 space-y-2 overflow-auto p-3">
                            {tab === "AI 编剧" && <div className="space-y-4">
                                <h3 className="text-sm font-semibold">第 {no} 集 · 定向创作</h3>
                                <p className="rounded-md bg-muted p-3 leading-6">
                                    {invalidSelection ? "请在单集内重新选择正文" : range ? "已选中正文片段" : ep ? "当前整集正文" : card ? "根据故事卡生成正文" : "请先完成故事卡"}
                                    <br />{model ? model.channelName + " / " + model.model : "请先在顶部选择文本模型"}
                                </p>
                                <WriterPanel writer={writer} blocked={invalidSelection || blocked || (!ep && !card)} modelReady={!!model}
                                    target={project.name + " · " + project.activeGate + " · 第 " + no + " 集" + (range ? "选区" : "")}
                                    btn={btn} field={field}
                                    transfer={readOnly || locked ? undefined : answer => {
                                        if (instruction && !window.confirm("替换当前创作要求？")) return;
                                        transferred.current = true;
                                        setCommand("自定义");
                                        setInstruction(answer);
                                        document.querySelector<HTMLTextAreaElement>('[aria-label="创作要求"]')?.focus();
                                    }} />
                                {!info.schedule && <ScheduleSetup data={info} episodes={report} cards={cards}
                                    blocked={blocked || !model || readOnly || !!current}
                                    start={setup => {
                                        if (window.innerWidth < 1150) setRight(false);
                                        setNotice("");
                                        void schedule.run(setup);
                                    }} />}
                                <div className="grid grid-cols-2 gap-2">
                                    {commands.map(item => <button key={item} aria-pressed={item === command}
                                        onClick={() => setCommand(item)} className={item === command ? primary : btn}>{item}</button>)}
                                </div>
                                <textarea aria-label="创作要求" className={field + " min-h-28 w-full"}
                                    value={instruction} onChange={e => setInstruction(e.target.value)}
                                    placeholder="补充要求，例如加强反击，但保留身份悬念" />
                                <div className="space-y-2 rounded border p-2">
                                    <p>{project.name} · {project.activeGate} · 仅修改第 {no} 集{range ? "选区" : ""}</p>
                                    {requested.filter(n => n !== no).map(n => numbers.includes(n)
                                        ? <button key={n} className={btn} disabled={blocked} onClick={() => go(n)}>切到要求中提到的第 {n} 集</button>
                                        : <p key={n}>要求中的集号不在当前项目内，请核对。</p>)}
                                    {assets.length > 0 && <p className="break-all">本集正典 · {assets.join("、")}</p>}
                                    {perEpisode && <p>采用后需复核轨道 {track} 的源镜头 {(no - 1) * perEpisode + 1}–{no * perEpisode}。画布不会自动改写。</p>}
                                </div>
                                <button className={primary + " w-full"}
                                    disabled={!canGenerate || (!ep && !card) || (command === "自定义" && !instruction.trim())}
                                    onClick={() => {
                                        if (!confirmTarget()) return;
                                        if (window.innerWidth < 1150) setRight(false);
                                        void run([{ no, range: ep ? range : undefined,
                                            instruction: (ep
                                                ? command
                                                : "根据本集故事卡首次生成完整正文" + (command === "自定义" ? "" : "，侧重" + command)) +
                                                (instruction.trim() ? "。" + instruction.trim() : "") }]);
                                    }}>
                                    {jobs.running ? `正在生成第 ${current?.no ?? no} 集…` : "生成候选稿 · 1 次调用"}
                                </button>
                                <p className="text-muted-foreground">在中间对比候选，采用前保留原稿。</p>
                            </div>}
                            {tab === "素材" && <div className="space-y-3">
                                <Materials key={no} data={info} no={no} blocked={blocked || readOnly}
                                    update={doc.update} saving={setLoading} />
                                <strong className="block">第 {no} 集 · 故事卡</strong>
                                <p className="whitespace-pre-wrap leading-6">{card?.body || "暂无故事卡"}</p>
                                <details><summary>全项目媒体（含后续集，仅供管理）</summary>
                                {!project.mediaAssets?.length && <p>尚未登记媒体资产</p>}
                                {project.mediaAssets?.map(asset => <p key={asset.id} className="break-all border-b py-2">
                                    {asset.name} · {asset.currentVersion} {asset.isPlaceholder ? "（占位）" : ""}
                                </p>)}
                                </details>
                            </div>}
                            {tab === "体检" && (
                                <>
                                    <div className="flex items-center justify-between">
                                        <strong>本地体检 · {report.length ? pending.length + " 项待处理" : "未运行"}</strong>
                                        <button
                                            className={btn}
                                            disabled={blocked}
                                            onClick={() => {
                                                setRevision((x) => x + 1);
                                                setNotice("已按当前正文重新体检");
                                            }}
                                        >
                                            重新体检
                                        </button>
                                    </div>
                                    <p className="text-muted-foreground">正文 {dirty ? "未保存" : info.base.slice(0, 10)} · 本地实时检查</p>
                                    <button className={btn} onClick={() => setTab("审稿")}>
                                        AI 语义审稿 · 第 {no} 集 · {current?.audit && current.no === no && jobs.running ? "运行中"
                                            : !audit ? "未运行" : dirty || audit.base !== info.base ? "已过期"
                                            : audit.error ? "失败" : audit.items.length + " 项"}
                                    </button>
                                    <div className="flex flex-wrap items-center justify-between gap-1">
                                        <strong>G4 正式校验 · {checkingGate ? "运行中" : gateError ? "失败" : !gate ? "未运行"
                                            : dirty || gate.base !== info.base ? "已过期" : gate.passed ? "通过" : "未通过"}</strong>
                                        <button className={btn} disabled={blocked || !report.length} onClick={() => void reviewGate()}>
                                            复检 G4
                                        </button>
                                    </div>
                                    {gateError && <p className="text-destructive">{gateError}</p>}
                                    <p className="text-muted-foreground">本页复检不放行。AI 与 G4 改稿后需分别重检。</p>
                                    <IssuePanel
                                        data={info}
                                        issues={[...issues, ...external].sort((a, b) => a.no - b.no)}
                                        selected={queue}
                                        setSelected={setQueue}
                                        canRun={!!model}
                                        jump={jump}
                                        toggle={(i) => void mutate({ action: "ignore", issue: i.id })}
                                        run={optimize}
                                        busy={blocked || readOnly}
                                        running={jobs.running}
                                        runningText={
                                            current
                                                ? `正在优化第 ${current.no} 集（${jobs.total - jobs.pending.length}/${jobs.total}）…`
                                                : "优化中…"
                                        }
                                        episodeFilter={issueScope}
                                    />
                                </>
                            )}
                            {tab === "数据" && <Statistics report={report} no={no} go={go} />}
                            {tab === "历史" && (
                                <>
                                    <strong>第 {no} 集 · 版本记录</strong>
                                    {!versions.some((v) => v.numbers.includes(no)) && <p>本集还没有保存记录。</p>}
                                    {versions
                                        .filter((v) => v.numbers.includes(no))
                                        .map((v) => (
                                            <button
                                                className="block w-full border-b py-2 text-left hover:bg-accent"
                                                key={v.id}
                                                disabled={blocked}
                                                onClick={() => void openVersion(v)}
                                            >
                                                <p>
                                                    {v.source} · {new Date(v.at).toLocaleString()}
                                                </p>
                                                <p className="line-clamp-2 text-muted-foreground">
                                                    {v.note} {v.model} · 涉及 {v.numbers.join("、")} 集
                                                </p>
                                            </button>
                                        ))}
                                </>
                            )}
                            {tab === "审稿" && (
                                <>
                                    <p>第 {no} 集 · 语义连续性审稿</p>
                                    <button
                                        className={primary}
                                        disabled={blocked || !model || !ep}
                                        onClick={() => void run([{ no, instruction: "", audit: true }])}
                                    >
                                        AI 检查本集 · 1 次调用
                                    </button>
                                    <button
                                        className={btn}
                                        disabled={blocked || !model || !report.length}
                                        onClick={() =>
                                            void run(report.map((e) => ({ no: e.no, instruction: "", audit: true })))
                                        }
                                    >
                                        全剧逐集审稿 · {report.length} 次调用
                                    </button>
                                    <p>{!audit ? (jobs.running && current?.audit ? "审稿中" : "本集尚未审稿")
                                        : audit.base !== info.base || dirty ? "正文发生变化，原审稿已过期"
                                        : audit.error ? "审稿失败 · " + audit.error
                                        : audit.items.length ? "发现 " + audit.items.length + " 项" : "模型未提出问题"}</p>
                                    <button className={btn} onClick={() => openIssues(no)}>查看本集问题与返修队列</button>
                                    {external.filter(i => i.source === "AI" && i.no === no).map(i => (
                                        <button key={i.id} className="block w-full border-b py-2 text-left [overflow-wrap:anywhere]"
                                            onClick={() => jump(i)}>
                                            <p className="text-muted-foreground">{scopeLabel(i)} · {i.excerpt}</p>
                                            <p>{i.reason}</p>
                                            <p>{i.advice}</p>
                                        </button>
                                    ))}
                                    {info.ledger.map((l, i) => (
                                        <p key={i} className="text-destructive">
                                            {l.target} · {l.detail}
                                        </p>
                                    ))}
                                    <p className="text-muted-foreground">下列流程记录可能早于最近修订，供交叉核对。</p>
                                    {[
                                        ["批次审稿与记忆", info.memory],
                                        ["G5 全剧会诊", info.review],
                                    ].map(([label, content]) => (
                                        <details key={label}>
                                            <summary>{label}</summary>
                                            <pre className="whitespace-pre-wrap font-sans leading-6">
                                                {content || "尚无记录"}
                                            </pre>
                                        </details>
                                    ))}
                                </>
                            )}
                        </div>
                    </aside>
                )}
            </div>
            {logOpen && <div className="max-h-36 shrink-0 overflow-auto border-t bg-card p-3">
                <p>{doc.error || schedule.error || notice || currentStatus}</p>
                {plan && <p className="break-all">
                    {plan.gate} · {plan.model.model} · 目标第 {plan.targets.join("、")} 集 · 进度 {plan.cursor}/{plan.targets.length}
                    {plan.skipped.length > 0 && " · 跳过第 " + plan.skipped.join("、") + " 集"}
                    {plan.instruction && " · " + plan.instruction}
                </p>}
                {jobs.pending.map((job, i) => <p key={i}>第 {job.no} 集 · {jobs.failed[job.no] || (i ? "等待" : currentStatus)}</p>)}
                {versions.map(v => <p key={v.id}>{new Date(v.at).toLocaleString()} · {v.source} · 第 {v.numbers.join("、")} 集</p>)}
            </div>}
            <footer className="flex shrink-0 flex-wrap items-center justify-between border-t bg-card px-4 py-2">
                <button className={btn} aria-expanded={logOpen} onClick={() => setLogOpen(!logOpen)}>任务与保存记录 · {currentStatus}</button>
                <button className={btn} disabled={dirty || busy} onClick={() => leave(() => visit("G4"))}>批量续写与正文校验</button>
            </footer>
        </div>
    );
}
