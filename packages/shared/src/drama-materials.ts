export const kinds = ["人物", "场景", "道具", "声音", "认知", "伏笔"] as const;

export interface Material {
    id: string;
    kind: typeof kinds[number];
    from: number;
    name: string;
    aliases: string;
    detail: string;
    time: string;
    holder: string;
    mediaId: string;
    track: "" | "S" | "J";
    file: string;
    clueId: string;
}

export interface Clue {
    id: string;
    from: number;
    due: number;
    recovered: number;
}

export interface MaterialBook {
    digest: string;
    rows: Material[];
    clues: Clue[];
}

export interface MaterialImpact {
    fingerprint: string;
    until?: number;
    episodes: number[];
    shots: string[];
}

/** Reveal order follows episode numbers, even for scenes set in the past. */
export function materialsAt(rows: Material[], no: number) {
    const active = new Map<string, Material>();
    for (const row of rows) {
        if (row.from <= no && (active.get(row.id)?.from ?? 0) <= row.from) active.set(row.id, row);
    }
    return [...active.values()];
}

export function materialNames(row: Material) {
    return [row.name, ...row.aliases.split(/[、,，;；/]/).map(s => s.trim()).filter(Boolean)];
}

export function clueState(clue: Clue, no: number) {
    if (clue.recovered && clue.recovered <= no) return "已回收";
    if (!clue.due) return "待核对期限";
    if (no > clue.due) return "已逾期";
    return no === clue.due ? "本集到期" : "未到期";
}
