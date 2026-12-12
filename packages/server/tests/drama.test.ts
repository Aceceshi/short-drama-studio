import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { applyGateTransition, DramaGateError } from "../src/drama/gates.js";
import { DramaWorkspaceStore } from "../src/drama/workspace.js";
import { runDramaValidation, writingBatchSize, writingEpisodes } from "../src/drama/validator.js";
import { CANON_FILE, checkCanonContinuity, syncNames } from "../src/drama/canon.js";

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
        assert.equal(project.activeGate, "G7B");
        assert.equal(project.gates.G7B.status, "IN_PROGRESS");
        assert.throws(() => applyGateTransition(project, "G8", { action: "start" }), { code: "PREDECESSOR_LOCKED" });
        assert.throws(() => applyGateTransition(project, "G7B", { action: "go" }), { code: "GATE_REQUIREMENTS_UNMET" });
        project.gates.G7B.executed = true;
        project = applyGateTransition(project, "G7B", { action: "go" });
        assert.equal(project.activeGate, "G7B");
        assert.equal(project.gates.G8.status, "LOCKED");
        project = applyGateTransition(project, "G8", { action: "start", note: "人工启动 D3" });
        assert.equal(project.d3Enabled, true);
        assert.equal(project.upstreamReadOnly, true);
        await store.saveProject(project);

        // Writing upstream 04 file must be rejected with 403 UPSTREAM_READ_ONLY
        await assert.rejects(
            () => store.writeProjectFile(project.id, "04-剧本正文/剧本正文.md", "illegal edit"),
            (err: unknown) => err instanceof DramaGateError && err.code === "UPSTREAM_READ_ONLY" && err.status === 403,
        );

        // Writing D3 08 file must succeed
        const saved = await store.writeProjectFile(project.id, "08-AI制作衔接/notes.md", "# D3 Notes\n");
        assert.equal(saved.path, "08-AI制作衔接/notes.md");

        // Real Python validator invocation (check_g4_v22.py)
        const val = await runDramaValidation(store.getProjectDir(project.id), {
            kind: "g4",
            targetPath: "04-剧本正文/剧本正文.md",
            tier: "1min",
        });
        assert.equal(val.command, "python check_g4_v22.py");
        assert.ok(typeof val.exitCode === "number");
        assert.ok(val.report !== null);
    } finally {
        await rm(tmpRoot, { recursive: true, force: true });
    }
});

test("Stage 2 writing: batch sizing, ordered episode parsing, legacy fallback and cross-batch validation", async () => {
    assert.deepEqual(
        [3, 4, 5, 6, 7, 8, 9, 10].map((n) => writingBatchSize(n)),
        [3, 4, 5, 3, 4, 5, 5, 5],
    );

    const ordered = "# 第 1 集\n内容A\n# 第 2 集\n内容B\n# 第 3 集\n内容C\n";
    assert.equal(writingEpisodes(ordered).length, 3);
    assert.equal(writingEpisodes("# 第 4 集\n内容\n# 第 5 集\n内容\n# 第 6 集\n内容\n", 4).length, 3);
    // Out-of-order or duplicate episode headings throw EPISODE_ORDER (422)
    assert.throws(
        () => writingEpisodes("# 第 1 集\nA\n# 第 3 集\nC\n"),
        (err: unknown) => err instanceof DramaGateError && err.code === "EPISODE_ORDER" && err.status === 422,
    );
    assert.throws(
        () => writingEpisodes("# 第 1 集\nA\n# 第 1 集\nB\n"),
        (err: unknown) => err instanceof DramaGateError && err.code === "EPISODE_ORDER" && err.status === 422,
    );

    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "drama-s2-writing-"));
    try {
        const store = new DramaWorkspaceStore(tmpRoot);
        const project = await store.createProject({
            name: "分批校验测试剧",
            sourceMode: "original",
            tier: "1min",
            genre: "悬疑",
            logline: "六集跨批校验。",
        });
        const projectDir = store.getProjectDir(project.id);

        // Remove new story-card file and place legacy file to verify fallback episode count check
        await rm(path.join(projectDir, "03-故事卡/分集故事卡.md"));
        await writeFile(
            path.join(projectDir, "03-故事卡/第01-10集故事卡.md"),
            Array.from({ length: 7 }, (_, i) => `# 第 ${i + 1} 集\n卡点\n`).join("\n"),
            "utf8",
        );

        const sixEpisodes = Array.from({ length: 6 }, (_, i) =>
            `# 第 ${i + 1} 集\n${i + 1}-1 日 内 客厅\n人物：林晚、沈砚\n△林晚推门。\n林晚：开始。\n`,
        ).join("\n");
        await store.writeProjectFile(project.id, "04-剧本正文/剧本正文.md", sixEpisodes);

        const val = await runDramaValidation(projectDir, {
            kind: "g4",
            targetPath: "04-剧本正文/剧本正文.md",
            tier: "1min",
        });
        assert.equal(val.passed, false);
        const report = val.report as { batches?: unknown[]; blocks?: Array<{ rule?: string }> };
        assert.equal(report.batches?.length, 2);
        assert.ok(report.blocks?.some((item) => item.rule === "EPISODE_COUNT"));
    } finally {
        await rm(tmpRoot, { recursive: true, force: true });
    }
});

test("Stage 2 gates: recycle ticket lifecycle, cross-stage escalation and unfreeze target", async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "drama-s2-gates-"));
    try {
        const store = new DramaWorkspaceStore(tmpRoot);
        let project = await store.createProject({
            name: "门禁工单测试剧",
            sourceMode: "original",
            tier: "1min",
            genre: "都市",
            logline: "测试返工工单闭环。",
        });

        // Locked gate with unmet predecessor is rejected by PREDECESSOR_LOCKED
        assert.throws(
            () => applyGateTransition(project, "G2", { action: "recycle", targetGate: "G2", note: "非法" }),
            (err: unknown) => err instanceof DramaGateError && err.code === "PREDECESSOR_LOCKED",
        );

        // Advance G1..G4 to GO so G5 is IN_PROGRESS
        for (const gate of ["G1", "G2", "G3", "G4"] as const) {
            project.gates[gate].executed = true;
            if (gate === "G4") project.gates[gate].validationPassed = true;
            project = applyGateTransition(project, gate, { action: "go" });
        }
        assert.equal(project.activeGate, "G5");

        // Approved gate cannot be restarted directly via start
        assert.throws(
            () => applyGateTransition(project, "G4", { action: "start" }),
            (err: unknown) => err instanceof DramaGateError && err.code === "GATE_ALREADY_PASSED",
        );

        // Recycle without reason must be rejected
        assert.throws(
            () => applyGateTransition(project, "G5", { action: "recycle", targetGate: "G4", note: "   " }),
            (err: unknown) => err instanceof DramaGateError && err.code === "RECYCLE_REASON_REQUIRED",
        );

        // Cross-stage recycle G5 -> G4 opens ticket and clears G4/G5 credit
        project = applyGateTransition(project, "G5", { action: "recycle", targetGate: "G4", note: "第1次跨阶段退回" });
        assert.equal(project.activeGate, "G4");
        assert.equal(project.gates.G4.status, "RECYCLE");
        assert.equal(project.gates.G4.executed, false);
        assert.equal(project.gates.G4.validationPassed, undefined);
        assert.equal(project.gates.G5.status, "LOCKED");
        assert.equal(project.recycleTickets[0]?.status, "OPEN");
        assert.equal(project.recycleTickets[0]?.revalidatedAt, undefined);

        // Re-pass G4 and G5 -> ticket becomes REVALIDATED
        project.gates.G4.executed = true;
        project.gates.G4.validationPassed = true;
        project = applyGateTransition(project, "G4", { action: "go" });
        project.gates.G5.executed = true;
        project = applyGateTransition(project, "G5", { action: "go" });
        assert.equal(project.recycleTickets[0]?.status, "REVALIDATED");
        assert.ok(project.recycleTickets[0]?.revalidatedAt);

        // Trigger escalation on G5 -> G4 (2 more recycles reach recycleCount 3)
        project = applyGateTransition(project, "G5", { action: "recycle", targetGate: "G4", note: "第2次退回" });
        project.gates.G4.executed = true;
        project.gates.G4.validationPassed = true;
        project = applyGateTransition(project, "G4", { action: "go" });
        project = applyGateTransition(project, "G5", { action: "recycle", targetGate: "G4", note: "第3次退回触发冻结" });
        assert.equal(project.gates.G5.status, "ESCALATED");

        // Unfreeze requires both approver and note, and resumes at ticket.targetGate (G4)
        assert.throws(
            () => applyGateTransition(project, "G5", { action: "unfreeze", approver: "制片人", note: "" }),
            (err: unknown) => err instanceof DramaGateError && err.code === "APPROVAL_REQUIRED",
        );
        project = applyGateTransition(project, "G5", { action: "unfreeze", approver: "总制片", note: "人工核准返修" });
        assert.equal(project.activeGate, "G4");
        assert.equal(project.gates.G4.status, "IN_PROGRESS");
        assert.equal(project.recycleTickets[0]?.approval?.approver, "总制片");
        assert.equal(project.recycleTickets[0]?.status, "OPEN");
    } finally {
        await rm(tmpRoot, { recursive: true, force: true });
    }
});

test("Stage 2 canon: versioning, snapshot, edit guard, name sync and ledger continuity", async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "drama-s2-canon-"));
    try {
        const store = new DramaWorkspaceStore(tmpRoot);
        let project = await store.createProject({
            name: "正典治理测试剧",
            sourceMode: "novel",
            tier: "1min",
            genre: "古装",
            logline: "测试正典版本与伏笔台账。",
        });
        const projectDir = store.getProjectDir(project.id);
        const initial = (await store.readProjectFile(project.id, CANON_FILE)).content;
        assert.equal(project.canonVersion, "v1.0");

        // Saving unchanged prose does not bump version or write snapshot
        await store.writeProjectFile(project.id, CANON_FILE, initial);
        project = await store.getProject(project.id);
        assert.equal(project.canonVersion, "v1.0");

        // Valid G1A name sync preserves unrelated prose and bumps minor version
        const withNote = `${initial}\n## 手动备注\n\n保留这段人工设定。\n`;
        const synced = syncNames(
            withNote,
            "| 原著姓名 | 禁用旧称谓 | 剧本新名 | 角色定位 |\n| --- | --- | --- | --- |\n| 萧炎 | 炎儿 | 沈砚 | 男主 |",
        );
        assert.ok(synced.includes("保留这段人工设定。"));
        await store.writeProjectFile(project.id, CANON_FILE, synced, "G1A");
        project = await store.getProject(project.id);
        assert.equal(project.canonVersion, "v1.1");
        const snapshots = await readdir(path.join(projectDir, ".canon"));
        assert.equal(snapshots.length, 1);

        // Conflicting names are rejected
        assert.throws(
            () => syncNames(
                initial,
                "| 原著姓名 | 禁用旧称谓 | 剧本新名 | 角色定位 |\n| --- | --- | --- | --- |\n| 萧炎 | 沈砚 | 沈砚 | 男主 |",
            ),
            (err: unknown) => err instanceof DramaGateError && err.code === "CONFLICTING_NAMES",
        );

        // Once G4 passes, editing Canon outside G6/G4 review is blocked
        project.gates.G4.status = "GO";
        project.activeGate = "G5";
        project.gates.G5.status = "IN_PROGRESS";
        await store.saveProject(project);
        await assert.rejects(
            () => store.writeProjectFile(project.id, CANON_FILE, `${synced}\n新增一行\n`),
            (err: unknown) => err instanceof DramaGateError && err.code === "CANON_REVIEW_REQUIRED" && err.status === 409,
        );

        // Ledger continuity checks: deadline inclusive, partial disclosure, recovery, abandonment, overdue
        const baseValidation = {
            id: "val-test",
            kind: "g4" as const,
            targetPath: "04-剧本正文/剧本正文.md",
            command: "python check_g4_v22.py",
            exitCode: 0,
            passed: true,
            ranAt: new Date().toISOString(),
            report: { verdict: "PASS", blocks: [{ rule: "PY-EXISTING", detail: "keep" }] },
            stdout: "",
            stderr: "",
        };
        const canonWithLedger = `${initial.trimEnd()}
| F01 | 1-1 | 玉佩秘密 | 2-3 | 3 | | | 部分揭示 | B1 |
| F02 | 1-2 | 密信 | 2-3 | 3 | | 3-1 | 已回收 | B1 |
| F03 | 1-2 | 暗桩 | 2-3 | 3 | | 5-1 | 已回收 | B1 |
| F04 | 1-2 | 废线 | 2-3 | 3 | 无 | 无 | 已废弃 | B1 |
| F05 | 1-1 | 逾期线索 | 1-2 | 2 | | | 窗口内/临近到期 | B1 |
`;
        const script3 = "# 第 1 集\nA\n# 第 2 集\nB\n# 第 3 集\nC\n";
        const checked = checkCanonContinuity(canonWithLedger, script3, baseValidation);
        assert.equal(checked.passed, false);
        const blocks = (checked.report as { blocks: Array<{ rule: string; target?: string }> }).blocks;
        // Preserves existing Python diagnostic
        assert.ok(blocks.some((item) => item.rule === "PY-EXISTING"));
        // F01 (deadline 3 inclusive, partial disclosure) and F02 (recovered at 3-1 <= 3) pass
        assert.equal(blocks.some((item) => item.target === "F01"), false);
        assert.equal(blocks.some((item) => item.target === "F02"), false);
        // F03 (recovered at 5-1 > 3), F04 (unsupported abandonment), F05 (overdue at ep 3 > due 2) block
        assert.ok(blocks.some((item) => item.target === "F03"));
        assert.ok(blocks.some((item) => item.target === "F04"));
        assert.ok(blocks.some((item) => item.target === "F05"));
    } finally {
        await rm(tmpRoot, { recursive: true, force: true });
    }
});

test("Stage 3 D3: separate S and J tracks, media version upgrades, and spend guard", async () => {
    const { default: express } = await import("express");
    const { writeFile, mkdir } = await import("node:fs/promises");
    const { mountDrama } = await import("../src/drama/routes.js");
    const { runGateStep } = await import("../src/drama/runner.js");
    const { PLACEHOLDER_PNG } = await import("../src/drama/placeholder.js");

    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "drama-stage3-test-"));
    const app = express();
    app.use(express.json({ limit: "20mb" }));
    mountDrama(app, { workspaceRoot: tmpRoot });
    const server = await new Promise<import("node:http").Server>((resolve) => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        const store = new DramaWorkspaceStore(tmpRoot);
        let project = await store.createProject({
            name: "双轨媒体测试剧",
            sourceMode: "original",
            tier: "1min",
            genre: "都市悬疑",
            logline: "测试 S/J 双轨分离与真实媒体版本追踪。",
        });
        await store.writeProjectFile(project.id, "04-剧本正文/剧本正文.md", "# 第 1 集\n主角在雨夜发现关键证据。\n# 第 2 集\n主角与证人见面。\n");

        const legacy = async () => {
            const copy = structuredClone(project);
            Reflect.deleteProperty(copy.gates, "G7B");
            await store.saveProject(copy);
            return store.getProject(project.id);
        };
        assert.equal((await legacy()).gates.G7B.status, "LOCKED");
        for (const gate of ["G1", "G2", "G3", "G4", "G5", "G6", "G7"] as const) {
            project.gates[gate].status = "GO";
            project.gates[gate].executed = true;
        }
        project.activeGate = "G7";
        project = await legacy();
        assert.equal(project.activeGate, "G7B");
        assert.equal(project.gates.G7B.status, "IN_PROGRESS");
        const model = { groupId: "offline", model: "offline", scriptId: "offline" };
        await assert.rejects(runGateStep(store, undefined, project.id, "G7B", { model }, async () => "缺少分镜"),
            { code: "INVALID_STORYBOARD" });
        const initial = project;
        for (const shotDuration of [30, 15] as const) {
            project = structuredClone(initial);
            project.d3ShotDuration = 30;
            await store.saveProject(project);
            const perEpisode = 60 / shotDuration;
            const count = 2 * perEpisode;
            const markers = Array.from({ length: count }, (_, i) => `画面编号${i + 1}`);
            const board = await runGateStep(store, undefined, project.id, "G7B", { model, shotDuration },
                async prompt => {
                    const offset = prompt.includes("第 2 集") ? perEpisode : 0;
                    return markers.slice(offset, offset + perEpisode).map((marker, i) => `## 分镜 ${i + 1}\n${marker}`).join("\n");
                });
            assert.equal(board.project.d3ShotDuration, shotDuration);
            const table = await store.readProjectFile(project.id, "08-AI制作衔接/文字分镜表.md");
            assert.equal(table.content.split(`· ${shotDuration}秒）`).length - 1, count);
            project = applyGateTransition(board.project, "G7B", { action: "go" });
            project = applyGateTransition(project, "G8", { action: "start" });
            const restored = await legacy();
            assert.equal(restored.gates.G7B.status, "GO");
            assert.equal(restored.activeGate, "G8");
            await assert.rejects(runGateStep(store, undefined, project.id, "G8"), { code: "MODEL_REQUIRED" });
            await assert.rejects(runGateStep(store, undefined, project.id, "G8", { model }), { code: "D3_SPEND_LOCKED" });
            project.d3SpendAuthorized = true;
            await store.saveProject(project);
            await store.writeProjectFile(project.id, board.outputFile, table.content.replace("## 分镜 2", "## 分镜 1"));
            await assert.rejects(runGateStep(store, undefined, project.id, "G8", { model }), { code: "INVALID_STORYBOARD" });
            await store.writeProjectFile(project.id, board.outputFile, table.content);
            for (const track of ["S", "J"] as const) {
                let calls = 0;
                const result = await runGateStep(store, undefined, project.id, "G8", { track, model }, async prompt => {
                    const marker = markers[calls++];
                    assert.ok(prompt.includes(marker));
                    return JSON.stringify({ visualStyle: marker, shots: Array(5).fill("主角在雨夜发现关键证据，镜头推进。") });
                });
                assert.equal(calls, count);
                assert.equal(result.validation?.passed, true, JSON.stringify(result.validation));
                assert.match(result.summary, /共 120 秒/);
                const root = path.posix.dirname(path.posix.dirname(result.outputFile));
                assert.ok(root.startsWith(`08-AI制作衔接/轨道${track}-`));
                for (const [i, marker] of markers.entries()) {
                    const file = `${root}/镜头${i + 1}-${shotDuration}秒/视频生成提示词.md`;
                    const { content } = await store.readProjectFile(project.id, file);
                    assert.ok(content.includes(marker));
                    if (i === 0 && shotDuration === 30) {
                        const broken = content.replace("0.0–6.0秒", "0.0–5.0秒").replace("6.0–12.0秒", "5.0–12.0秒");
                        await store.writeProjectFile(project.id, file, broken);
                        const check = await runDramaValidation(store.getProjectDir(project.id), { kind: "d3", track, targetPath: root });
                        assert.equal(check.passed, false);
                        assert.match(check.stdout, /D3-BLK-SLOTS/);
                        await store.writeProjectFile(project.id, file, content);
                    }
                    const step = shotDuration / 5;
                    for (let n = 0; n < 5; n++) assert.ok(content.includes(`${n * step}.0–${(n + 1) * step}.0秒`));
                }
            }
            const bgm = await store.readProjectFile(project.id, "08-AI制作衔接/轨道S-Seedance/BGM_Cue_Sheet.md");
            assert.ok(bgm.content.includes(`镜头${count}-${shotDuration}秒`));
            if (shotDuration === 30) {
                await rm(path.join(store.getProjectDir(project.id), "08-AI制作衔接"), { recursive: true });
            }
        }

        // Register placeholder asset, then upgrade to real V02 media; reject placeholder upgrade
        const projectDir = store.getProjectDir(project.id);
        const mediaDir = path.join(projectDir, "08-AI制作衔接/媒体资产");
        await mkdir(mediaDir, { recursive: true });
        await writeFile(path.join(mediaDir, "主角_V01.png"), PLACEHOLDER_PNG);
        await writeFile(path.join(mediaDir, "主角_V02.png"), Buffer.from("REAL-MEDIA-V02-BYTES"));
        await writeFile(path.join(mediaDir, "主角_fake.png"), PLACEHOLDER_PNG);

        const encId = encodeURIComponent(project.id);
        const regRes = await fetch(`${baseUrl}/api/drama/projects/${encId}/d3/media`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                name: "主角定妆照",
                kind: "image",
                track: "S",
                filePath: "08-AI制作衔接/媒体资产/主角_V01.png",
            }),
        });
        assert.equal(regRes.status, 201);
        const regJson = (await regRes.json()) as { asset: { id: string; currentVersion: string; isPlaceholder: boolean } };
        assert.equal(regJson.asset.currentVersion, "V01");
        assert.equal(regJson.asset.isPlaceholder, true);

        // Placeholder cannot be used as upgrade target
        const badUpgrade = await fetch(`${baseUrl}/api/drama/projects/${encId}/d3/media/${regJson.asset.id}/upgrade`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ filePath: "08-AI制作衔接/媒体资产/主角_fake.png" }),
        });
        assert.equal(badUpgrade.status, 400);

        // Valid upgrade to V02 preserves V01 in versions history and marks isPlaceholder=false
        const okUpgrade = await fetch(`${baseUrl}/api/drama/projects/${encId}/d3/media/${regJson.asset.id}/upgrade`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ filePath: "08-AI制作衔接/媒体资产/主角_V02.png", note: "实拍出图" }),
        });
        assert.equal(okUpgrade.status, 200);
        const okJson = (await okUpgrade.json()) as { asset: { currentVersion: string; isPlaceholder: boolean; versions: unknown[] } };
        assert.equal(okJson.asset.currentVersion, "V02");
        assert.equal(okJson.asset.isPlaceholder, false);
        assert.equal(okJson.asset.versions.length, 2);
    } finally {
        server.close();
        await rm(tmpRoot, { recursive: true, force: true });
    }
});
