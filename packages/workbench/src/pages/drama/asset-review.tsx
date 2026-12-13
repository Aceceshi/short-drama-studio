import { useState } from "react";
import { validReferences, type DramaReference } from "@infinite-canvas/shared/drama";
import { CanvasDialog } from "@workbench/components/canvas/canvas-dialog";
import { saveReferences, type AvailableTextModel, type DramaProjectState, type DramaTrack } from "./api";
import { post } from "./use-script";

export interface ReferenceReview {
    rows: DramaReference[];
    shots: { name: string; files: Set<string>; text: string; episode: string }[];
    suggestions: DramaReference[];
}

export function collectReferences(packs: { packName: string; content: string }[], episodes: Map<number, string>,
    perEpisode: number, saved: DramaReference[] = []): ReferenceReview {
    const rows = new Map(saved.map(row => [row.file, row]));
    const suggestions = new Map<string, DramaReference>();
    for (const body of episodes.values()) {
        for (const [, label, names] of body.matchAll(/^[ \t]*(人物|角色|场景|道具)[：:]([^\r\n]+)/gm)) {
            for (const match of names.trim().split(/[、，,；;\s]+/).filter(Boolean)) {
                const file = (label === "人物" ? "角色" : label) + "_" + match + ".png";
                suggestions.set(file, { file, prompt: match, match });
            }
        }
    }
    const shots = packs.map(({ packName, content }, index) => {
        const files = new Set<string>();
        for (const [, file, desc] of content.matchAll(/^-\s*@([^\s：:]+)[：:]?([^\r\n]*)/gm)) {
            files.add(file);
            if (!rows.has(file)) rows.set(file, { file, prompt: desc.trim() || file, match: "" });
        }
        return { name: packName, files, text: content, episode: episodes.get(Math.floor(index / perEpisode) + 1) ?? "" };
    });
    if (shots.every(shot => !shot.files.size)) {
        for (const [file, prompt] of [["角色_主角.png", "主角形象参考"], ["场景_主场景.png", "主场景空间参考"]]) {
            if (!rows.has(file)) rows.set(file, { file, prompt, match: "" });
            for (const shot of shots) shot.files.add(file);
        }
    }
    return { rows: [...rows.values()], shots, suggestions: [...suggestions.values()] };
}

export function referencesShot(row: DramaReference, shot: ReferenceReview["shots"][number]) {
    return shot.files.has(row.file) || Boolean(row.match && (shot.text.includes(row.match) || shot.episode.includes(row.match)));
}

export function AssetReview({ data, project, model, track, close, saved }: {
    model?: AvailableTextModel;
    data: ReferenceReview;
    project: DramaProjectState;
    track: DramaTrack;
    close: () => void;
    saved: (project: DramaProjectState) => void;
}) {
    const [rows, setRows] = useState(data.rows);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [instruction, setInstruction] = useState("");
    const [proposal, setProposal] = useState<{ row: DramaReference; prompt: string }>();
    const suggest = async (row: DramaReference) => {
        setBusy(true);
        setError("");
        try {
            const { prompt } = await post<{ prompt: string }>(project.id, { asset: row, track, instruction, model }, "d3/assets/suggest");
            setProposal({ row, prompt });
        } catch (err) {
            setError(err instanceof Error ? err.message : "改写失败");
        } finally {
            setBusy(false);
        }
    };
    const save = async () => {
        setBusy(true);
        try {
            saved((await saveReferences(project, track, rows)).project);
        } catch (err) {
            setError(err instanceof Error ? err.message : "保存失败");
            setBusy(false);
        }
    };
    return <CanvasDialog open title={"项目参考资产 · 轨道 " + track} width={650} onClose={() => {
        if (!busy && (rows === data.rows || window.confirm("放弃本次资产修改？"))) close();
    }}>
        <fieldset disabled={busy} className="space-y-3 text-sm" onChange={() => setProposal(undefined)}>
            <input aria-label="资产改写要求" className="w-full rounded border bg-background p-2" value={instruction}
                placeholder="例如保留五官，改为雨夜造型" onChange={e => setInstruction(e.target.value)} />
            <p>{!project.d3SpendAuthorized ? "AI 改写需开启 D3 消费授权" : model ? model.channelName + " · " + model.model : "请先配置文本模型"}</p>
            <p>按文件名区分造型。关键词匹配整集正文或镜头提示词，留空时仅按镜头包引用。保存后需重新导入才会更新画布。</p>
            <div className="flex flex-wrap gap-2">
                {data.suggestions.filter(s => !rows.some(row => row.file === s.file)).map(s =>
                    <button key={s.file} className="rounded border p-2" onClick={() => setRows([...rows, s])}>＋ {s.file}</button>)}
                <button className="rounded border p-2" onClick={() => setRows([...rows, { file: "", prompt: "", match: "" }])}>新增造型或道具</button>
            </div>
            {rows.map((row, i) => {
                const required = data.shots.some(shot => shot.files.has(row.file) && rows.find(r => r.file === row.file) === row);
                const media = project.mediaAssets?.find(m => m.track === track && m.name === row.file);
                const edit = (change: Partial<DramaReference>) => setRows(rows.map(r => r === row ? { ...r, ...change } : r));
                return <div key={i} className="space-y-2 rounded border p-3">
                    <div className="flex flex-wrap gap-2">
                        <input className="min-w-0 flex-1 rounded border bg-background p-2" aria-label="参考图文件名" placeholder="角色_雨衣.png"
                            readOnly={required} value={row.file} onChange={e => edit({ file: e.target.value })} />
                        <input className="w-32 rounded border bg-background p-2" aria-label="关键词" placeholder="关键词" value={row.match} onChange={e => edit({ match: e.target.value })} />
                        {!required && <button onClick={() => setRows(rows.filter(r => r !== row))}>移除</button>}
                    </div>
                    <textarea className="w-full rounded border bg-background p-2" aria-label="设定提示词" placeholder="设定提示词"
                        value={row.prompt} onChange={e => edit({ prompt: e.target.value })} />
                    <button className="text-xs underline disabled:opacity-50"
                        disabled={!model || !project.d3SpendAuthorized || !instruction.trim() || !validReferences([row])}
                        onClick={() => void suggest(row)}>AI 改写此项 · 1 次调用</button>
                    {proposal?.row === row && <div className="space-y-2 rounded bg-muted p-2">
                        <p className="whitespace-pre-wrap break-words">{proposal.prompt}</p>
                        <button onClick={() => { edit({ prompt: proposal.prompt }); setProposal(undefined); }}>采用到草稿</button>
                    </div>}
                    <p className="text-xs text-muted-foreground">{media && media.currentVersion + (media.isPlaceholder ? " 占位 · " : " · ")}
                        影响范围 · {data.shots.filter(s => referencesShot(row, s)).map(s => s.name).join("、") || "暂无匹配镜头"}</p>
                </div>;
            })}
            {!validReferences(rows) && <p>请填写唯一图片文件名和设定提示词，关键词首尾不能有空格。</p>}
            {error && <p role="alert">{error}</p>}
            <button className="rounded bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50" disabled={!validReferences(rows)} onClick={save}>保存参考资产</button>
        </fieldset>
    </CanvasDialog>;
}
