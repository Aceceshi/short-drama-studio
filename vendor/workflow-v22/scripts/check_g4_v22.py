#!/usr/bin/env python3
"""
Gate G4 automated parameter validator for Short Drama Workflow v2.2.
Read-only independent verification tool aligned with:
  08-G4自动校验脚本需求说明.md (BLK-01..BLK-09, WRN-01..WRN-09)
  + 01-上游剧本增补规范v2.2.md (BLK-10: forbidden source old-name leak detection).
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import sys
from typing import Any

HAN_RE = re.compile(r"[\u4e00-\u9fff]")
EP_HEAD_RE = re.compile(r"^#{0,3}\s*第\s*(\d+)\s*集\b")
SCENE_HEAD_RE = re.compile(
    r"^\d+-\d+\s+(?:日|夜|黄昏|清晨|傍晚)\s+(?:内|外|内外)\s+(.+?)\s*$"
)
CHAR_LINE_RE = re.compile(r"^人物[：:]")
SPECIAL_MARK_RE = re.compile(r"^【[^】]+】$")
ACTION_LINE_RE = re.compile(r"^△(.+)$")
DLG_LINE_RE = re.compile(
    r"^([^△\n：:（(]+?)(os|vo|OS|VO)?(?:[（(][^）)]+[）)])?[：:](.*)$"
)
SEC_MARK_RE = re.compile(r"(?:\d+\s*[秒sS]|\b\d{1,2}:\d{2}\b)")
PLACEHOLDER_RE = re.compile(r"(?:TODO|TBD|待补|待填|占位符)")


def count_han(text: str) -> int:
    return len(HAN_RE.findall(text))


def load_canon_scenes(canon_path: pathlib.Path | None) -> set[str]:
    if not canon_path or not canon_path.exists():
        return set()
    scenes: set[str] = set()
    for line in canon_path.read_text(encoding="utf-8").splitlines():
        if "|" in line and "场景" in line and "SC" in line:
            parts = [p.strip() for p in line.strip().strip("|").split("|")]
            if len(parts) >= 3 and parts[0] == "场景":
                scenes.add(parts[2])
    return scenes


def load_forbidden_old_names(canon_path: pathlib.Path | None) -> list[str]:
    """Extract forbidden source old names/aliases from Canon rename mapping table (V22-U02)."""
    if not canon_path or not canon_path.exists():
        return []
    forbidden: set[str] = set()
    in_table = False
    old_name_col: int | None = None
    ban_col: int | None = None

    for raw in canon_path.read_text(encoding="utf-8").splitlines():
        s = raw.strip()
        if not s.startswith("|"):
            in_table = False
            old_name_col = None
            ban_col = None
            continue
        cells = [c.strip().strip("`") for c in s.strip("|").split("|")]
        if any("禁用旧称谓" in c for c in cells) or any("原著姓名" in c for c in cells):
            in_table = True
            old_name_col = next((i for i, c in enumerate(cells) if "原著姓名" in c), None)
            ban_col = next((i for i, c in enumerate(cells) if "禁用旧称谓" in c), None)
            continue
        if in_table:
            if all(re.fullmatch(r":?-{2,}:?", c or "---") for c in cells):
                continue
            for col in (old_name_col, ban_col):
                if col is not None and col < len(cells):
                    val = cells[col]
                    if not val or val in ("无", "-", "不适用", "N/A"):
                        continue
                    for tok in re.split(r"[/、,，;；\s]+", val):
                        tok = tok.strip()
                        if len(tok) >= 2:
                            forbidden.add(tok)
    return sorted(forbidden, key=len, reverse=True)


def parse_episodes(script_path: pathlib.Path) -> list[dict[str, Any]]:
    raw_lines = script_path.read_text(encoding="utf-8").splitlines()
    episodes: list[dict[str, Any]] = []
    cur: dict[str, Any] | None = None

    for idx, raw in enumerate(raw_lines, start=1):
        s = raw.strip()
        if s.startswith("## 本批创作记录") or s.startswith("## 本批自检"):
            break
        m_ep = EP_HEAD_RE.match(s)
        if m_ep:
            if cur is not None:
                episodes.append(cur)
            cur = {
                "ep_num": int(m_ep.group(1)),
                "title": s,
                "start_line": idx,
                "lines": [],
            }
            continue
        if cur is not None:
            cur["lines"].append((idx, s))

    if cur is not None:
        episodes.append(cur)
    return episodes


def validate_batch(
    script_path: pathlib.Path,
    duration_tier: str = "1min",
    special_approval: str = "不适用",
    special_config_path: str = "",
    special_config_ver: str = "",
    special_approver: str = "",
    special_date: str = "",
    special_scope: str = "",
    batch_exception: bool = False,
    exception_approver: str = "",
    exception_reason: str = "",
    canon_path: pathlib.Path | None = None,
) -> dict[str, Any]:
    blocks: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    long_dialogues: list[dict[str, Any]] = []

    if duration_tier == "2min":
        missing_fields = []
        if special_approval != "已批准":
            missing_fields.append("special_approval!=已批准")
        if not special_config_path or not pathlib.Path(special_config_path).exists():
            missing_fields.append("special_config_path")
        if not special_config_ver:
            missing_fields.append("special_config_ver")
        if not special_approver or not special_date or not special_scope:
            missing_fields.append("approver/date/scope")
        if missing_fields:
            blocks.append(
                {
                    "rule": "BLK-08",
                    "ep": None,
                    "line": None,
                    "detail": (
                        "2min non-standard tier lacks approved special parameter config: "
                        + ", ".join(missing_fields)
                    ),
                }
            )

    episodes = parse_episodes(script_path)
    ep_count = len(episodes)
    canon_scenes = load_canon_scenes(canon_path)
    forbidden_old_names = load_forbidden_old_names(canon_path)

    if ep_count < 3 or ep_count > 5:
        if not (batch_exception and exception_approver and exception_reason):
            blocks.append(
                {
                    "rule": "BLK-09",
                    "ep": None,
                    "line": None,
                    "detail": (
                        f"Batch has {ep_count} episodes (required 3-5) without valid written "
                        "EXCEPTION approval (approver + reason)."
                    ),
                }
            )

    ep_results: list[dict[str, Any]] = []
    tot_dlg_all = 0
    tot_short_all = 0
    hook_dlg_cnt = 0
    hook_act_cnt = 0
    han_in_target = 0
    scene_in_target = 0
    act_in_target = 0
    dlg_in_target = 0

    for ep in episodes:
        ep_num = ep["ep_num"]
        scenes: list[tuple[int, str]] = []
        has_char_line = False
        actions: list[tuple[int, str]] = []
        dlgs: list[tuple[int, str, str | None, str]] = []
        effective_lines: list[tuple[int, str, str]] = []
        raw_total_chars = 0

        for ln, text in ep["lines"]:
            if not text or text == "---" or text.startswith(">"):
                if text and PLACEHOLDER_RE.search(text):
                    warnings.append(
                        {
                            "rule": "WRN-09",
                            "ep": ep_num,
                            "line": ln,
                            "detail": f"Residual placeholder/comment: {text}",
                        }
                    )
                continue

            raw_total_chars += len(text)

            if forbidden_old_names:
                remaining_text = text
                for old_name in forbidden_old_names:
                    if old_name in remaining_text:
                        blocks.append(
                            {
                                "rule": "BLK-10",
                                "ep": ep_num,
                                "line": ln,
                                "detail": (
                                    f"Forbidden source old name/alias '{old_name}' leaked in script: {text}"
                                ),
                            }
                        )
                        remaining_text = remaining_text.replace(old_name, "")

            if PLACEHOLDER_RE.search(text):
                warnings.append(
                    {
                        "rule": "WRN-09",
                        "ep": ep_num,
                        "line": ln,
                        "detail": f"Residual placeholder in body: {text}",
                    }
                )

            m_sc = SCENE_HEAD_RE.match(text)
            if m_sc:
                loc = m_sc.group(1).strip()
                scenes.append((ln, loc))
                if canon_scenes and loc not in canon_scenes:
                    blocks.append(
                        {
                            "rule": "BLK-07",
                            "ep": ep_num,
                            "line": ln,
                            "detail": f"Scene location '{loc}' not found in Canon standard table.",
                        }
                    )
                continue

            if CHAR_LINE_RE.match(text):
                has_char_line = True
                continue

            if SPECIAL_MARK_RE.match(text):
                continue

            if SEC_MARK_RE.search(text):
                blocks.append(
                    {
                        "rule": "BLK-02",
                        "ep": ep_num,
                        "line": ln,
                        "detail": f"Seconds/timecode marker forbidden in script body: {text}",
                    }
                )

            m_act = ACTION_LINE_RE.match(text)
            if m_act:
                act_body = m_act.group(1)
                actions.append((ln, act_body))
                effective_lines.append((ln, "action", text))
                continue

            m_dlg = DLG_LINE_RE.match(text)
            if m_dlg:
                speaker, tag, content = m_dlg.group(1), m_dlg.group(2), m_dlg.group(3)
                if tag in ("OS", "VO"):
                    warnings.append(
                        {
                            "rule": "WRN-09",
                            "ep": ep_num,
                            "line": ln,
                            "detail": f"Uppercase '{tag}' should be lowercase '{tag.lower()}': {text}",
                        }
                    )
                dlgs.append((ln, speaker.strip(), tag, content.strip()))
                effective_lines.append((ln, "dialogue", text))
                continue

        if not scenes or not has_char_line:
            blocks.append(
                {
                    "rule": "BLK-01",
                    "ep": ep_num,
                    "line": ep["start_line"],
                    "detail": (
                        f"Missing required format element(s): scenes={len(scenes)}, "
                        f"has_char_line={has_char_line}"
                    ),
                }
            )

        body_han = sum(count_han(a) for _, a in actions) + sum(
            count_han(c) for _, _, _, c in dlgs
        )
        act_cnt = len(actions)
        dlg_cnt = len(dlgs)
        sc_cnt = len(scenes)

        if act_cnt == 0 or dlg_cnt == 0:
            blocks.append(
                {
                    "rule": "BLK-06",
                    "ep": ep_num,
                    "line": ep["start_line"],
                    "detail": f"Zero actions ({act_cnt}) or zero dialogues ({dlg_cnt}).",
                }
            )

        if duration_tier == "1min":
            if ep_num == 1 and body_han > 650:
                blocks.append(
                    {
                        "rule": "BLK-04",
                        "ep": ep_num,
                        "line": ep["start_line"],
                        "detail": f"Episode 1 exceeds 650 Han hard limit: {body_han}.",
                    }
                )
            elif ep_num == 1 and 601 <= body_han <= 650:
                warnings.append(
                    {
                        "rule": "WRN-02",
                        "ep": ep_num,
                        "line": ep["start_line"],
                        "detail": f"Episode 1 Han count elevated (601-650): {body_han}.",
                    }
                )

            if body_han < 250 or body_han > 850:
                blocks.append(
                    {
                        "rule": "BLK-05",
                        "ep": ep_num,
                        "line": ep["start_line"],
                        "detail": f"Extreme Han count out of [250, 850]: {body_han}.",
                    }
                )
            elif body_han < 350 or body_han > 700:
                warnings.append(
                    {
                        "rule": "WRN-01",
                        "ep": ep_num,
                        "line": ep["start_line"],
                        "detail": f"Single episode Han count in warning band (<350 or >700): {body_han}.",
                    }
                )

            if sc_cnt == 3 or sc_cnt >= 4:
                warnings.append(
                    {
                        "rule": "WRN-03",
                        "ep": ep_num,
                        "line": ep["start_line"],
                        "detail": f"Scene count elevated ({sc_cnt}; target 1-2).",
                    }
                )

            if act_cnt < 4 or act_cnt > 12:
                warnings.append(
                    {
                        "rule": "WRN-04",
                        "ep": ep_num,
                        "line": ep["start_line"],
                        "detail": f"Action line count in warning band (<4 or >12): {act_cnt}.",
                    }
                )

            if dlg_cnt < 8 or dlg_cnt > 22:
                warnings.append(
                    {
                        "rule": "WRN-05",
                        "ep": ep_num,
                        "line": ep["start_line"],
                        "detail": f"Dialogue count in warning band (<8 or >22): {dlg_cnt}.",
                    }
                )

        if 450 <= body_han <= 600:
            han_in_target += 1
        if 1 <= sc_cnt <= 2:
            scene_in_target += 1
        if 5 <= act_cnt <= 10:
            act_in_target += 1
        if 10 <= dlg_cnt <= 18:
            dlg_in_target += 1

        ep_short = 0
        ep_valid_dlg = 0
        ep_long_cnt = 0
        for ln, spk, tag, content in dlgs:
            clen = count_han(content)
            if clen == 0:
                continue
            ep_valid_dlg += 1
            if clen <= 15:
                ep_short += 1
            if clen >= 30:
                ep_long_cnt += 1
                long_dialogues.append(
                    {
                        "rule": "WRN-07",
                        "ep": ep_num,
                        "line": ln,
                        "speaker": spk,
                        "han_count": clen,
                        "text": content,
                    }
                )

        tot_dlg_all += ep_valid_dlg
        tot_short_all += ep_short
        ep_short_ratio = (ep_short / ep_valid_dlg) if ep_valid_dlg else 0.0
        ep_short_note = "诊断提示(<55%)" if ep_short_ratio < 0.55 else "达标"

        last_kind = "none"
        last_line_no = ep["start_line"]
        last_text = ""
        if effective_lines:
            last_line_no, last_kind, last_text = effective_lines[-1]
            if last_kind == "action" and (
                last_text.endswith("——")
                or last_text.endswith("--")
                or last_text.endswith("—")
            ):
                blocks.append(
                    {
                        "rule": "BLK-03",
                        "ep": ep_num,
                        "line": last_line_no,
                        "detail": f"Forbidden dash cut-off ending on action line: {last_text}",
                    }
                )
            if last_kind == "dialogue":
                hook_dlg_cnt += 1
            elif last_kind == "action":
                hook_act_cnt += 1

        ep_results.append(
            {
                "ep_num": ep_num,
                "body_han": body_han,
                "submission_chars": raw_total_chars,
                "scenes": sc_cnt,
                "actions": act_cnt,
                "dialogues": ep_valid_dlg,
                "short_dlgs": ep_short,
                "short_ratio": round(ep_short_ratio, 4),
                "short_diag_note": ep_short_note,
                "long_dlgs_ge30": ep_long_cnt,
                "ending_carrier": last_kind,
            }
        )

    batch_han_rate = (han_in_target / ep_count) if ep_count else 0.0
    batch_scene_rate = (scene_in_target / ep_count) if ep_count else 0.0
    batch_act_rate = (act_in_target / ep_count) if ep_count else 0.0
    batch_dlg_rate = (dlg_in_target / ep_count) if ep_count else 0.0
    batch_short_ratio = (tot_short_all / tot_dlg_all) if tot_dlg_all else 0.0
    batch_dlg_hook_ratio = (hook_dlg_cnt / ep_count) if ep_count else 0.0

    if duration_tier == "1min" and ep_count > 0:
        if batch_han_rate < 0.85:
            warnings.append(
                {
                    "rule": "WRN-01",
                    "ep": None,
                    "line": None,
                    "detail": f"Batch 450-600 Han pass rate {batch_han_rate:.1%} < 85%.",
                }
            )
        if batch_scene_rate < 0.85:
            warnings.append(
                {
                    "rule": "WRN-03",
                    "ep": None,
                    "line": None,
                    "detail": f"Batch 1-2 scene pass rate {batch_scene_rate:.1%} < 85%.",
                }
            )
        if batch_act_rate < 0.80:
            warnings.append(
                {
                    "rule": "WRN-04",
                    "ep": None,
                    "line": None,
                    "detail": f"Batch 5-10 action pass rate {batch_act_rate:.1%} < 80%.",
                }
            )
        if batch_dlg_rate < 0.80:
            warnings.append(
                {
                    "rule": "WRN-05",
                    "ep": None,
                    "line": None,
                    "detail": f"Batch 10-18 dialogue pass rate {batch_dlg_rate:.1%} < 80%.",
                }
            )
        if batch_short_ratio < 0.55:
            warnings.append(
                {
                    "rule": "WRN-06",
                    "ep": None,
                    "line": None,
                    "detail": (
                        f"Batch short dialogue ratio (<=15 Han) {batch_short_ratio:.1%} "
                        f"({tot_short_all}/{tot_dlg_all}) < 55%."
                    ),
                }
            )
        if batch_dlg_hook_ratio < 0.35 or batch_dlg_hook_ratio > 0.65:
            warnings.append(
                {
                    "rule": "WRN-08",
                    "ep": None,
                    "line": None,
                    "detail": (
                        f"Batch dialogue hook ratio {batch_dlg_hook_ratio:.1%} "
                        f"({hook_dlg_cnt}/{ep_count}) outside 35%-65% band."
                    ),
                }
            )

    if blocks:
        verdict = "BLOCK"
    elif (ep_count < 3 or ep_count > 5) and batch_exception:
        verdict = "PASS_WITH_EXCEPTION"
    elif warnings or long_dialogues:
        verdict = "WARNING"
    else:
        verdict = "PASS"

    return {
        "script": str(script_path),
        "duration_tier": duration_tier,
        "episode_count": ep_count,
        "batch_exception": {
            "enabled": batch_exception,
            "approver": exception_approver,
            "reason": exception_reason,
        },
        "verdict": verdict,
        "episodes": ep_results,
        "batch_summary": {
            "han_450_600_rate": round(batch_han_rate, 4),
            "scene_1_2_rate": round(batch_scene_rate, 4),
            "action_5_10_rate": round(batch_act_rate, 4),
            "dialogue_10_18_rate": round(batch_dlg_rate, 4),
            "short_dialogue_count": tot_short_all,
            "total_dialogue_count": tot_dlg_all,
            "batch_short_ratio": round(batch_short_ratio, 4),
            "dialogue_hook_count": hook_dlg_cnt,
            "action_hook_count": hook_act_cnt,
            "dialogue_hook_ratio": round(batch_dlg_hook_ratio, 4),
        },
        "blocks": blocks,
        "warnings": warnings,
        "long_dialogues": long_dialogues,
    }


def render_markdown(res: dict[str, Any]) -> str:
    s = res["batch_summary"]
    lines = [
        "# Gate G4 自动参数校验报告（08 规范实测）",
        "",
        f"- **校验文件**：`{res['script']}`",
        f"- **时长档位**：`{res['duration_tier']}`",
        f"- **批次集数**：{res['episode_count']} 集（例外审批：`{res['batch_exception']['enabled']}`"
        + (
            f"，审批人：{res['batch_exception']['approver']}，原因：{res['batch_exception']['reason']}"
            if res["batch_exception"]["enabled"]
            else ""
        )
        + "）",
        f"- **批次总判定**：`{res['verdict']}`（BLOCK: {len(res['blocks'])}，WARNING: {len(res['warnings'])}，≥30 字长台词待核对: {len(res['long_dialogues'])}）",
        "",
        "## 一、单集诊断明细表（单集 ≤15 字 <55% 仅作诊断提示）",
        "",
        "| 集数 | 正文汉字数（动作+纯台词） | 投稿总字符 | 场次 | `△` 动作行 | 有效台词 | 单集 ≤15 字占比 | 单集诊断 | ≥30 字条数 | 集尾载体 |",
        "|---:|---:|---:|---:|---:|---:|---:|---|---:|---|",
    ]
    for e in res["episodes"]:
        lines.append(
            f"| 第 {e['ep_num']} 集 | {e['body_han']} | {e['submission_chars']} | {e['scenes']} | "
            f"{e['actions']} | {e['dialogues']} | {e['short_ratio']:.1%} ({e['short_dlgs']}/{e['dialogues']}) | "
            f"{e['short_diag_note']} | {e['long_dlgs_ge30']} | {e['ending_carrier']} |"
        )
    lines.extend(
        [
            "",
            "## 二、批次 G4 正式汇总判定",
            "",
            f"- 450–600 汉字达标率：**{s['han_450_600_rate']:.1%}**（<85% 警戒）",
            f"- 1–2 场达标率：**{s['scene_1_2_rate']:.1%}**（<85% 警戒）",
            f"- 5–10 个 `△` 达标率：**{s['action_5_10_rate']:.1%}**（<80% 警戒）",
            f"- 10–18 条台词达标率：**{s['dialogue_10_18_rate']:.1%}**（<80% 警戒）",
            f"- **批次 G4 短台词占比（≤15 字）**：**{s['batch_short_ratio']:.1%}**（{s['short_dialogue_count']}/{s['total_dialogue_count']}，≥55% 达标）",
            f"- 批次台词钩占比：**{s['dialogue_hook_ratio']:.1%}**（台词钩 {s['dialogue_hook_count']} / 动作钩 {s['action_hook_count']}）",
            "",
            "## 三、硬拦截清单（BLOCK）",
            "",
        ]
    )
    if res["blocks"]:
        for b in res["blocks"]:
            lines.append(f"- `{b['rule']}`（第 {b['ep']} 集 / 行 {b['line']}）：{b['detail']}")
    else:
        lines.append("- 无")

    lines.extend(["", "## 四、警戒清单（WARNING）", ""])
    if res["warnings"]:
        for w in res["warnings"]:
            lines.append(f"- `{w['rule']}`（第 {w['ep']} 集 / 行 {w['line']}）：{w['detail']}")
    else:
        lines.append("- 无")

    lines.extend(["", "## 五、≥30 字长台词待审校核对清单（WRN-07）", ""])
    if res["long_dialogues"]:
        for ld in res["long_dialogues"]:
            lines.append(
                f"- 第 {ld['ep']} 集 行 {ld['line']}（{ld['speaker']}，{ld['han_count']} 汉字）：{ld['text']}"
            )
    else:
        lines.append("- 无")

    return "\n".join(lines) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser(description="Gate G4 validator (Short Drama Workflow v2.1)")
    ap.add_argument("script", type=pathlib.Path, help="Batch script markdown file")
    ap.add_argument("--tier", choices=["1min", "2min"], default="1min")
    ap.add_argument("--special-approval", default="不适用")
    ap.add_argument("--special-config", default="")
    ap.add_argument("--special-ver", default="")
    ap.add_argument("--special-approver", default="")
    ap.add_argument("--special-date", default="")
    ap.add_argument("--special-scope", default="")
    ap.add_argument("--exception", action="store_true")
    ap.add_argument("--exception-approver", default="")
    ap.add_argument("--exception-reason", default="")
    ap.add_argument("--canon", type=pathlib.Path, default=None)
    ap.add_argument("--report-md", type=pathlib.Path, default=None)
    ap.add_argument("--report-json", type=pathlib.Path, default=None)
    args = ap.parse_args()

    res = validate_batch(
        script_path=args.script,
        duration_tier=args.tier,
        special_approval=args.special_approval,
        special_config_path=args.special_config,
        special_config_ver=args.special_ver,
        special_approver=args.special_approver,
        special_date=args.special_date,
        special_scope=args.special_scope,
        batch_exception=args.exception,
        exception_approver=args.exception_approver,
        exception_reason=args.exception_reason,
        canon_path=args.canon,
    )
    md = render_markdown(res)
    if args.report_md:
        args.report_md.parent.mkdir(parents=True, exist_ok=True)
        args.report_md.write_text(md, encoding="utf-8")
    if args.report_json:
        args.report_json.parent.mkdir(parents=True, exist_ok=True)
        args.report_json.write_text(
            json.dumps(res, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    print(md)
    return 2 if res["verdict"] == "BLOCK" else 0


if __name__ == "__main__":
    sys.exit(main())
