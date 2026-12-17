import type { GateReview, Issue } from "@infinite-canvas/shared/drama-script";
import type { Audit } from "./use-rewrites";
import type { Report } from "./script-report";

export type Finding = Omit<Issue, "code"> & {
    code: string;
    source?: "AI" | "G4";
    column?: number;
    scope?: string;
    batch?: [number, number];
};

export function wholeEpisode(i: Finding) {
    return !i.line || (!i.source && (["words", "os", "punch", "bracket", "colloquial", "action", "switch"].includes(i.code)
        || i.line === 1));
}

export function scopeLabel(i: Finding) {
    if (i.scope) return i.scope;
    if (wholeEpisode(i)) return "整集";
    return (i.scene ? i.scene + "场 " : "") + "L" + i.line;
}

/** Preserve episode-relative offsets in textarea coordinates. Never guess between identical quotes. */
export function reviewFindings(
    report: Report,
    audits: Record<number, { items: Audit[]; base: string }>,
    gate: GateReview | undefined,
    base: string,
): Finding[] {
    const bodies = new Map(report.map(ep => [ep.no, ep.body.replace(/\r\n/g, "\n")]));
    const findings = new Map<string, Finding>();
    function add(item: Omit<Finding, "id" | "scene" | "automatic" | "resolved" | "ignored">) {
        const id = JSON.stringify(item);
        findings.set(id, { ...item, id, scene: 0, automatic: !!item.no, resolved: false, ignored: false });
    }
    for (const [no, body] of bodies) {
        const audit = audits[no];
        if (!base || audit?.base !== base) continue;
        for (const item of audit.items) {
            const excerpt = item.quote.replace(/\r\n/g, "\n");
            const pos = body.indexOf(excerpt);
            if (pos < 0) continue;
            const unique = pos === body.lastIndexOf(excerpt);
            const prefix = body.slice(0, pos);
            add({ source: "AI", no, code: "audit", level: "WARNING", excerpt,
                line: unique ? prefix.split("\n").length : 0, column: pos - prefix.lastIndexOf("\n") - 1,
                scope: unique ? undefined : "整集 · 多处同文", reason: item.reason, advice: item.advice });
        }
    }
    if (base && gate?.base === base) {
        for (const { no, line, level, rule, detail, batch } of gate.findings) {
            const excerpt = bodies.get(no)?.split("\n")[line - 1] ?? "";
            add({ source: "G4", no, batch, code: rule, level, excerpt, line: excerpt ? line : 0,
                scope: batch ? "第 " + batch.join("–") + " 集" : !no ? "全剧" : !excerpt ? "整集" : undefined,
                reason: rule + " · " + detail, advice: "" });
        }
    }
    return [...findings.values()];
}
