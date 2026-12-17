import { useState } from "react";
import { clueState, kinds, materialsAt, type Material, type MaterialImpact } from "@infinite-canvas/shared/drama-materials";
import { message, post, type Desk } from "./use-script";
import { btn, field, primary } from "./script-report";

function blank(from: number): Material {
    return { id: "", kind: "人物", name: "", from, aliases: "", detail: "", time: "", holder: "",
        mediaId: "", track: "", file: "", clueId: "" };
}

export function Materials({ data, no, blocked, update, saving }: {
    data: Desk;
    no: number;
    blocked: boolean;
    update: (data: Desk) => void;
    saving: (value: boolean) => void;
}) {
    const { materials, project } = data;
    const [draft, setDraft] = useState<Material>();
    const [impact, setImpact] = useState<MaterialImpact>();
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const rows = materialsAt(materials.rows, no);
    const clues = materials.clues.filter(c => c.from <= no);
    const references = (["J", "S"] as const).flatMap(track =>
        (project.references?.[track] ?? []).map(row => ({ track, file: row.file })));
    const media = project.mediaAssets ?? [];
    const edit = (next?: Material) => {
        setDraft(next);
        setImpact(undefined);
        setError("");
        setNotice("");
    };
    async function submit() {
        if (!draft || blocked) return;
        saving(true);
        setError("");
        try {
            const request = { base: data.base, canonBase: materials.digest, material: draft };
            if (!impact) {
                const result = await post<{ impact: MaterialImpact }>(project.id, { ...request, action: "materialPreview" });
                setImpact(result.impact);
            } else {
                const result = await post<Pick<Desk, "materials" | "project">>(project.id, {
                    ...request, action: "materialSave", fingerprint: impact.fingerprint,
                });
                update({ ...data, ...result });
                edit();
                setNotice("已保存 · 从第 " + draft.from + " 集生效");
            }
        } catch (e) {
            setError(message(e));
            setImpact(undefined);
        } finally {
            saving(false);
        }
    }
    const input = field + " mt-1 w-full";
    return <section aria-label="分集素材" className="space-y-3 [overflow-wrap:anywhere]">
        <div className="flex items-center justify-between">
            <strong>第 {no} 集 · 素材与正典 {project.canonVersion}</strong>
            {!draft && <button className={btn} disabled={blocked} onClick={() => edit(blank(no))}>新增素材</button>}
        </div>
        {notice && <p role="status">{notice}</p>}
        {draft ? <fieldset className="space-y-2" disabled={blocked}>
            <legend>{draft.id ? "追加版本" : "新增素材"} · 按观众得知的集数生效</legend>
            <div className="grid grid-cols-2 gap-2">
                <label>类别<select aria-label="素材类别" className={input} disabled={!!draft.id} value={draft.kind}
                    onChange={e => edit({ ...draft, kind: kinds.find(k => k === e.target.value) ?? "人物", clueId: "", mediaId: "" })}>
                    {kinds.map(k => <option key={k}>{k}</option>)}
                </select></label>
                <label>生效集<input type="number" className={input} min={1} value={draft.from || ""}
                    onChange={e => edit({ ...draft, from: Number(e.target.value) })} /></label>
            </div>
            {([["name", "名称"], ["aliases", "别名（顿号分隔）"], ["time", "剧情时间（可标倒叙）"],
                ["holder", "持有或知情人"]] as const).map(([key, label]) =>
                <label key={key} className="block">{label}<input className={input} value={draft[key]}
                    onChange={e => edit({ ...draft, [key]: e.target.value })} /></label>)}
            <label className="block">本集起可知的设定<textarea className={input + " min-h-16"} value={draft.detail}
                onChange={e => edit({ ...draft, detail: e.target.value })} /></label>
            {draft.kind === "伏笔" && <label className="block">关联台账<select className={input} value={draft.clueId}
                onChange={e => edit({ ...draft, clueId: e.target.value })}>
                <option value="">不关联</option>
                {materials.clues.filter(c => c.from <= draft.from).map(c => <option key={c.id}>{c.id}</option>)}
            </select></label>}
            <label className="block">关联媒体<select className={input} value={draft.mediaId}
                onChange={e => edit({ ...draft, mediaId: e.target.value })}>
                <option value="">不关联</option>
                {media.filter(m => draft.kind !== "声音" || m.kind === "audio").map(m =>
                    <option key={m.id} value={m.id}>{m.track} · {m.name} · {m.currentVersion} · {m.id}</option>)}
            </select></label>
            <label className="block">轨道参考<select className={input} value={draft.track + draft.file}
                onChange={e => {
                    const ref = references.find(r => r.track + r.file === e.target.value);
                    edit({ ...draft, file: ref?.file ?? "", track: ref?.track ?? "" });
                }}>
                <option value="">不关联</option>
                {references.map(r => <option key={r.track + r.file} value={r.track + r.file}>{r.track} · {r.file}</option>)}
            </select></label>
            {impact && <div className="space-y-1 rounded bg-muted p-2" role="status">
                <strong>影响预览 · 第 {draft.from} 集{impact.until ? "至第 " + impact.until + " 集" : "起"}</strong>
                <p>匹配集数 · {impact.episodes.join("、") || "暂无"}</p>
                <p>可能涉及 {impact.shots.length} 个镜头包</p>
                {impact.shots.map(path => <p key={path}>{path}</p>)}
                <p>仅追加正典版本，不修改剧本、媒体、镜头包或画布。</p>
            </div>}
            {error && <p className="text-destructive" role="alert">{error}</p>}
            <div className="flex gap-2">
                <button className={primary} disabled={!draft.name.trim() || !draft.detail.trim() || draft.from < 1}
                    onClick={() => void submit()}>{impact ? "确认保存版本" : "预览影响"}</button>
                <button className={btn} onClick={() => edit()}>取消</button>
            </div>
        </fieldset> : <>
            {!rows.length && <p className="text-muted-foreground">本集暂无生效素材。后续版本不会提前用于本集。</p>}
            {rows.map(row => {
                const asset = media.find(m => m.id === row.mediaId);
                return <article className="space-y-1 rounded border p-2" key={row.id}>
                    <strong>{row.kind} · {row.name}</strong>
                    <p className="text-muted-foreground">第 {row.from} 集起 {row.aliases && "· 别名 " + row.aliases}</p>
                    <p>{row.detail}</p>
                    {row.time && <p>剧情时间 · {row.time}</p>}
                    {row.holder && <p>持有或知情人 · {row.holder}</p>}
                    {row.mediaId && <p>{asset ? asset.track + " · " + asset.name + " · " + asset.currentVersion +
                        (asset.isPlaceholder ? "（占位）" : "") : "媒体已失联"}</p>}
                    {row.file && <p>{row.track} · {row.file}
                        {!references.some(r => r.file === row.file && r.track === row.track) && "（参考已失联）"}</p>}
                    {row.clueId && <p>台账 · {row.clueId}</p>}
                    <button className={btn} disabled={blocked} onClick={() => edit({ ...row, from: no })}>追加版本</button>
                </article>;
            })}
            <strong className="block">伏笔台账 · 本集进度</strong>
            <p className="text-muted-foreground">回收证据与期限沿用 Canon 台账，在高级流程中维护。</p>
            {!clues.length && <p>暂无已埋设伏笔</p>}
            {clues.map(c => <p key={c.id}>{c.id} · 第 {c.from} 集埋设 · {clueState(c, no)}
                {c.due > 0 && " · 期限第 " + c.due + " 集"}</p>)}
        </>}
    </section>;
}
