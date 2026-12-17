import { randomUUID } from "node:crypto";
import { d3TrackSubDir } from "@infinite-canvas/shared/drama";
import { materialNames, materialsAt, type MaterialBook, type MaterialImpact } from "@infinite-canvas/shared/drama-materials";
import { appendMaterial, CANON_FILE, clueTimeline, materialRows, parseMaterial } from "./canon.js";
import { DramaGateError } from "./gates.js";
import { indexed } from "./revisions.js";
import { digest } from "./writing.js";
import type { DramaProjectState } from "./types.js";
import type { DramaWorkspaceStore } from "./workspace.js";

export function materialBook(canon: string): MaterialBook {
    return { digest: digest(canon), rows: materialRows(canon), clues: clueTimeline(canon) };
}

export interface MaterialInput {
    action: string;
    base: string;
    canonBase?: string;
    material?: unknown;
    fingerprint?: string;
}

/** Recompute on save so approval never applies to a different version or a different impact list. */
export async function changeMaterial(store: DramaWorkspaceStore, project: DramaProjectState, input: MaterialInput,
    canon: string, text: string, cards: string) {
    const book = materialBook(canon);
    if (book.digest !== input.canonBase) throw new DramaGateError("STALE", "正典已更新，请重载后再预览", 409);
    const draft = parseMaterial(input.material);
    const { id, from, track, file, mediaId, clueId } = draft;
    const prior = materialsAt(book.rows, from).find(r => r.id === id);
    if (id && (!prior || prior.kind !== draft.kind))
        throw new DramaGateError("MATERIAL", "请选择当前项目中已生效的同类素材", 422);
    const media = project.mediaAssets?.find(a => a.id === mediaId);
    const reference = track && project.references?.[track]?.find(r => r.file === file);
    if ((mediaId && (!media || (track && media.track !== track) || (draft.kind === "声音" && media.kind !== "audio"))) ||
        ((file || track) && !reference) || (clueId && (draft.kind !== "伏笔" ||
            !book.clues.some(c => c.id === clueId && c.from <= from))))
        throw new DramaGateError("MATERIAL_LINK", "请核对本项目的媒体、轨道、参考文件和已埋设伏笔", 422);

    const until = book.rows.filter(r => r.id === id && r.from > from).sort((a,b) => a.from - b.from)[0]?.from;
    const inRange = (no: number) => no >= from && (!until || no < until);
    const versions = prior ? [prior, draft] : [draft];
    const labels = versions.flatMap(materialNames);
    const matches = (body: string) => labels.some(label => body.includes(label));
    const hits = new Set([...indexed(text), ...indexed(cards)].filter(e => inRange(e.no) && matches(e.body)).map(e => e.no));
    const shots: string[] = [];
    const references = new Set(hits);
    for (const item of await store.listFiles(project.id)) {
        const match = /^(08-AI制作衔接(?:\/[^/]+)?)\/镜头(\d+)-(15|30)秒\/视频生成提示词\.md$/.exec(item.path);
        if (!match) continue;
        const lane = match[1] === d3TrackSubDir("S") ? "S" : match[1] === d3TrackSubDir("J") ? "J"
            : match[1] === "08-AI制作衔接" ? project.d3Track ?? "J" : undefined;
        if (!lane) continue;
        const no = Math.ceil(Number(match[2]) * Number(match[3]) / (project.tier === "2min" ? 120 : 60));
        if (!inRange(no)) continue;
        const body = (await store.readProjectFile(project.id, item.path)).content;
        const files = new Set([...body.matchAll(/@([^\s：:，、]+)/gu)].map(m => m[1]));
        const linked = versions.some(row => {
            const asset = project.mediaAssets?.find(a => a.id === row.mediaId);
            return (row.track === lane && files.has(row.file)) || (asset?.track === lane && files.has(asset.name));
        });
        if (linked || matches(body) || references.has(no)) {
            hits.add(no);
            shots.push(item.path);
        }
    }
    const episodes = [...hits].sort((a, b) => a - b);
    const fingerprint = digest(JSON.stringify([project.id, input.base, book.digest, digest(cards), draft,
        media?.currentVersion, reference, episodes, shots]));
    const impact: MaterialImpact = { fingerprint, episodes, shots, until: until ? until - 1 : undefined };
    if (input.action === "materialPreview") return { impact };
    if (input.fingerprint !== fingerprint) throw new DramaGateError("STALE", "影响范围已变化，请重新预览", 409);
    if (project.upstreamReadOnly || Object.values(project.gates).some(g => g.status === "ESCALATED"))
        throw new DramaGateError("FROZEN", "项目只读或已冻结", 409);
    await store.writeProjectFile(project.id, CANON_FILE, appendMaterial(canon, { ...draft, id: id || randomUUID() }));
    const saved = (await store.readProjectFile(project.id, CANON_FILE)).content;
    return { materials: materialBook(saved), project: await store.getProject(project.id) };
}
