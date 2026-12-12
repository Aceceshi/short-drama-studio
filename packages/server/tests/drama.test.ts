import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { applyGateTransition, DramaGateError } from "../src/drama/gates.js";
import { DramaWorkspaceStore } from "../src/drama/workspace.js";
import { runDramaValidation } from "../src/drama/validator.js";

test("drama gates enforce predecessor lock, recycle freeze, and D3 upstream read-only lock", async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "drama-m1-test-"));
    try {
        const store = new DramaWorkspaceStore(tmpRoot);
        let project = await store.createProject({
            name: "测试逆袭短剧",
            sourceMode: "original",
            tier: "1min",
            genre: "都市逆袭",
            logline: "退婚当天亮出百亿身份。",
        });

        assert.equal(project.gates.G1.status, "IN_PROGRESS");
        assert.equal(project.gates.G1A.status, "SKIPPED");
        assert.equal(project.gates.G2.status, "LOCKED");

        // Predecessor lock: cannot jump to G2 before G1 Go
        assert.throws(
            () => applyGateTransition(project, "G2", { action: "go" }),
            (err: unknown) => err instanceof DramaGateError && err.code === "PREDECESSOR_LOCKED",
        );

        // Exit requirement lock: cannot pass G1 before G1 step is executed
        assert.throws(
            () => applyGateTransition(project, "G1", { action: "go" }),
            (err: unknown) => err instanceof DramaGateError && err.code === "GATE_REQUIREMENTS_UNMET",
        );

        // Mark G1 executed and pass G1 -> G2 automatically becomes IN_PROGRESS (skipping G1A for original)
        project.gates.G1.executed = true;
        project = applyGateTransition(project, "G1", { action: "go", note: "立项通过" });
        assert.equal(project.gates.G1.status, "GO");
        assert.equal(project.gates.G2.status, "IN_PROGRESS");

        // Trigger 3 recycles on G2 -> automatic ESCALATED freeze
        project = applyGateTransition(project, "G2", { action: "recycle", targetGate: "G2", note: "第1次返工" });
        project = applyGateTransition(project, "G2", { action: "recycle", targetGate: "G2", note: "第2次返工" });
        project = applyGateTransition(project, "G2", { action: "recycle", targetGate: "G2", note: "第3次返工" });
        assert.equal(project.gates.G2.status, "ESCALATED");

        // Frozen project blocks normal transitions until human unfreeze
        assert.throws(
            () => applyGateTransition(project, "G2", { action: "go" }),
            (err: unknown) => err instanceof DramaGateError && err.code === "PROJECT_ESCALATED",
        );

        project = applyGateTransition(project, "G2", {
            action: "unfreeze",
            approver: "制片人",
            note: "已重写大纲，同意解冻",
        });
        assert.equal(project.gates.G2.status, "IN_PROGRESS");

        // Advance G2..G7 to GO (verifying G4 requires validationPassed=true), then start G8 -> upstream 01-07 becomes read-only
        for (const gate of ["G2", "G3", "G4", "G5", "G6", "G7"] as const) {
            project.gates[gate].executed = true;
            if (gate === "G4") {
                assert.throws(
                    () => applyGateTransition(project, gate, { action: "go" }),
                    (err: unknown) => err instanceof DramaGateError && err.code === "GATE_REQUIREMENTS_UNMET",
                );
            }
            if (gate === "G4" || gate === "G6" || gate === "G7") {
                project.gates[gate].validationPassed = true;
            }
            project = applyGateTransition(project, gate, { action: "go" });
        }
        assert.equal(project.gates.G8.status, "LOCKED");
        project = applyGateTransition(project, "G8", { action: "start", note: "人工启动 D3" });
        assert.equal(project.d3Enabled, true);
        assert.equal(project.upstreamReadOnly, true);
        await store.saveProject(project);

        // Writing upstream 04 file must be rejected with 403 UPSTREAM_READ_ONLY
        await assert.rejects(
            () => store.writeProjectFile(project.id, "04-剧本正文/第001-003集.md", "illegal edit"),
            (err: unknown) => err instanceof DramaGateError && err.code === "UPSTREAM_READ_ONLY" && err.status === 403,
        );

        // Writing D3 08 file must succeed
        const saved = await store.writeProjectFile(project.id, "08-AI制作衔接/notes.md", "# D3 Notes\n");
        assert.equal(saved.path, "08-AI制作衔接/notes.md");

        // Real Python validator invocation (check_g4_v22.py)
        const val = await runDramaValidation(store.getProjectDir(project.id), {
            kind: "g4",
            targetPath: "04-剧本正文/第001-003集.md",
            tier: "1min",
        });
        assert.equal(val.command, "python check_g4_v22.py");
        assert.ok(typeof val.exitCode === "number");
        assert.ok(val.report !== null);
    } finally {
        await rm(tmpRoot, { recursive: true, force: true });
    }
});
