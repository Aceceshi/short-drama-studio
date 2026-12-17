import { AsyncLocalStorage } from "node:async_hooks";
import { DramaGateError } from "./gates.js";

type Job = { requestId?: string; controller: AbortController; label: string; done: number; paused: boolean; resume?: () => void };
const active = new Map<string, Job>();
const current = new AsyncLocalStorage<Job>();
export function control(id: string, action?: string, requestId?: string) {
    const job = active.get(id);
    if (!job || (requestId && job.requestId !== requestId)) return null;
    if (action === "pause") job.paused = true;
    if (action === "resume" || action === "stop") {
        if (action === "stop") job.controller.abort();
        job.paused = false;
        job.resume?.();
    }
    return { paused: job.paused, label: job.label, done: job.done, stopping: job.controller.signal.aborted };
}
export async function exclusive(id: string, fn: () => Promise<void>, requestId?: string) {
    if (active.has(id)) throw new DramaGateError("BUSY", "项目正在执行任务，请稍后重试", 409);
    const job: Job = { requestId, controller: new AbortController(), label: "处理项目", done: 0, paused: false };
    active.set(id, job);
    try {
        await current.run(job, fn);
    } catch (e) {
        if (job.controller.signal.aborted) throw new DramaGateError("STOP", "任务已停止，已完成结果保留", 409);
        throw e;
    } finally {
        active.delete(id);
    }
}
/** A stopped request must not publish a candidate after model output validation. */
export function checkTaskActive() {
    current.getStore()?.controller.signal.throwIfAborted();
}

export async function modelRequest(prompt: string, run: (signal: AbortSignal) => Promise<string>) {
    const job = current.getStore();
    if (!job) return run(new AbortController().signal);
    job.label =
        prompt.match(
            /(?:只生成|撰写|逐集审核|请精修|处理)第\s*\d+\s*集?(?:[至–]\s*第?\s*\d+\s*集)?|拆书片段 \d+\/\d+/,
        )?.[0] ?? "模型处理中";
    const signal = job.controller.signal;
    signal.throwIfAborted();
    if (job.paused) await new Promise<void>((resolve) => (job.resume = resolve));
    signal.throwIfAborted();
    const answer = await run(signal);
    signal.throwIfAborted();
    job.done++;
    return answer;
}
