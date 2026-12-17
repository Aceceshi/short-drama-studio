import type { MaterialBook } from "@infinite-canvas/shared/drama-materials";
import { useEffect, useRef, useState } from "react";
import localforage from "localforage";
import { scriptIndex, type Issue, type ScriptCandidate, type EpisodeSchedule } from "@infinite-canvas/shared/drama-script";
import { requestJson, type DramaProjectState } from "./api";

export interface Version {
    id: string;
    at: string;
    source: string;
    note?: string;
    model?: string;
    numbers: number[];
}
export interface Desk {
    writerKey: string;
    materials: MaterialBook;
    project: DramaProjectState;
    candidates: ScriptCandidate[];
    schedule?: EpisodeSchedule | null;
    text: string;
    base: string;
    cards: string;
    review: string;
    memory: string;
    savedAt: string;
    ledger: { target: string; detail: string }[];
    locked: number[];
    ignored: string[];
    resolved: Issue[];
    history: Version[];
}
export type Edit = { source: string; note?: string; model?: string; candidateIds?: string[] };
export function post<T>(id: string, data: unknown, path = "desk") {
    return requestJson<T>("/api/drama/projects/" + encodeURIComponent(id) + "/" + path, {
        method: "POST",
        body: JSON.stringify(data),
    });
}
type Recovery = { text: string; base: string };
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
export function useScript(id: string) {
    const [data, setData] = useState<Desk>();
    const [text, setText] = useState("");
    const current = useRef(""),
        baseline = useRef<Desk | undefined>(undefined);
    const [error, setError] = useState(""),
        [saving, setSaving] = useState(false),
        [attempt, setAttempt] = useState(0);
    const [drafts, setDrafts] = useState<Record<string, Recovery>>({});
    const prefix = "script-recovery/" + id + "/";
    const key = useRef(prefix + crypto.randomUUID());
    const busy = useRef(false);
    const edits = useRef(0);
    const [reloading, setReloading] = useState(false);
    const writes = useRef(Promise.resolve());
    function cache(draft?: Recovery) {
        const name = key.current;
        const task = writes.current.then(async () => {
            if (draft) await localforage.setItem(name, draft);
            else await localforage.removeItem(name);
        });
        writes.current = task.catch(() => setError("本机草稿更新失败，请先复制正文"));
        return task;
    }
    const dirty = !!data && text !== data.text;
    function update(info: Desk) {
        setData(info);
        baseline.current = info;
    }
    async function load() {
        if (busy.current) return;
        busy.current = true;
        setReloading(true);
        setError("");
        const revision = edits.current;
        try {
            const previous = baseline.current;
            if (previous && current.current !== previous.text)
                await cache({ text: current.current, base: previous.base });
            const info = await post<Desk>(id, { action: "load" });
            const found: Record<string, Recovery> = {};
            await localforage.iterate<Recovery, void>((value, name) => {
                if (name.startsWith(prefix) && value.text !== info.text) found[name] = value;
            });
            if (revision !== edits.current) {
                setError("重载期间正文已编辑，请重新载入");
                return;
            }
            if (found[key.current]) key.current = prefix + crypto.randomUUID();
            setDrafts(found);
            current.current = info.text;
            setText(info.text);
            update(info);
            setAttempt(0);
        } catch (e) {
            setError(message(e));
        } finally {
            busy.current = false;
            setReloading(false);
        }
    }
    useEffect(() => {
        void load();
    }, [id]);
    function edit(value: string) {
        edits.current++;
        current.current = value;
        setText(value);
        setAttempt(0);
        setError("");
        const info = baseline.current;
        if (info) void cache(value === info.text && !busy.current ? undefined : { text: value, base: info.base });
    }
    async function save(value = current.current, change: Edit = { source: "手动保存" }) {
        const info = baseline.current;
        if (!info || busy.current) return false;
        busy.current = true;
        const revision = edits.current;
        setSaving(true);
        setError("");
        try {
            scriptIndex(value);
            const result = await post<Partial<Desk> & Pick<Desk, "base">>(id, { action: "save", text: value, base: info.base, ...change });
            update({ ...info, ...result, text: value });
            if (revision === edits.current || current.current === value) {
                current.current = value;
                setText(value);
                void cache();
            } else {
                void cache({ text: current.current, base: result.base });
            }
            setAttempt(0);
            return result.base;
        } catch (e) {
            setError(message(e));
            setAttempt((n) => n + 1);
            return false;
        } finally {
            busy.current = false;
            setSaving(false);
        }
    }
    useEffect(() => {
        if (!dirty || saving || reloading || attempt > 2 || error.includes("已变动")) return;
        const timer = setTimeout(
            () => void save(current.current, { source: "自动保存" }),
            attempt ? 2000 * attempt : 1200,
        );
        return () => clearTimeout(timer);
    }, [dirty, text, saving, reloading, attempt, error]);
    useEffect(() => {
        if (!dirty && !saving) return;
        function warn(e: BeforeUnloadEvent) {
            e.preventDefault();
            e.returnValue = "";
        }
        function guard(e: MouseEvent) {
            if ((e.target as Element).closest("a[href]")) {
                e.preventDefault();
                e.stopPropagation();
                setError("请先保存正文再离开");
            }
        }
        window.addEventListener("beforeunload", warn);
        document.addEventListener("click", guard, true);
        return () => {
            window.removeEventListener("beforeunload", warn);
            document.removeEventListener("click", guard, true);
        };
    }, [dirty, saving]);
    async function discard(name: string) {
        await localforage.removeItem(name);
        setDrafts((old) => Object.fromEntries(Object.entries(old).filter(([k]) => k !== name)));
    }
    return { data, update, load, text, edit, error, setError, reloading, saving, dirty, save, drafts, discard };
}
