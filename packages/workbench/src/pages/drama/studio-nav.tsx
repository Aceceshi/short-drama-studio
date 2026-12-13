import { Check } from "lucide-react";
import { GATE_ORDER, isGateCompleted, type DramaProjectState, type GateId } from "./api";

const stages: { name: string; gates: GateId[] }[] = [
    { name: "项目立项", gates: ["G1", "G1A"] },
    { name: "剧情策划", gates: ["G2"] },
    { name: "分集故事卡", gates: ["G3"] },
    { name: "剧本创作", gates: ["G4"] },
    { name: "剧本审稿", gates: ["G5"] },
    { name: "剧本精修", gates: ["G6"] },
    { name: "定稿交付", gates: ["G7"] },
    { name: "分镜制作", gates: ["G7B", "G8"] },
];

export function lastStage(project: DramaProjectState) {
    try {
        const gate = localStorage.getItem("drama:stage:" + project.id) as GateId;
        if (GATE_ORDER.includes(gate) && !["SKIPPED", "LOCKED"].includes(project.gates[gate].status)) return gate;
    } catch { /* 浏览器禁用偏好存储 */ }
    return project.activeGate;
}

export function rememberStage(id: string, gate: GateId) {
    try { localStorage.setItem("drama:stage:" + id, gate); } catch { /* 仍可正常导航 */ }
}

export function StudioNav({ project, selected, visit, disabled }: {
    project: DramaProjectState;
    selected: GateId;
    visit: (gate: GateId) => void;
    disabled: boolean;
}) {
    return <nav aria-label="创作阶段" className="flex shrink-0 overflow-x-auto border-b bg-card text-xs">
        {stages.map(({ name, gates }, index) => {
            const enabled = gates.filter(g => project.gates[g].status !== "SKIPPED");
            const active = gates.includes(selected);
            const remaining = enabled.find(g => !isGateCompleted(project.gates[g]));
            const target = remaining ?? enabled.at(-1) ?? gates[0];
            const rec = project.gates[target];
            const label = !enabled.length ? "已跳过" : !remaining ? "已完成" :
                rec.status === "LOCKED" ? "待开始" : rec.status === "RECYCLE" ? "待返修" :
                rec.status === "ESCALATED" ? "待解冻" : rec.validationPassed === false ? "待复核" :
                rec.executed ? "待确认" : "进行中";
            return <button key={name} disabled={disabled || !enabled.length}
                aria-current={active ? "step" : undefined}
                onClick={() => visit(target)}
                className={"flex min-w-28 flex-1 items-center justify-center gap-2 border-b-2 py-2 text-left hover:bg-accent disabled:opacity-60 " +
                    (active ? "border-primary bg-primary/5 text-primary" : "border-transparent")}>
                <span className={"grid size-6 place-items-center rounded-full " +
                    (active ? "bg-primary text-primary-foreground" : "bg-muted")}>
                    {!remaining && enabled.length ? <Check className="size-4 text-emerald-600" /> : index + 1}
                </span>
                <span><strong className="font-medium">{name}</strong>
                    <span className="block text-[11px] text-muted-foreground">{label}</span></span>
            </button>;
        })}
    </nav>;
}
