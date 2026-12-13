import { useEffect, useState } from "react";
import { post, message } from "./use-script";
import { btn } from "./script-report";

type Task = { paused: boolean; label: string; done: number; stopping: boolean };
export function GenerationControl({ id }: { id: string }) {
    const [task, setTask] = useState<Task | null>(null);
    const [error, setError] = useState("");
    async function refresh(action?: string) {
        try {
            setTask((await post<{ task: Task | null }>(id, { action }, "task")).task);
        } catch (e) {
            setError(message(e));
        }
    }
    useEffect(() => {
        void refresh();
        const timer = setInterval(() => void refresh(), 900);
        return () => clearInterval(timer);
    }, [id]);
    return (
        <div className="flex items-center gap-2 text-xs" role="status">
            {error || task?.label || "正在准备"} · 已完成 {task?.done ?? 0} 次模型请求
            <button
                className={btn}
                disabled={!task || task.stopping}
                onClick={() => void refresh(task?.paused ? "resume" : "pause")}
            >
                {task?.paused ? "继续" : "本次返回后暂停"}
            </button>
            <button className={btn} disabled={!task || task.stopping} onClick={() => void refresh("stop")}>
                {task?.stopping ? "正在停止" : "停止"}
            </button>
        </div>
    );
}
