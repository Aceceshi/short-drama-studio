import { randomUUID } from "node:crypto";
import { scheduleTargets, type EpisodeSchedule } from "@infinite-canvas/shared/drama-script";
import { DramaGateError, getGateMissingRequirements } from "./gates.js";
import { indexed, type metadata } from "./revisions.js";
import type { DramaProjectState } from "./types.js";

type Meta = Awaited<ReturnType<typeof metadata>>;
export interface ScheduleInput {
    base: string;
    scheduleId?: string;
    cursor?: number;
    mode?: EpisodeSchedule["mode"];
    goal?: EpisodeSchedule["goal"];
    from?: number;
    to?: number;
    targets?: number[];
    instruction: string;
    model?: EpisodeSchedule["model"];
}

function requireReady(ok: unknown, message: string): asserts ok {
    if (!ok) throw new DramaGateError("SCHEDULE", message, 409);
}

/** Never move a human gate or infer spending approval from a writing request. */
export function writingGate(project: DramaProjectState) {
    const gate = project.activeGate;
    requireReady(!project.upstreamReadOnly && !project.d3Enabled && gate !== "G8",
        "已到制作与消费授权节点，请人工确认");
    requireReady(gate !== "G7" && gate !== "G7B", "已到定稿节点，请人工审核");
    requireReady((gate === "G4" || gate === "G6") && !project.reconcileScript &&
        !Object.values(project.gates).some(g => g.status === "ESCALATED") &&
        ["IN_PROGRESS", "RECYCLE"].includes(project.gates[gate].status) &&
        project.gates[gate === "G4" ? "G3" : "G5"].status === "GO",
        "请先完成前置审批、解冻或核对故事卡");
    requireReady(getGateMissingRequirements(project, gate).length > 0, "本阶段已完成校验，请先人工审批");
    requireReady(project.tier !== "2min" || project.specialApprover, "请先完成两分钟专项审批");
    return gate;
}

export function createSchedule(project: DramaProjectState, meta: Meta, input: ScheduleInput,
    text: string, cards: string): EpisodeSchedule {
    const gate = writingGate(project);
    const { goal, mode, from, to, model, instruction } = input;
    requireReady(!meta.schedule, "请先结束原任务");
    requireReady((goal === "draft" || goal === "revise") && (mode === "guided" || mode === "auto") &&
        typeof instruction === "string" && typeof from === "number" && typeof to === "number" &&
        Number.isSafeInteger(from) && Number.isSafeInteger(to) && from > 0 && from <= to, "请核对模式、目标和集数范围");
    requireReady(goal !== "draft" || gate === "G4", "精修阶段仅可修改已有正文");
    requireReady(model && [model.groupId, model.model, model.scriptId].every(v => typeof v === "string" && v.trim()),
        "请先选择文本模型");
    const targets = scheduleTargets(goal, from, to, indexed(text), indexed(cards), meta.locked, meta.candidates);
    requireReady(targets.length && Array.isArray(input.targets) && targets.length === input.targets.length &&
        targets.every((no, index) => no === input.targets?.[index]), "可处理集数已变化，请重新载入确认");
    return {
        id: randomUUID(), projectId: project.id, gate, base: input.base, goal, mode, instruction,
        model: { groupId: model.groupId, scriptId: model.scriptId, model: model.model },
        targets, cursor: 0, skipped: [],
    };
}

export function currentSchedule(project: DramaProjectState, meta: Meta, input: ScheduleInput, clear = false) {
    const plan = meta.schedule;
    requireReady(plan && plan.projectId === project.id && plan.id === input.scheduleId &&
        plan.cursor === input.cursor, "任务进度已变化，请重新载入");
    if (clear) return plan;
    requireReady(plan.gate === writingGate(project) && plan.base === input.base, "正文或创作阶段已变化，请重新安排任务");
    requireReady(plan.cursor < plan.targets.length, "任务已完成");
    requireReady(input.model?.groupId === plan.model.groupId && input.model.model === plan.model.model &&
        input.model.scriptId === plan.model.scriptId, "请切回任务原文本模型");
    return plan;
}
