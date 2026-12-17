import { useEffect, useRef, useState } from "react";
import { scheduleTargets, type EpisodeSchedule } from "@infinite-canvas/shared/drama-script";
import type { AvailableTextModel } from "./api";
import { message, post, type Desk } from "./use-script";
import { btn, field, primary } from "./script-report";

type Setup = Pick<EpisodeSchedule, "mode" | "goal" | "instruction" | "targets"> & { from: number; to: number };
type Progress = Pick<Desk, "schedule" | "candidates">;

/** A saved schedule never starts on mount. Each step must acknowledge its cursor before the next request. */
export function useSchedule(data: Desk | undefined, model: AvailableTextModel | undefined, update: (d: Desk) => void) {
    const [running, setRunning] = useState(false);
    const [status, setStatus] = useState("");
    const [error, setError] = useState("");
    const active = useRef(false);
    const pause = useRef(false);
    const request = useRef("");
    const stopped = useRef(false);
    const id = data?.project.id;
    function stop() {
        pause.current = true;
        stopped.current = true;
        setStatus("正在停止");
        if (id && request.current) {
            void post(id, { action: "stop", requestId: request.current }, "task").catch(e => setError(message(e)));
        }
    }
    useEffect(() => () => {
        if (active.current) stop();
    }, [id]);

    async function run(setup?: Setup) {
        if (!data || !model || active.current) return;
        active.current = true;
        pause.current = false;
        stopped.current = false;
        setRunning(true);
        setError("");
        setStatus("准备中");
        let latest = data;
        try {
            const { base, project } = data;
            if (setup) {
                const result = await post<Pick<Desk, "schedule">>(project.id, { action: "schedule", base, model, ...setup });
                latest = { ...data, ...result };
                update(latest);
            }
            while (!pause.current) {
                const plan = latest.schedule;
                if (!plan || plan.cursor >= plan.targets.length) break;
                setStatus("处理中");
                request.current = crypto.randomUUID();
                const result = await post<Progress>(project.id, {
                    action: "step", scheduleId: plan.id, cursor: plan.cursor, base, model, requestId: request.current,
                });
                latest = { ...latest, ...result };
                update(latest);
                if (plan.mode === "guided") break;
            }
        } catch (e) {
            if (!stopped.current) setError(message(e));
        } finally {
            request.current = "";
            active.current = false;
            setStatus("");
            setRunning(false);
        }
    }
    async function clear() {
        const plan = data?.schedule;
        if (!plan || !data || active.current) return;
        if (plan.cursor < plan.targets.length && !window.confirm("结束任务会清除剩余安排，已保存的候选会保留。确认结束？")) return;
        setRunning(true);
        try {
            await post(data.project.id, { action: "clearSchedule", scheduleId: plan.id, cursor: plan.cursor, base: data.base });
            update({ ...data, schedule: null });
            setError("");
        } catch (e) {
            setError(message(e));
        } finally {
            setRunning(false);
        }
    }
    function pauseAfterEpisode() {
        pause.current = true;
        setStatus("本集结束后暂停");
    }
    return { running, status, error, stop, pauseAfterEpisode, run, clear };
}

export function ScheduleProgress({ data, model, controller, blocked }: {
    data: Desk;
    model?: AvailableTextModel;
    controller: ReturnType<typeof useSchedule>;
    blocked: boolean;
}) {
    const plan = data.schedule;
    const { running, status, error } = controller;
    if (!plan) return error || status ? <p role="status">{error || status}</p> : null;
    const left = plan.targets.length - plan.cursor;
    const sameModel = model && model.groupId === plan.model.groupId && model.model === plan.model.model &&
        model.scriptId === plan.model.scriptId;
    const reason = plan.base !== data.base || plan.gate !== data.project.activeGate ? "正文或阶段已变化，请结束并重新安排"
        : !sameModel ? "请切回原模型 " + plan.model.model : "";
    return <div className="flex flex-wrap items-center gap-2 border-t pt-1" aria-live="polite">
        <strong>{plan.mode === "guided" ? "引导" : "自动"} · {plan.goal === "draft" ? "续写" : "精修"}</strong>
        <span>进度 {plan.cursor}/{plan.targets.length} · 跳过 {plan.skipped.length}</span>
        {left > 0 ? <>
            <span>第 {plan.targets[plan.cursor]} 集 · {status || "已暂停"}</span>
            {running ? <>
                <button className={btn} disabled={status !== "处理中"} onClick={controller.pauseAfterEpisode}>本集后暂停</button>
                <button className={btn} disabled={status === "正在停止"} onClick={controller.stop}>停止调度</button>
            </> : <>
                <button className={primary} disabled={blocked || !!reason} onClick={() => void controller.run()}>
                    {error ? "重试" : "继续"} · 最多 {plan.mode === "guided" ? 1 : left} 次调用
                </button>
                {reason && <span>{reason}</span>}
            </>}
        </> : <span>已结束，请审核候选</span>}
        {!running && <button className={btn} disabled={blocked} onClick={() => void controller.clear()}>
            {left ? "结束任务" : "关闭记录"}
        </button>}
        {error && <span className="text-destructive [overflow-wrap:anywhere]">{error}</span>}
    </div>;
}

export function ScheduleSetup({ data, episodes, cards, blocked, start }: {
    data: Desk;
    episodes: { no: number }[];
    cards: { no: number }[];
    blocked: boolean;
    start: (setup: Setup) => void;
}) {
    const [mode, setMode] = useState<Setup["mode"]>("guided");
    const [goal, setGoal] = useState<Setup["goal"]>(episodes.length ? "revise" : "draft");
    const [from, setFrom] = useState(1);
    const [to, setTo] = useState(Math.max(episodes.at(-1)?.no ?? 0, cards.at(-1)?.no ?? 0));
    const [instruction, setInstruction] = useState("");
    const targets = scheduleTargets(goal, from, to, episodes, cards, data.locked, data.candidates);
    const calls = mode === "guided" ? Math.min(1, targets.length) : targets.length;
    return <details className="space-y-2 rounded-md border p-2">
        <summary className="cursor-pointer font-medium">创作调度 · 引导 / 自动</summary>
        <div className="grid grid-cols-2 gap-2">
            <select aria-label="创作模式" className={field} value={mode}
                onChange={e => setMode(e.target.value === "auto" ? "auto" : "guided")}>
                <option value="guided">引导 · 逐集</option><option value="auto">自动 · 连续</option>
            </select>
            <select aria-label="阶段目标" className={field} value={goal}
                onChange={e => setGoal(e.target.value === "draft" ? "draft" : "revise")}>
                <option value="revise">精修已有集</option><option value="draft">续写缺失集</option>
            </select>
            <label>从第几集<input className={field + " w-full"} type="number" min={1} value={from || ""}
                onChange={e => setFrom(Number(e.target.value))} /></label>
            <label>到第几集<input className={field + " w-full"} type="number" min={1} value={to || ""}
                onChange={e => setTo(Number(e.target.value))} /></label>
        </div>
        <textarea aria-label="调度要求" className={field + " w-full"} placeholder="全批创作要求（可选）"
            value={instruction} onChange={e => setInstruction(e.target.value)} />
        <p className="max-h-20 overflow-auto [overflow-wrap:anywhere]">
            {targets.length ? "第 " + targets.join("、") + " 集" : "没有可处理的集数"}
        </p>
        <p>跳过锁定集和已有候选。仅生成候选，不自动采用或放行。重开后需手动继续。</p>
        <button className={primary + " w-full"} disabled={blocked || !calls || from < 1 || !Number.isInteger(from) || !Number.isInteger(to)}
            onClick={() => start({ mode, goal, from, to, instruction, targets })}>
            开始{mode === "guided" ? "引导" : "自动创作"} · 最多 {calls} 次调用
        </button>
    </details>;
}
