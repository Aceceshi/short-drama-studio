import type { CanvasSnapshot, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import type { CanvasDocumentOp } from "@infinite-canvas/shared/canvas/ops/apply";
import { CanvasNodeType } from "@infinite-canvas/shared/canvas/schema/canvas";

type Shot = ReadonlyCanvasNode;
type Revision = { content: string; time: string; reason: string };

export function revisions(node: Shot): Revision[] {
    const history = node.metadata?.dramaHistory;
    return Array.isArray(history) ? history.filter(item => item && typeof item.content === "string") : [];
}

export function reviseShot(node: Shot, content: string, reason: string): CanvasDocumentOp {
    if (node.metadata?.dramaLocked || node.metadata?.status === "loading") throw new Error("分镜已锁定或正在生成。");
    const before = node.metadata?.content ?? "";
    const history = revisions(node);
    if (before !== content) history.unshift({ content: before, time: new Date().toISOString(), reason });
    return { type: "update_node", id: node.id, metadata: {
        content, status: "success", dramaManaged: true, dramaHistory: history,
        texts: node.metadata?.texts?.map(text => (text.id === (node.metadata?.primaryTextId ?? node.metadata?.texts?.[0]?.id)
            ? { ...text, content } : { ...text })),
    } };
}

export function episodeShots(graph: CanvasSnapshot, script: Shot) {
    const ids = new Set(graph.connections.filter(edge => edge.fromNodeId === script.id).map(edge => edge.toNodeId));
    return graph.nodes.filter(item => ids.has(item.id) && item.type === "text" &&
        item.metadata?.dramaRole === "storyboard-prompt" && item.metadata.dramaEpisode === script.metadata?.dramaEpisode)
        .sort((a, b) => a.position.y - b.position.y);
}

export function shotDuration(script: Shot, shots: Shot[]) {
    return script.metadata?.dramaShotDuration === 30 ||
        /视频时长：30秒|连续镜头指令（30秒）/.test(String(shots[0]?.metadata?.content)) ? 30 : 15;
}

// 提示词和配套视频始终一起移动。保留节点 ID、媒体和既有连线。
export function changeOrder(graph: CanvasSnapshot, script: Shot, index: number, action: "insert" | "delete" | "up" | "down") {
    const shots = episodeShots(graph, script);
    const duration = shotDuration(script, shots);
    const ep = Number(script.metadata?.dramaEpisode);
    const ops: CanvasDocumentOp[] = [];
    const rows = shots.map(shot => {
        const linked = graph.connections.find(edge => edge.fromNodeId === shot.id &&
            graph.nodes.some(n => n.id === edge.toNodeId && n.type === "video"));
        const video = graph.nodes.find(n => n.id === linked?.toNodeId && n.type === "video");
        if (!video || graph.connections.some(edge => edge.toNodeId === video.id &&
            edge.fromNodeId !== shot.id && edge.fromNodeId.startsWith("drama-d3-prompt-"))) {
            throw new Error("请先检查本集分镜和视频节点的一对一连线。");
        }
        return { shot, video };
    });
    const start = script.position.y;
    const height = (row: typeof rows[number]) => Math.max(row.shot.height, row.video.height) + 60;
    const span = () => Math.max(script.height + 60, rows.reduce((sum, row) => sum + height(row), 0));
    const oldSpan = span();
    let focus = rows[index]?.shot.id;
    if (action === "insert") {
        const suffix = crypto.randomUUID();
        const shot = {
            id: "drama-d3-prompt-" + suffix, type: CanvasNodeType.Text, title: "新分镜",
            position: { x: rows[0]?.shot.position.x ?? script.position.x + script.width + 80, y: start },
            width: 380, height: 360,
            metadata: { content: "", dramaRole: "storyboard-prompt", dramaEpisode: ep, dramaTrack: script.metadata?.dramaTrack },
        };
        const video = {
            id: "drama-d3-video-" + suffix, type: CanvasNodeType.Video, title: "新视频",
            position: { x: rows[0]?.video.position.x ?? shot.position.x + shot.width + 80, y: start },
            width: 320, height: 360,
            metadata: { seconds: String(duration), prompt: "根据连线的分镜提示词与角色、场景参考图生成视频。" },
        };
        ops.push({ type: "add_node", node: shot }, { type: "add_node", node: video });
        const connect = (fromNodeId: string, toNodeId: string) => ops.push({
            type: "connect_nodes", connection: { id: crypto.randomUUID(), fromNodeId, toNodeId },
        });
        connect(script.id, shot.id);
        connect(shot.id, video.id);
        const neighbor = rows[index] ?? rows[index - 1];
        for (const edge of graph.connections) {
            if (edge.toNodeId === neighbor?.video.id && edge.fromNodeId.startsWith("drama-asset-")) connect(edge.fromNodeId, video.id);
        }
        rows.splice(index, 0, { shot, video });
        focus = shot.id;
    } else if (action === "delete") {
        const { shot, video } = rows[index];
        if (shot.metadata?.dramaLocked || [shot, video].some(n => n.metadata?.status === "loading")) {
            throw new Error("请先解锁分镜或等待生成结束。");
        }
        ops.push({ type: "delete_node", ids: [shot.id, video.id] });
        rows.splice(index, 1);
        focus = rows[index]?.shot.id ?? rows.at(-1)?.shot.id;
    } else {
        const other = index + (action === "up" ? -1 : 1);
        if (!rows[other]) throw new Error("分镜顺序已变化，请重新选择。");
        [rows[index], rows[other]] = [rows[other], rows[index]];
    }
    let y = start;
    rows.forEach((row, i) => {
        for (const item of [row.shot, row.video]) {
            const label = item === row.shot ? "分镜提示词" : "视频";
            const prompt = item.metadata?.prompt;
            const generated = item === row.video && item.title !== `镜头${ep}-${i + 1} · 视频` && typeof prompt === "string" &&
                /^严格按连线的 D3 分镜提示词与角色、场景参考图生成 镜头\d+-\d+（镜头\d+-(15|30)秒）的连贯视频。$/.test(prompt);
            ops.push({
                type: "update_node", id: item.id,
                ...(generated ? { metadata: { prompt: "根据连线的分镜提示词与角色、场景参考图生成视频。" } } : {}),
                patch: {
                    position: { x: item.position.x, y }, title: `镜头${ep}-${i + 1} · ${label}`,
                },
            });
        }
        y += height(row);
    });
    const dy = span() - oldSpan;
    if (dy) {
        const later = new Set(graph.nodes.filter(n => Number(n.metadata?.dramaEpisode) > ep && n.id.startsWith("drama-d3-")).map(n => n.id));
        for (const edge of graph.connections) {
            if (later.has(edge.fromNodeId) && edge.toNodeId.startsWith("drama-d3-video-")) later.add(edge.toNodeId);
        }
        if (later.size) ops.push({ type: "move_nodes", items: [...later].map(id => ({ id, dy })) });
    }
    return { ops, focus };
}
