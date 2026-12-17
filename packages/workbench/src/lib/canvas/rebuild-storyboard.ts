import type { CanvasNodeContext, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { buildTimeSlots } from "@infinite-canvas/shared/drama";
import { requestImageQuestion } from "@workbench/services/api/image";
import type { AiConfig } from "@workbench/stores/use-config-store";
import { reviseShot, shotDuration } from "./storyboard";

export async function rebuildStoryboard(
    ctx: CanvasNodeContext, config: AiConfig, scriptNode: ReadonlyCanvasNode,
    episodePrompts: ReadonlyCanvasNode[], downstreamPromptNodes: ReadonlyCanvasNode[], prompt: string,
) {
    const scriptText = String(scriptNode.metadata?.content || "").trim();
    if (!scriptText) {
        throw new Error("请先填写剧本原文。");
    }
    const track = scriptNode.metadata?.dramaTrack === "S" ? "S" : "J";
    const epNum = Number(scriptNode.metadata?.dramaEpisode) || 1;
    const packCount = downstreamPromptNodes.length;
    const duration = shotDuration(scriptNode, episodePrompts);
    const graph = ctx.getSnapshot();
    const references = downstreamPromptNodes.map(shot => {
        const video = graph.connections.find(edge => edge.fromNodeId === shot.id &&
            graph.nodes.some(node => node.id === edge.toNodeId && node.type === "video"));
        const inputs = new Set(graph.connections.filter(edge => edge.toNodeId === video?.toNodeId).map(edge => edge.fromNodeId));
        return graph.nodes.flatMap(node => {
            if (!inputs.has(node.id) || !node.id.startsWith("drama-asset-")) return [];
            const file = node.metadata?.dramaAssetFile ?? node.title?.match(/^资产(?:出)?图：@(.+)$/)?.[1];
            return typeof file === "string" && file ? ["@" + file] : [];
        });
    });
    const selected = downstreamPromptNodes.map((shot, index) =>
        `第 ${episodePrompts.indexOf(shot) + 1} 镜：${linkedText(shot.metadata?.content || "新增镜头，请衔接前后剧情", references[index])}\n本镜可引用：${references[index].join("、") || "无"}`);
    // 模型按本集镜号顺序回包，这里先把选中镜头排成同一顺序再逐个取用。
    const order = downstreamPromptNodes.map((_, index) => index)
        .sort((a, b) => episodePrompts.indexOf(downstreamPromptNodes[a]) - episodePrompts.indexOf(downstreamPromptNodes[b]));
    const extraInstruction = prompt.trim();
    const aiPrompt = [
        packCount === episodePrompts.length
            ? `请将第 ${epNum} 集剧本拆分为 ${packCount} 个连续的 ${duration} 秒视频生成包，按原镜号顺序覆盖全剧本。`
            : `请为第 ${epNum} 集的指定镜头重推提示词，只输出 ${packCount} 个连续的 ${duration} 秒视频生成包。按以下镜号顺序一一输出，不合并或重分配其他镜头剧情。`,
        ...order.map(index => selected[index]),
        `每个包拆分为 5 个 ${duration / 5} 秒镜头（shots 数组长度必须为 5）。`,
        extraInstruction ? `额外修改要求：${extraInstruction}` : "",
        "请只输出合法 JSON 数组（不要输出解释文字），结构如下：",
        "[",
        JSON.stringify({ visualStyle: "本段 9:16 竖屏电影视觉风格与布光描述", shots: buildTimeSlots(duration).map(slot => `${slot}画面描述`) }),
        "]",
        "要求：每条镜头描述 40–150 字，画面具象可拍，仅引用各镜可用资产，严禁出现 `### 景别`、`镜头目的：`、`Gate`、`TODO` 等字样。",
        `\n【剧本原文】：\n${scriptText.slice(0, 4500)}`,
    ].filter(Boolean).join("\n");

    const raw = await requestImageQuestion(config, [{ role: "user", content: aiPrompt }], () => {}, {
        signal: ctx.scope.signal,
        taskId: crypto.randomUUID(),
        target: { page: "canvas", projectId: ctx.getSnapshot().projectId, nodeId: scriptNode.id },
    });
    const parsed = parseStoryboardJson(raw);
    if (!Array.isArray(parsed) || parsed.length !== packCount) {
        throw new Error(`分镜模型未返回完整的 ${packCount} 个镜头包，请重试`);
    }
    const ops = downstreamPromptNodes.map((targetNode, index) => {
        // 单个镜头重推时模型只回一个包，整集重推按镜号一一对应。
        const pack = parsed[packCount === 1 ? 0 : order.indexOf(index)] as { visualStyle?: unknown; shots?: unknown[] };
        const shots = Array.isArray(pack?.shots) ? pack.shots.map(extractStoryboardShot) : [];
        if (shots.length !== 5 || shots.some(s => !s)) {
            throw new Error(`第 ${index + 1} 个镜头包未返回完整分镜（需 5 条），请重试`);
        }
        const content = formatStoryboardMarkdown(track, duration, String(pack?.visualStyle ?? ""), shots, references[index]);
        return reviseShot(targetNode, content, "重推");
    });
    return ops;
}

function parseStoryboardJson(raw: string): unknown {
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = (fenced ? fenced[1] : raw).trim();
    const start = candidate.indexOf("[");
    const end = candidate.lastIndexOf("]");
    if (start === -1 || end === -1 || end <= start) return null;
    try {
        return JSON.parse(candidate.slice(start, end + 1));
    } catch {
        return null;
    }
}

function extractStoryboardShot(item: unknown): string {
    if (typeof item === "string") return item.trim();
    if (item && typeof item === "object") {
        const record = item as Record<string, unknown>;
        for (const key of ["prompt", "description", "content", "text", "shot"]) {
            if (typeof record[key] === "string" && record[key].trim()) return record[key].trim();
        }
    }
    return "";
}

/** Apply the same edge allowlist to old prompts and both model output fields. */
function linkedText(text: string, references: string[]) {
    return text.replace(/@[^\s@，。；、：:,;]+\.(?:png|webp|jpe?g)/giu, ref => references.includes(ref) ? ref : "");
}

function formatStoryboardMarkdown(track: "S" | "J", duration: 15 | 30, visualStyle: string, shots: string[], references: string[]): string {
    const timeSlots = buildTimeSlots(duration);
    const cleanStyle = linkedText(visualStyle, references).replace(/Gate|Recycle|Context\s*Pack|TODO|TBD|待补充|占位符/gi, "").trim()
        || (track === "S" ? "9:16 竖屏电影写实，Seedance 2.0 导演轨运镜，冷暖主辅光层次清晰。" : "9:16 竖屏影视写实风格，冷暖对比布光，浅景深电影质感。");
    const anchors = references.length
        ? references.map(ref => "- " + ref + "：画布参考图")
        : ["- 本镜未连线参考资产，不指定默认资产。"];
    const lines = track === "S"
        ? ["# Seedance 2.0 导演轨提示词", "", "## 资产锚点", ...anchors, "", "## 画面基调与运镜", cleanStyle, "", `## 连续镜头指令（${duration}秒）`, ""]
        : ["# 01｜资产引用", ...anchors, "", "# 02｜视觉风格", cleanStyle, "", "# 03｜禁止项", "禁止出现文字水印、画面畸变、多手指与光影闪烁。", "", "# 04｜分镜", `视频时长：${duration}秒`, ""];
    for (let i = 0; i < timeSlots.length; i += 1) {
        let shot = shots[i].replace(/Gate|Recycle|Context\s*Pack|TODO|TBD|待补充|占位符|镜头目的[：:]|视频生成执行词[：:]|###\s*(?:景别|机位|构图|画面内容|表演|台词与声音|接戏|布光|镜头目的)/gi, "").trim();
        shot = shot.replace(/^\d+(?:\.\d+)?\s*[-–—]\s*\d+(?:\.\d+)?秒[：:]?\s*/, "");
        shot = linkedText(shot, references);
        shot = shot.replace(/\s{2,}/g, " ").replace(/^[\s，。；、：:,.;]+|[\s，、：:,;]+$/gu, "");
        if (!shot) throw new Error(`第 ${i + 1} 段缺少画面描述，请重试`);
        if (track === "S") {
            lines.push(`${timeSlots[i]}：${anchor(shot, references)}`);
        } else {
            if (shot.length > 420) shot = `${shot.slice(0, 415)}。`;
            lines.push(`## ${timeSlots[i]}`, anchor(shot, references));
        }
    }
    return `${lines.join("\n")}\n`;
}

// 引用统一放在段首，逐段补齐模型漏写的连线资产。
function anchor(shot: string, references: string[]) {
    const missing = references.filter(ref => !shot.includes(ref));
    return missing.length ? missing.join(" ") + " " + shot : shot;
}
