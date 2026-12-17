import { useEffect, useRef, useState } from "react";
import type { WriterSource, WriterTurn, WriterResult } from "@infinite-canvas/shared/drama-script";
import type { AvailableTextModel } from "./api";
import { message, post, type Desk } from "./use-script";

export function useWriter(data: Desk | undefined, no: number, range: [number, number] | undefined,
    model: AvailableTextModel | undefined) {
    const id = data?.project.id;
    const scope = JSON.stringify([id, data?.base, data?.writerKey, no, range]);
    const [question, setQuestion] = useState("");
    const [turns, setTurns] = useState<WriterTurn[]>([]);
    const [sources, setSources] = useState<WriterSource[]>([]);
    const [error, setError] = useState("");
    const [running, setRunning] = useState(false);
    const active = useRef<string | undefined>(undefined);

    function clear() {
        setQuestion("");
        setTurns([]);
        setSources([]);
        setError("");
        setRunning(false);
    }
    function cancel() {
        const requestId = active.current;
        active.current = undefined;
        if (id && requestId) void post(id, { action: "stop", requestId }, "task").catch(() => {});
    }
    useEffect(() => {
        clear();
        return cancel;
    }, [scope]);

    async function run(ask: boolean) {
        if (!id || !data || active.current) return;
        const requestId = crypto.randomUUID();
        active.current = requestId;
        setRunning(true);
        setError("");
        try {
            const result = await post<WriterResult>(id, {
                projectId: id, base: data.base, writerKey: data.writerKey, no, range, requestId,
                ...(ask ? { action: "writerAsk", model, instruction: question, turns } : { action: "writerContext" }),
            });
            if (active.current !== requestId) return;
            setSources(result.sources);
            if (result.turn) {
                setTurns([...turns, result.turn]);
                setQuestion("");
            }
        } catch (e) {
            if (active.current === requestId) setError(message(e));
        } finally {
            if (active.current === requestId) {
                active.current = undefined;
                setRunning(false);
            }
        }
    }
    return { question, setQuestion, turns, sources, error, running, clear, run, scope,
        stop() { cancel(); setRunning(false); setError("已停止接收本次回答"); } };
}

export function WriterPanel({ writer, blocked, modelReady, transfer, btn, field, target }: {
    writer: ReturnType<typeof useWriter>; blocked: boolean; modelReady: boolean; target: string;
    transfer?: (text: string) => void; btn: string; field: string;
}) {
    const { turns, sources, running, question } = writer;
    return <details className="space-y-2 rounded-md border p-3 break-words">
        <summary className="cursor-pointer font-semibold">项目编剧问答{running && " · 处理中"}</summary>
        <p>{target}</p>
        <p className="text-muted-foreground">只读问答。切换剧集、选区、版本或离开工作台会清空会话。</p>
        <button className={btn} disabled={blocked} onClick={() => void writer.run(false)}>查本集资料</button>
        {sources.map(s => <details key={s.id} open={s.id === "selection"}>
            <summary className="cursor-pointer">{s.label}</summary>
            <p className="max-h-40 overflow-auto whitespace-pre-wrap bg-muted p-2">{s.text}</p>
        </details>)}
        {turns.map((t, i) => <div className="space-y-2 border-t pt-2" key={i}>
            <p className="font-semibold">{t.question}</p>
            <p className="whitespace-pre-wrap leading-6">{t.answer}</p>
            {t.citations.map((c, j) => <blockquote key={j} className="border-l-2 pl-2 text-muted-foreground">
                {sources.find(s => s.id === c.id)?.label} · “{c.quote}”
            </blockquote>)}
            {!t.citations.length && <p>无可核对的原文引文</p>}
            {transfer && <button disabled={blocked} className={btn} onClick={() => transfer(t.answer)}>转为改写要求</button>}
        </div>)}
        {writer.error && <p role="alert">{writer.error}</p>}
        <textarea className={field + " min-h-20 w-full"} aria-label="编剧问题" placeholder="这段对白与上集矛盾吗？"
            disabled={running} value={question} onChange={e => writer.setQuestion(e.target.value)} />
        <div className="flex flex-wrap gap-2">
            {running ? <button className={btn} onClick={writer.stop}>停止问答</button> :
                <button className={btn} disabled={blocked || !modelReady || !question.trim()}
                    onClick={() => void writer.run(true)}>{turns.length ? "追问" : "提问"} · 1 次调用</button>}
            <button className={btn} disabled={running} onClick={writer.clear}>新会话</button>
        </div>
    </details>;
}
