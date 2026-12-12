import { tool, zodSchema, type ToolSet } from "ai";
import { z } from "zod";
import type { AgentSkill } from "./skill-parser";
import { useAgentSkillStore } from "@workbench/stores/use-agent-skill-store";

const MAX_INLINE_SKILL_CHARS = 24000;
const MAX_TOOL_FILE_CHARS = 32000;

function findSkill(identifier: string): AgentSkill | undefined {
    const query = identifier.trim().toLowerCase();
    const { skills } = useAgentSkillStore.getState();
    return (
        skills.find((skill) => skill.id === identifier)
        ?? skills.find((skill) => skill.slug.toLowerCase() === query)
        ?? skills.find((skill) => skill.name.toLowerCase() === query)
    );
}

function truncateText(text: string, limit: number): { text: string; truncated: boolean } {
    if (text.length <= limit) return { text, truncated: false };
    return { text: `${text.slice(0, limit)}\n\n[内容过长已截断，完整文件共 ${text.length} 字符]`, truncated: true };
}

export function buildSkillsSystemPrompt(selectedSkills: readonly AgentSkill[], enabledSkills: readonly AgentSkill[]): string {
    const sections: string[] = [];

    if (selectedSkills.length) {
        const blocks = selectedSkills.map((skill) => {
            const { text, truncated } = truncateText(skill.instructions, MAX_INLINE_SKILL_CHARS);
            const otherFiles = skill.files
                .filter((file) => file.path !== skill.entryFile)
                .map((file) => file.path);
            const fileListNote = otherFiles.length
                ? `\n附属文件（需要时请使用 skill_read_file 按路径读取）：\n${otherFiles.map((filePath) => `- ${filePath}`).join("\n")}`
                : "";
            const truncatedNote = truncated ? `\n（提示：主文档较长，如需查看原文细节可用 skill_read_file 读取 ${skill.entryFile}）` : "";
            return `### 技能：${skill.name} (id: ${skill.id})\n简介：${skill.description}\n\n${text}${truncatedNote}${fileListNote}`;
        });
        sections.push(
            `## 本轮已激活的技能（必须优先严格遵循以下技能规范并配合画布工具完成生成）\n${blocks.join("\n\n---\n\n")}`,
        );
    }

    const selectedIds = new Set(selectedSkills.map((skill) => skill.id));
    const catalog = enabledSkills.filter((skill) => !selectedIds.has(skill.id));
    if (catalog.length) {
        const lines = catalog.map((skill) => {
            const extraCount = Math.max(0, skill.files.length - 1);
            const extraText = extraCount ? `（含 ${extraCount} 个附属文件）` : "";
            return `- ${skill.name} (id: ${skill.id}): ${skill.description}${extraText}`;
        });
        sections.push(
            `## 可按需调用的已启用技能\n当用户提及或任务匹配下列技能时，先调用 skill_read 加载该技能主指令，再按需用 skill_read_file 读取附属参考文件并执行画布生成：\n${lines.join("\n")}`,
        );
    }

    return sections.join("\n\n");
}

export function createSkillTools(): ToolSet {
    return {
        skill_read: tool({
            description: "读取指定技能的 SKILL.md 主指令与文件清单。传 skillId（技能 ID、slug 或名称）。",
            inputSchema: zodSchema(z.object({
                skillId: z.string().min(1).describe("技能 ID、slug 或名称"),
            })),
            execute: async ({ skillId }) => {
                const skill = findSkill(skillId);
                if (!skill) {
                    return { ok: false, error: `未找到技能：${skillId}` };
                }
                const { text, truncated } = truncateText(skill.instructions, MAX_TOOL_FILE_CHARS);
                return {
                    ok: true,
                    result: {
                        id: skill.id,
                        name: skill.name,
                        description: skill.description,
                        entryFile: skill.entryFile,
                        instructions: text,
                        truncated,
                        files: skill.files.map((file) => ({ path: file.path, bytes: file.bytes })),
                    },
                };
            },
        }),
        skill_read_file: tool({
            description: "读取技能包中的指定附属文件（如参考规范、提示词模板、脚本源码等）。",
            inputSchema: zodSchema(z.object({
                skillId: z.string().min(1).describe("技能 ID、slug 或名称"),
                filePath: z.string().min(1).describe("技能包内的相对文件路径，例如 references/style.md"),
            })),
            execute: async ({ skillId, filePath }) => {
                const skill = findSkill(skillId);
                if (!skill) {
                    return { ok: false, error: `未找到技能：${skillId}` };
                }
                const normalized = filePath.replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/^\/+/, "");
                const file = skill.files.find((item) => item.path === normalized)
                    ?? skill.files.find((item) => item.path.toLowerCase() === normalized.toLowerCase());
                if (!file) {
                    return {
                        ok: false,
                        error: `技能「${skill.name}」中不存在文件：${filePath}`,
                        availableFiles: skill.files.map((item) => item.path),
                    };
                }
                const { text, truncated } = truncateText(file.content, MAX_TOOL_FILE_CHARS);
                return {
                    ok: true,
                    result: {
                        skillId: skill.id,
                        skillName: skill.name,
                        path: file.path,
                        bytes: file.bytes,
                        content: text,
                        truncated,
                    },
                };
            },
        }),
    };
}
