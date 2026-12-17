import { useEffect, useRef, useState } from "react";
import { post, message, type Desk } from "./use-script";
import { scriptIndex } from "@infinite-canvas/shared/drama-script";
import type { AvailableTextModel } from "./api";

export interface Work {
    no: number;
    ids?: string[];
    range?: [number, number];
    instruction: string;
    audit?: boolean;
}
export interface Candidate {
    no: number;
    before: string;
    body: string;
    work?: Work;
    model?: AvailableTextModel;
    note: string;
    base: string;
}
export type Audit = { quote: string; reason: string; advice: string };
export function useRewrites(data: Desk | undefined, model: AvailableTextModel | undefined, fail: (s: string) => void) {
    const [candidates, setCandidates] = useState<Candidate[]>([]);
    const [audits, setAudits] = useState<Record<number, { items: Audit[]; base: string; error?: string }>>({});
    const [pending, setPending] = useState<Work[]>([]),
        [failed, setFailed] = useState<Record<number, string>>({});
    const [running, setRunning] = useState(false),
        [paused, setPaused] = useState(false);
    const [total, setTotal] = useState(0);
    const stop = useRef(false),
        pause = useRef(false),
        active = useRef(false);
    const left = useRef<Work[]>([]),
        base = useRef(""),
        selection = useRef<AvailableTextModel | undefined>(undefined);
    const id = data?.project.id;
    async function control(action: string) {
        if (action === "stop") stop.current = true;
        pause.current = action === "pause";
        setPaused(pause.current);
        try {
            if (id && active.current) await post(id, { action }, "task");
        } catch (e) {
            fail(message(e));
        }
    }
    useEffect(
        () => () => {
            if (active.current) void control("stop");
        },
        [id],
    );
    async function run(tasks?: Work[]) {
        if (!data || active.current) return { ok: false, done: 0, failed: 0 };
        if (tasks) {
            if (!model) {
                fail("请先选择文本模型");
                return { ok: false, done: 0, failed: 0 };
            }
            left.current = tasks.filter((w) => w.audit || !data.locked.includes(w.no));
            base.current = data.base;
            selection.current = model;
            setFailed({});
            setTotal(left.current.length);
        } else if (base.current !== data.base) {
            fail("正文已变化，请重新选择问题");
            return { ok: false, done: 0, failed: 0 };
        }
        const work = left.current;
        if (!work.length) return { ok: false, done: 0, failed: 0 };
        active.current = true;
        stop.current = false;
        pause.current = false;
        setPaused(false);
        setRunning(true);
        setPending([...work]);
        fail("");
        let done = 0,
            failedCount = 0;
        try {
            while (work.length && !pause.current && !stop.current) {
                const w = work[0];
                try {
                    if (w.audit) setAudits(old => {
                        const next = { ...old };
                        delete next[w.no];
                        return next;
                    });
                    const res = await post<{ body: string; audit: Audit[]; base: string }>(data.project.id, {
                        ...w,
                        model: selection.current,
                        action: w.audit ? "audit" : "generate",
                        base: data.base,
                    });
                    if (stop.current) break;
                    if (w.audit && res.base !== data.base) throw Error("正文已变化，请重新审稿");
                    if (w.audit) setAudits((old) => ({ ...old, [w.no]: { items: res.audit, base: data.base } }));
                    else {
                        const before = scriptIndex(data.text).find((e) => e.no === w.no)?.body ?? "";
                        setCandidates((old) => [
                            ...old.filter((c) => c.no !== w.no),
                            {
                                no: w.no,
                                work: w,
                                before,
                                body: res.body,
                                note: w.instruction,
                                model: selection.current,
                                base: data.base,
                            },
                        ]);
                    }
                    done++;
                    work.shift();
                    setPending([...work]);
                    setFailed((old) => {
                        const next = { ...old };
                        delete next[w.no];
                        return next;
                    });
                } catch (e) {
                    failedCount++;
                    if (w.audit && !stop.current) setAudits(old => ({
                        ...old, [w.no]: { base: data.base, items: [], error: message(e) },
                    }));
                    if (!stop.current) setFailed({ [w.no]: message(e) });
                    break;
                }
            }
        } finally {
            active.current = false;
            setRunning(false);
        }
        return { ok: done > 0, done, failed: failedCount };
    }
    return { run, control, running, paused, pending, total, failed, candidates, setCandidates, audits };
}
