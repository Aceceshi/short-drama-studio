import { create } from "zustand";
import { nanoid } from "nanoid";
import { storage } from "@workbench/services/storage/runtime";
import type { AgentSkill, ParsedSkillPackage } from "@workbench/lib/agent/skill-parser";

export type SkillImportSummary = {
    added: AgentSkill[];
    updated: AgentSkill[];
    skippedFiles: number;
};

type AgentSkillStore = {
    skills: AgentSkill[];
    ready: boolean;
    loading: boolean;
    storageError: boolean;
    selectedSkillIds: Record<string, string[]>;
    load: () => Promise<void>;
    importPackages: (packages: ParsedSkillPackage[], skippedFiles?: number) => Promise<SkillImportSummary>;
    setSkillEnabled: (id: string, enabled: boolean) => Promise<void>;
    deleteSkill: (id: string) => Promise<void>;
    selectSkillForChat: (projectId: string, skillId: string) => void;
    unselectSkillForChat: (projectId: string, skillId: string) => void;
    toggleSkillForChat: (projectId: string, skillId: string) => void;
    clearSelectedSkills: (projectId: string) => void;
};

let loadPromise: Promise<void> | null = null;
let subscribed = false;

function sortSkills(list: AgentSkill[]): AgentSkill[] {
    return [...list].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

function pruneSelection(selectedSkillIds: Record<string, string[]>, skills: AgentSkill[]): Record<string, string[]> {
    const valid = new Set(skills.map((skill) => skill.id));
    const next: Record<string, string[]> = {};
    for (const [projectId, ids] of Object.entries(selectedSkillIds)) {
        const filtered = ids.filter((id) => valid.has(id));
        if (filtered.length) next[projectId] = filtered;
    }
    return next;
}

async function readAllSkillsFromStorage(): Promise<AgentSkill[]> {
    if (!storage?.skills) return [];
    const items: AgentSkill[] = [];
    await storage.skills.iterate<AgentSkill, void>((value) => {
        if (value && typeof value.id === "string" && typeof value.name === "string" && Array.isArray(value.files)) {
            items.push(value);
        }
    });
    return sortSkills(items);
}

export const useAgentSkillStore = create<AgentSkillStore>()((set, get) => ({
    skills: [],
    ready: false,
    loading: false,
    storageError: false,
    selectedSkillIds: {},

    async load() {
        if (loadPromise) return loadPromise;
        set({ loading: true });
        loadPromise = (async () => {
            try {
                const skills = await readAllSkillsFromStorage();
                set((state) => ({
                    skills,
                    ready: true,
                    loading: false,
                    storageError: false,
                    selectedSkillIds: pruneSelection(state.selectedSkillIds, skills),
                }));
                if (!subscribed && storage?.skills?.subscribe) {
                    subscribed = true;
                    storage.skills.subscribe(() => {
                        void readAllSkillsFromStorage()
                            .then((latest) => set((state) => ({
                                skills: latest,
                                storageError: false,
                                selectedSkillIds: pruneSelection(state.selectedSkillIds, latest),
                            })))
                            .catch((error) => {
                                console.error("[agent-skills] sync reload failed", error);
                            });
                    });
                }
            } catch (error) {
                console.error("[agent-skills] failed to load skills", error);
                loadPromise = null;
                set({ ready: true, loading: false, storageError: true });
            }
        })();
        return loadPromise;
    },

    async importPackages(packages, skippedFiles = 0) {
        if (!get().ready) await get().load();
        const current = get().skills;
        const bySlug = new Map(current.map((skill) => [skill.slug, skill]));
        const nextMap = new Map(current.map((skill) => [skill.id, skill]));
        const added: AgentSkill[] = [];
        const updated: AgentSkill[] = [];
        const now = new Date().toISOString();

        for (const pkg of packages) {
            const existing = bySlug.get(pkg.slug);
            const record: AgentSkill = existing
                ? {
                    ...pkg,
                    id: existing.id,
                    enabled: existing.enabled,
                    createdAt: existing.createdAt,
                    updatedAt: now,
                }
                : {
                    ...pkg,
                    id: nanoid(),
                    enabled: false,
                    createdAt: now,
                    updatedAt: now,
                };
            await storage.skills.setItem(record.id, record);
            nextMap.set(record.id, record);
            bySlug.set(record.slug, record);
            if (existing) updated.push(record);
            else added.push(record);
        }

        const nextSkills = sortSkills([...nextMap.values()]);
        set((state) => ({
            skills: nextSkills,
            storageError: false,
            selectedSkillIds: pruneSelection(state.selectedSkillIds, nextSkills),
        }));
        return { added, updated, skippedFiles };
    },

    async setSkillEnabled(id, enabled) {
        const target = get().skills.find((skill) => skill.id === id);
        if (!target || target.enabled === enabled) return;
        const updated: AgentSkill = { ...target, enabled, updatedAt: new Date().toISOString() };
        await storage.skills.setItem(id, updated);
        set((state) => {
            const nextSelected: Record<string, string[]> = {};
            if (!enabled) {
                for (const [projectId, ids] of Object.entries(state.selectedSkillIds)) {
                    const filtered = ids.filter((selectedId) => selectedId !== id);
                    if (filtered.length) nextSelected[projectId] = filtered;
                }
            }
            return {
                skills: sortSkills(state.skills.map((skill) => (skill.id === id ? updated : skill))),
                storageError: false,
                selectedSkillIds: enabled ? state.selectedSkillIds : nextSelected,
            };
        });
    },

    async deleteSkill(id) {
        await storage.skills.removeItem(id);
        set((state) => {
            const skills = state.skills.filter((skill) => skill.id !== id);
            return {
                skills,
                storageError: false,
                selectedSkillIds: pruneSelection(state.selectedSkillIds, skills),
            };
        });
    },

    selectSkillForChat(projectId, skillId) {
        set((state) => {
            const existing = state.selectedSkillIds[projectId] ?? [];
            if (existing.includes(skillId)) return state;
            return {
                selectedSkillIds: {
                    ...state.selectedSkillIds,
                    [projectId]: [...existing, skillId],
                },
            };
        });
    },

    unselectSkillForChat(projectId, skillId) {
        set((state) => {
            const existing = state.selectedSkillIds[projectId] ?? [];
            if (!existing.includes(skillId)) return state;
            const filtered = existing.filter((id) => id !== skillId);
            const next = { ...state.selectedSkillIds };
            if (filtered.length) next[projectId] = filtered;
            else delete next[projectId];
            return { selectedSkillIds: next };
        });
    },

    toggleSkillForChat(projectId, skillId) {
        const existing = get().selectedSkillIds[projectId] ?? [];
        if (existing.includes(skillId)) get().unselectSkillForChat(projectId, skillId);
        else get().selectSkillForChat(projectId, skillId);
    },

    clearSelectedSkills(projectId) {
        set((state) => {
            if (!state.selectedSkillIds[projectId]?.length) return state;
            const next = { ...state.selectedSkillIds };
            delete next[projectId];
            return { selectedSkillIds: next };
        });
    },
}));

export function ensureAgentSkillsLoaded(): Promise<void> {
    const state = useAgentSkillStore.getState();
    return state.ready && !state.storageError ? Promise.resolve() : state.load();
}
