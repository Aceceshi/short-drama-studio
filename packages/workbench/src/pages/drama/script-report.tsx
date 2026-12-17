import { useEffect, useMemo, useState } from "react";
import { scopeLabel, wholeEpisode, type Finding } from "./review";
import { fixes, inspectScript } from "@infinite-canvas/shared/drama-script";
import type { Desk } from "./use-script";
export type Report = ReturnType<typeof inspectScript>;
export const btn =
    "rounded-md border border-border px-2 py-1 hover:bg-accent disabled:opacity-45 disabled:cursor-not-allowed";
export const primary = "rounded-md bg-primary px-3 py-1 text-primary-foreground disabled:opacity-45";
export const field = "min-w-0 rounded-md border border-border bg-background px-2 py-1";
export const percent = (value: number, total: number) => (total ? Math.round((value * 100) / total) + "%" : "—");

export function IssuePanel({
    data,
    issues,
    jump,
    toggle,
    run,
    busy,
    running,
    runningText,
    episodeFilter, selected, setSelected, canRun,
}: {
    data: Desk;
    issues: Finding[];
    jump: (i: Finding) => void;
    toggle: (i: Finding) => void;
    run: (i: Finding[]) => void;
    busy: boolean;
    running?: boolean;
    runningText?: string;
    episodeFilter?: number;
    selected: string[];
    setSelected: (ids: string[]) => void;
    canRun: boolean;
}) {
    const [code, setCode] = useState(""),
        [level, setLevel] = useState(""),
        [state, setState] = useState("待处理");
    const [from, setFrom] = useState(""),
        [to, setTo] = useState("");
    const [source, setSource] = useState("");
    useEffect(() => {
        if (episodeFilter === undefined) return;
        const v = episodeFilter > 0 ? String(episodeFilter) : "";
        setFrom(v);
        setTo(v);
    }, [episodeFilter]);
    const all: Finding[] = [...issues, ...data.resolved];
    const actionable = (i: Finding) => !i.ignored && !i.resolved && i.automatic && !data.locked.includes(i.no);
    const queued = new Set(selected);
    const chosen = issues.filter(i => actionable(i) && queued.has(i.id));
    const list = all.filter(
        (i) =>
            (!source || (i.source ?? "本地") === source) &&
            (!code || i.code === code) &&
            (!level || i.level === level) &&
            (!from || (i.batch?.[1] ?? i.no) >= +from) &&
            (!to || (i.batch?.[0] ?? i.no) <= +to) &&
            (state === "全部" || (state === "返修队列" && actionable(i) && queued.has(i.id)) || state === (i.resolved ? "已解决" : i.ignored ? "已忽略" : "待处理")),
    );
    const eligible = list.filter(actionable);
    const count = new Set(chosen.map((i) => i.no)).size;
    function choose(entries: Finding[], remove = false) {
        const ids = new Set(chosen.map(i => i.id));
        for (const i of entries) {
            if (remove) ids.delete(i.id);
            else ids.add(i.id);
        }
        setSelected([...ids]);
    }
    return (
        <div className="space-y-2">
            <select aria-label="问题来源" className={field + " w-full"} value={source}
                onChange={e => { setSource(e.target.value); setCode(""); }}>
                <option value="">全部来源</option>
                <option>本地</option><option>AI</option><option>G4</option>
            </select>
            <div className="grid grid-cols-2 gap-1">
                <select
                    disabled={!!source && source !== "本地"}
                    aria-label="问题类型"
                    className={field + " col-span-2"}
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                >
                    <option value="">所有类型</option>
                    {Object.entries(fixes).map(([k, label]) => (
                        <option key={k} value={k}>
                            {label}
                        </option>
                    ))}
                </select>
                <select aria-label="等级" className={field} value={level} onChange={(e) => setLevel(e.target.value)}>
                    <option value="">所有等级</option>
                    {["BLOCK", "ERROR", "WARNING", "INFO"].map((k) => (
                        <option key={k}>{k}</option>
                    ))}
                </select>
                <select
                    aria-label="处理状态"
                    className={field}
                    value={state}
                    onChange={(e) => setState(e.target.value)}
                >
                    {["待处理", "返修队列", "已解决", "已忽略", "全部"].map((k) => (
                        <option key={k}>{k}</option>
                    ))}
                </select>
                <input
                    type="number"
                    min={1}
                    className={field}
                    placeholder="起始集"
                    value={from}
                    onChange={(e) => setFrom(e.target.value)}
                />
                <input
                    type="number"
                    min={1}
                    className={field}
                    placeholder="结束集"
                    value={to}
                    onChange={(e) => setTo(e.target.value)}
                />
            </div>
            <div className="flex flex-wrap gap-1">
                <button className={btn} disabled={busy} onClick={() => choose(eligible)}>
                    全选筛选项
                </button>
                <button
                    className={btn}
                    disabled={busy}
                    onClick={() => choose(eligible.filter((i) => ["BLOCK", "ERROR"].includes(i.level)))}
                >
                    仅严重
                </button>
                <button className={btn} onClick={() => setSelected([])}>
                    清空队列
                </button>
            </div>
            <button className="text-primary" onClick={() => {
                setState("返修队列");
                setSource(""); setCode(""); setFrom(""); setTo(""); setLevel("");
            }}>返修队列 · {chosen.length} 项 / {count} 集</button>
            <p className="text-muted-foreground">跨筛选保留，保存新版或离开后清空。入队不调用模型。</p>
            <button className={primary + " w-full"} disabled={!count || busy || !canRun} onClick={() => run(chosen)}>
                {running ? runningText || "优化中…" : `生成队列候选 ${chosen.length} 项 · ${count} 集 · 预计 ${count} 次调用`}
            </button>
            <div className="text-muted-foreground">共 {list.length} 项，跳过已锁定集。解决记录仅供对照。</div>
            {list.map((i, index) => (
                <div key={i.id} className="space-y-1 border-t py-2 leading-5 [overflow-wrap:anywhere]">
                    {list[index - 1]?.no !== i.no && (
                        <label className="flex items-center gap-1 font-semibold">
                            <input
                                type="checkbox"
                                disabled={busy || !eligible.some((j) => j.no === i.no)}
                                checked={
                                    chosen.some((j) => j.no === i.no) &&
                                    eligible.filter((j) => j.no === i.no).every((j) => selected.includes(j.id))
                                }
                                onChange={(e) =>
                                    choose(eligible.filter(j => j.no === i.no), !e.target.checked)
                                }
                            />
                            {i.no ? "第 " + i.no + " 集" : "全剧 / 批次"}
                        </label>
                    )}
                    <div className="flex items-start gap-1">
                        <input
                            aria-label="选择问题"
                            type="checkbox"
                            className="mt-1"
                            disabled={busy || !actionable(i)}
                            checked={actionable(i) && queued.has(i.id)}
                            onChange={(e) => choose([i], !e.target.checked)}
                        />
                        <button className="text-left hover:underline" disabled={i.resolved || !i.no} onClick={() => jump(i)}>
                            <span
                                className={
                                    ["BLOCK", "ERROR"].includes(i.level) ? "text-destructive" : "text-muted-foreground"
                                }
                            >
                                {i.source ?? "本地"} · {i.level} · {scopeLabel(i)}{" "}
                            </span>
                            {i.reason}
                        </button>
                    </div>
                    <p className="line-clamp-2 text-muted-foreground">{i.excerpt}</p>
                    <p>{i.advice}</p>
                    {!i.resolved && !!i.no && (
                        <div className="flex flex-wrap gap-2 text-primary">
                            <button onClick={() => jump(i)}>{wholeEpisode(i) ? "查看整集" : "定位修改"}</button>
                            {!i.source && <button disabled={busy} onClick={() => toggle(i)}>
                                {i.ignored ? "取消忽略" : "忽略"}
                            </button>}
                            {actionable(i) && <button disabled={busy} onClick={() => choose([i], queued.has(i.id))}>
                                {queued.has(i.id) ? "移出队列" : "加入返修"}
                            </button>}
                            {actionable(i) && (
                                <button disabled={busy || !canRun} onClick={() => run([i])}>
                                    定向优化
                                </button>
                            )}
                        </div>
                    )}
                </div>
            ))}
        </div>
    );
}

export function Statistics({ report, no, go }: { report: Report; no: number; go: (n: number) => void }) {
    const ep = report.find((e) => e.no === no);
    const [metric, setMetric] = useState("评分");
    const rows = report.map(
        (e) =>
            ({
                集: e.no,
                评分: e.score,
                有效字: e.words,
                场次: e.scenes,
                台词: e.dialog,
                动作: e.actions,
                独白比: (100 * e.os) / (e.os + e.dialog || 1),
                强语气比: (100 * e.energy) / (e.dialog || 1),
                换手率: (100 * e.switches) / Math.max(e.dialog - 1, 1),
            }) as Record<string, number>,
    );
    if (!rows.length) return <p>写入正文后显示统计。</p>;
    const max = Math.max(1, ...rows.map((r) => r[metric]));
    const total = report.reduce((s, e) => s + e.dialog, 0);
    const roles = [...new Set(report.flatMap((e) => e.cast))]
        .map((name) => ({
            name,
            lines: report.reduce((s, e) => s + (e.voices[name] ?? 0), 0),
            episodes: report.filter((e) => e.cast.includes(name)).length,
        }))
        .sort((a, b) => b.lines - a.lines);
    return (
        <div className="space-y-3 leading-5">
            <p>
                全剧均分{" "}
                <strong className="text-lg">
                    {(report.reduce((s, e) => s + e.score, 0) / report.length).toFixed(1)}
                </strong>{" "}
                / 100
            </p>
            <p className="text-muted-foreground">
                各集及分项从 100 分起，BLOCK / ERROR 扣 20，WARNING 扣 8，INFO 扣 3，最低为
                0。忽略不改分。仅作规则参考，门禁以 Python 复检为准。
            </p>
            {ep && (
                <p>
                    第 {no} 集 · 格式 {ep.metrics.格式} · 台词节奏 {ep.metrics.台词节奏} · 可拍性 {ep.metrics.可拍性}
                    <br />
                    对白 / 动作 {ep.dialog} / {ep.actions} · OS {percent(ep.os, ep.dialog + ep.os)}
                </p>
            )}
            <select className={field} value={metric} onChange={(e) => setMetric(e.target.value)}>
                {Object.keys(rows[0])
                    .slice(1)
                    .map((k) => (
                        <option key={k}>{k}</option>
                    ))}
            </select>
            <div className="max-h-60 overflow-auto">
                {rows.map((r) => (
                    <button
                        className="flex w-full items-center gap-2 hover:bg-accent"
                        key={r.集}
                        onClick={() => go(r.集)}
                    >
                        <span className="w-10">{r.集} 集</span>
                        <progress className="h-2 min-w-0 flex-1 accent-primary" max={max} value={r[metric]} />
                        <span className="w-10">
                            {Math.round(r[metric])}
                            {/比|率/.test(metric) ? "%" : ""}
                        </span>
                    </button>
                ))}
            </div>
            <p className="text-muted-foreground">
                强语气比统计问叹收尾或激烈表演提示，配合换手率观察节奏，不代表情绪优劣。
            </p>
            <details open>
                <summary>角色 · 出场集数 / 发言占比</summary>
                {roles.map((r) => (
                    <div key={r.name} className="flex justify-between">
                        <span>{r.name}</span>
                        {r.episodes} 集 / {percent(r.lines, total)}
                    </div>
                ))}
            </details>
            <details open>
                <summary>问题分布 · 次数 / 单项均分</summary>
                {Object.keys(fixes).map((k) => (
                    <div key={k} className="flex items-center justify-between gap-1">
                        <span title={fixes[k as keyof typeof fixes]} className="truncate">
                            {fixes[k as keyof typeof fixes]}
                        </span>
                        <span className="shrink-0">
                            {report.flatMap((e) => e.issues).filter((i) => i.code === k).length} /{" "}
                            {(report.reduce((s, e) => s + e.metrics[k], 0) / report.length).toFixed(1)}
                        </span>
                    </div>
                ))}
            </details>
        </div>
    );
}

// Align unchanged lines within one episode, pair replacement blocks in source order.
function align(before: string, after: string) {
    const a = before.split("\n"),
        b = after.split("\n");
    const rows: [string | undefined, string | undefined][] = [];
    let x = 0,
        y = 0;
    while (x < a.length || y < b.length) {
        if (a[x] === b[y]) {
            rows.push([a[x++], b[y++]]);
            continue;
        }
        const nextA = b[y] === undefined ? -1 : a.indexOf(b[y], x + 1);
        const nextB = a[x] === undefined ? -1 : b.indexOf(a[x], y + 1);
        if (nextA >= 0 && (nextB < 0 || nextA - x <= nextB - y)) {
            while (x < nextA) rows.push([a[x++], undefined]);
        } else if (nextB >= 0) {
            while (y < nextB) rows.push([undefined, b[y++]]);
        } else rows.push([a[x++], b[y++]]);
    }
    return rows;
}
export function Diff({ before, after, data }: { before: string; after: string; data: Desk }) {
    const rows = useMemo(() => align(before, after), [before, after]);
    const checks = useMemo(
        () =>
            [before, after].map((t) => {
                try {
                    return inspectScript(t, data.project.tier, data.project.genre)[0];
                } catch {
                    return undefined;
                }
            }),
        [before, after, data],
    );
    return (
        <div className="overflow-auto text-sm leading-7">
            <div className="grid grid-cols-2 gap-2">
                {checks.map((e, i) => {
                    const delta = i && checks[0] && e ? e.score - checks[0].score : 0;
                    return (
                        <div key={i}>
                            <strong>
                                {i ? "修改后" : "原稿"} · {e ? e.score + " 分 / " + e.issues.length + " 项" : "无分集"}
                                {i && checks[0] && e && (
                                    <span
                                        className={
                                            " ml-1 " +
                                            (delta > 0
                                                ? "text-emerald-500"
                                                : delta < 0
                                                  ? "text-destructive"
                                                  : "text-muted-foreground")
                                        }
                                    >
                                        ({delta > 0 ? "+" + delta : delta} 分)
                                    </span>
                                )}
                            </strong>
                            {e && (
                                <details className="text-xs">
                                    <summary>查看体检</summary>
                                    {e.issues.map((j) => (
                                        <p key={j.id}>
                                            {j.level} L{j.line} {j.reason}
                                        </p>
                                    ))}
                                </details>
                            )}
                        </div>
                    );
                })}
            </div>
            {rows.map(([a, b], i) => (
                <div key={i} className="grid grid-cols-2 whitespace-pre-wrap break-words">
                    <div
                        className={
                            "border-r px-2 " +
                            (a === b || a === undefined
                                ? ""
                                : b === undefined
                                  ? "bg-red-500/20 line-through"
                                  : "bg-amber-500/15")
                        }
                    >
                        {a || " "}
                    </div>
                    <div
                        className={
                            "px-2 " +
                            (a === b || b === undefined ? "" : a === undefined ? "bg-emerald-500/20" : "bg-primary/15")
                        }
                    >
                        {b}
                    </div>
                </div>
            ))}
        </div>
    );
}
