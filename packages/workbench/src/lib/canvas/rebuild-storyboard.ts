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
    const selected = downstreamPromptNodes.map(shot => `第 ${episodePrompts.indexOf(shot) + 1} 镜：${shot.metadata?.content || "新增镜头，请衔接前后剧情"}`);
    const extraInstruction = prompt.trim();
    const aiPrompt = [
        packCount === episodePrompts.length
            ? `请将第 ${epNum} 集剧本拆分为 ${packCount} 个连续的 ${duration} 秒视频生成包，按原镜号顺序覆盖全剧本。`
            : `请为第 ${epNum} 集的指定镜头重推提示词，只输出 ${packCount} 个连续的 ${duration} 秒视频生成包。按以下镜号顺序一一输出，不合并或重分配其他镜头剧情。`,
        ...selected,
        `每个包拆分为 5 个 ${duration / 5} 秒镜头（shots 数组长度必须为 5）。`,
        extraInstruction ? `额外修改要求：${extraInstruction}` : "",
        "请只输出合法 JSON 数组（不要输出解释文字），结构如下：",
        "[",
        JSON.stringify({ visualStyle: "本段 9:16 竖屏电影视觉风格与布光描述", shots: buildTimeSlots(duration).map(slot => `${slot}画面描述`) }),
        "]",
        "要求：每条镜头描述 40–150 字，画面具象可拍，且必须使用 `@角色_主角.png` 和 `@场景_主场景.png` 引用资产，严禁出现 `### 景别`、`镜头目的：`、`Gate`、`TODO` 等字样。",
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
        const pack = parsed[index] as { visualStyle?: unknown; shots?: unknown[] };
        const shots = Array.isArray(pack?.shots) ? pack.shots.map(extractStoryboardShot) : [];
        if (shots.length !== 5 || shots.some(s => !s)) {
            throw new Error(`第 ${index + 1} 个镜头包未返回完整分镜（需 5 条），请重试`);
        }
        const content = formatStoryboardMarkdown(track, duration, String(pack?.visualStyle ?? ""), shots);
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

function formatStoryboardMarkdown(track: "S" | "J", duration: 15 | 30, visualStyle: string, shots: string[]): string {
    const timeSlots = buildTimeSlots(duration);
    const cleanStyle = visualStyle.replace(/Gate|Recycle|Context\s*Pack|TODO|TBD|待补充|占位符/gi, "").trim()
        || (track === "S" ? "9:16 竖屏电影写实，Seedance 2.0 导演轨运镜，冷暖主辅光层次清晰。" : "9:16 竖屏影视写实风格，冷暖对比布光，浅景深电影质感。");
    const lines = track === "S"
        ? ["# Seedance 2.0 导演轨提示词", "", "## 资产锚点", "- @角色_主角.png：主角形象锚点", "- @场景_主场景.png：主场景空间锚点", "", "## 画面基调与运镜", cleanStyle, "", `## 连续镜头指令（${duration}秒）`, ""]
        : ["# 01｜资产引用", "- @角色_主角.png：主角形象参考", "- @场景_主场景.png：主场景空间参考", "", "# 02｜视觉风格", cleanStyle, "", "# 03｜禁止项", "禁止出现文字水印、画面畸变、多手指与光影闪烁。", "", "# 04｜分镜", `视频时长：${duration}秒`, ""];
    for (let i = 0; i < timeSlots.length; i += 1) {
        let shot = shots[i].replace(/Gate|Recycle|Context\s*Pack|TODO|TBD|待补充|占位符|镜头目的[：:]|视频生成执行词[：:]|###\s*(?:景别|机位|构图|画面内容|表演|台词与声音|接戏|布光|镜头目的)/gi, "").trim();
        shot = shot.replace(/^\d+(?:\.\d+)?\s*[-–—]\s*\d+(?:\.\d+)?秒[：:]?\s*/, "");
        if (!shot) throw new Error(`第 ${i + 1} 段缺少画面描述，请重试`);
        if (track === "S") {
            if (!shot.includes("@角色_主角.png")) shot = `@角色_主角.png ${shot}`;
            if (!shot.includes("@场景_主场景.png")) shot = `${shot} 场景参考 @场景_主场景.png。`;
            lines.push(`${timeSlots[i]}：${shot}`);
        } else {
            if (!shot.includes("@角色_主角.png") && !shot.includes("@场景_主场景.png")) shot = `@场景_主场景.png 中，@角色_主角.png ${shot}`;
            if (shot.length > 420) shot = `${shot.slice(0, 415)}。`;
            lines.push(`## ${timeSlots[i]}`);
            lines.push(shot);
        }
    }
    return `${lines.join("\n")}\n`;
}
