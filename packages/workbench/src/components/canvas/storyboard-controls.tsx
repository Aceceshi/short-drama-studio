import { useState, useSyncExternalStore } from "react";
import { Link } from "react-router-dom";
import { ArrowDown, ArrowUp, Lock, Unlock, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { CanvasNodeContext, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import type { CanvasDocumentOp } from "@infinite-canvas/shared/canvas/ops/apply";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import type { AiConfig } from "@workbench/stores/use-config-store";
import { changeOrder, episodeShots, revisions, reviseShot, shotDuration } from "@workbench/lib/canvas/storyboard";
import { rebuildStoryboard } from "@workbench/lib/canvas/rebuild-storyboard";
import { CanvasDialog } from "./canvas-dialog";

type Props = { ctx: CanvasNodeContext; config: AiConfig; prompt: string };

export function StoryboardControls({ ctx, config, prompt }: Props) {
    const graph = useSyncExternalStore(ctx.subscribe, ctx.getSnapshot);
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [focus, setFocus] = useState(ctx.node.id);
    const [checked, setChecked] = useState<string[]>([]);
    const [version, setVersion] = useState(-1);
    const [deleting, setDeleting] = useState("");
    const [error, setError] = useState("");
    const [preview, setPreview] = useState<{ ops: CanvasDocumentOp[]; revision: typeof graph.revision }>();
    const single = ctx.node.metadata?.dramaRole === "storyboard-prompt";
    const script = graph.nodes.find(n => n.metadata?.dramaRole === "episode-script" &&
        (single ? n.metadata.dramaEpisode === ctx.node.metadata?.dramaEpisode &&
            graph.connections.some(e => e.fromNodeId === n.id && e.toNodeId === ctx.node.id) : n.id === ctx.node.id));
    if (!script) return <p className="pt-2 text-xs">请连接本集剧本原文后再管理分镜。</p>;

    const shots = episodeShots(graph, script);
    const index = Math.max(0, shots.findIndex(n => n.id === focus));
    const active = shots[index];
    const locked = Boolean(active?.metadata?.dramaLocked);
    const available = shots.filter(n => !n.metadata?.dramaLocked && n.metadata?.status !== "loading");
    const selected = available.filter(n => checked.includes(n.id));
    const targets = single ? available.filter(n => n.id === ctx.node.id) : available;
    const history = active ? revisions(active) : [];
    const old = history[version];
    const duration = shotDuration(script, shots);
    const choose = (id: string) => {
        setFocus(id);
        setVersion(-1);
        setDeleting("");
        setError("");
    };
    const apply = async (make: () => CanvasDocumentOp[] | Promise<CanvasDocumentOp[]>, message: string, next?: string, review = false) => {
        if (busy) return;
        setBusy(true);
        setError("");
        try {
            const ops = await make();
            const current = ctx.getSnapshot();
            if (current.revision !== graph.revision) throw new Error("画布已更新，为保留新内容，本次未写入。请核对后重试。");
            if (review) {
                setPreview({ ops, revision: graph.revision });
                return;
            }
            await ctx.transact([...ops, { type: "update_node", id: script.id, metadata: { dramaManaged: true } }]);
            setPreview(undefined);
            choose(next ?? focus);
            toast.success(message, workbenchMessageOptions.success);
        } catch (err) {
            if (!ctx.scope.signal.aborted) {
                const text = err instanceof Error ? err.message : "分镜操作未完成";
                setError(text);
                toast.error(text, workbenchMessageOptions.error);
            }
        } finally {
            setBusy(false);
        }
    };
    const rebuild = (items: ReadonlyCanvasNode[]) => {
        if (!items.length) return;
        void apply(() => rebuildStoryboard(ctx, config, script, shots, items, prompt), "", undefined, true);
    };
    const order = (action: Parameters<typeof changeOrder>[3], at = index) => {
        try {
            const result = changeOrder(graph, script, at, action);
            void apply(() => result.ops, "已更新本集分镜与视频节点", result.focus);
        } catch (err) {
            setError(err instanceof Error ? err.message : "无法调整分镜");
        }
    };
    const toggle = (id: string) => setChecked(ids => ids.includes(id) ? ids.filter(key => key !== id) : [...ids, id]);

    return <>
        <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
            {typeof script.metadata?.dramaProjectId === "string" && typeof ctx.node.metadata?.dramaPackPath === "string" &&
                <Link className="text-xs underline" to={`/drama/${encodeURIComponent(script.metadata.dramaProjectId)}?shot=${encodeURIComponent(ctx.node.metadata.dramaPackPath)}`}>查看源镜头</Link>}
            <Button size="sm" variant="ghost" onClick={() => {
                choose(ctx.node.id);
                setChecked(shots.filter(n => graph.selection.nodeIds.includes(n.id)).map(n => n.id));
                setOpen(true);
            }}>分镜管理</Button>
            <Button size="sm" disabled={busy || ctx.isGenerating || !targets.length} onClick={() => rebuild(targets)}>
                {busy ? "处理中…" : single ? (ctx.node.metadata?.dramaLocked ? "本镜已锁定" : "重推本镜") : `重推分镜 (${targets.length})`}
            </Button>
        </div>
        <CanvasDialog title={`第 ${script.metadata?.dramaEpisode} 集 · 分镜管理`} width={1120} open={open} onClose={() => setOpen(false)}>
            <div data-canvas-no-zoom className="space-y-3 text-sm" onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
                <div className="flex flex-wrap items-center gap-2">
                    <span className="mr-auto opacity-70">轨道 {script.metadata?.dramaTrack === "S" ? "S" : "J"} · {shots.length} 镜 × {duration} 秒 · 共 {shots.length * duration} 秒，仅修改画布</span>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => order("insert", shots.length)}><Plus />末尾新增</Button>
                    <Button size="sm" disabled={busy || !selected.length} onClick={() => rebuild(selected)}>重推选中 ({selected.length})</Button>
                </div>
                {error && <p role="alert" className="text-destructive">{error}</p>}
                <div className="grid gap-3 md:grid-cols-[180px_1fr_1.3fr]">
                    <div className="space-y-1">
                        <Button size="sm" variant="ghost" disabled={!available.length || busy}
                            onClick={() => setChecked(selected.length === available.length ? [] : available.map(n => n.id))}>
                            {selected.length === available.length && available.length ? "取消全选" : "全选未锁定"}
                        </Button>
                        <div className="max-h-[48vh] space-y-1 overflow-y-auto">
                            {shots.map((shot, i) => <div key={shot.id} className={`flex items-center gap-2 rounded-md px-2 ${active === shot ? "bg-accent text-accent-foreground" : "hover:bg-accent/60"}`}>
                                <input type="checkbox" aria-label={`选择第 ${i + 1} 镜`} disabled={busy || !available.includes(shot)}
                                    checked={selected.includes(shot)} onChange={() => toggle(shot.id)} />
                                <button className="flex flex-1 items-center justify-between py-2" onClick={() => choose(shot.id)}>
                                    第 {i + 1} 镜{Boolean(shot.metadata?.dramaLocked) && <Lock className="size-3.5" aria-label="已锁定" />}
                                </button>
                            </div>)}
                        </div>
                    </div>
                    <section className="min-w-0">
                        <h3 className="mb-2 font-medium">剧本原文</h3>
                        <div className="h-[48vh] overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/50 p-3 leading-6">{script.metadata?.content}</div>
                    </section>
                    {active ? <section className="min-w-0">
                        <div className="mb-2 flex flex-wrap items-center gap-2">
                            <h3 className="mr-auto font-medium">第 {index + 1} 镜</h3>
                            <Button size="sm" variant="ghost" disabled={busy} onClick={() => {
                                void apply(() => [{ type: "update_node", id: active.id, metadata: { dramaLocked: !locked } }], locked ? "已解锁" : "已锁定，重推时将跳过");
                                setChecked(ids => ids.filter(id => id !== active.id));
                            }}>{locked ? <Unlock /> : <Lock />}{locked ? "解锁" : "锁定"}</Button>
                            <select className="max-w-full rounded border bg-popover px-2 py-1 text-popover-foreground" aria-label="分镜版本" value={version}
                                onChange={event => { setDeleting(""); setVersion(Number(event.target.value)); }}>
                                <option value={-1}>当前版本 V{history.length + 1}</option>
                                {history.map((item, i) => <option key={i} value={i}>V{history.length - i} · {item.reason}前 · {new Date(item.time).toLocaleString()}</option>)}
                            </select>
                        </div>
                        <div className="h-[41vh] overflow-auto whitespace-pre-wrap break-words rounded-md border p-3 leading-6">{(old?.content ?? active.metadata?.content) || "空分镜，可勾选重推或双击画布节点填写内容。"}</div>
                        <div className="mt-2 flex flex-wrap gap-1">
                            {old ? <Button size="sm" disabled={busy || locked} onClick={() => void apply(() => [reviseShot(active, old.content, "恢复")], "已恢复，原内容已保留在历史中")}>恢复此版本</Button> : <>
                                <Button size="sm" variant="ghost" disabled={busy || !index} onClick={() => order("up")}><ArrowUp />上移</Button>
                                <Button size="sm" variant="ghost" disabled={busy || index === shots.length - 1} onClick={() => order("down")}><ArrowDown />下移</Button>
                                <Button size="sm" variant="ghost" disabled={busy} onClick={() => order("insert", index + 1)}><Plus />在后面插入</Button>
                                <Button size="sm" variant="ghost" disabled={busy || locked} onClick={() => setDeleting(active.id)}><Trash2 />删除</Button>
                            </>}
                        </div>
                        {deleting === active.id && !old && <div className="mt-2 space-y-2 rounded border p-3">
                            <p>删除第 {index + 1} 镜的提示词、版本记录和配套视频节点？关联连线也会移除。</p>
                            <Button size="sm" variant="ghost" onClick={() => setDeleting("")}>取消</Button>
                            <Button size="sm" variant="destructive" disabled={busy || locked} onClick={() => order("delete")}>确认删除</Button>
                        </div>}
                    </section> : <p>本集暂无分镜，请点击「末尾新增」。</p>}
                </div>
                <p className="text-xs opacity-65">锁定后将跳过重推。恢复会保留当前版本。新增与排序会同步调整视频节点位置，不生成视频。</p>
            </div>
        </CanvasDialog>
        <CanvasDialog open={!!preview} title="核对分镜候选" width={820} onClose={() => !busy && setPreview(undefined)}>
            {preview && <div className="space-y-3 text-sm">
                {preview.ops.map(op => op.type === "update_node" && <section key={op.id}>
                    <h3>{shots.find(n => n.id === op.id)?.title}</h3>
                    <div className="grid gap-3 whitespace-pre-wrap break-words rounded border p-3 md:grid-cols-2">
                        <p className="opacity-70">原稿{"\n"}{shots.find(n => n.id === op.id)?.metadata?.content}</p>
                        <p>候选{"\n"}{op.metadata?.content}</p>
                    </div>
                </section>)}
                {preview.revision !== graph.revision && <p>画布已更新，请重新生成候选。</p>}
                <Button disabled={busy || preview.revision !== graph.revision}
                    onClick={() => void apply(() => preview.ops, "已采用分镜候选")}>采用 {preview.ops.length} 条分镜</Button>
                <Button variant="ghost" disabled={busy} onClick={() => setPreview(undefined)}>放弃</Button>
            </div>}
        </CanvasDialog>
    </>;
}
