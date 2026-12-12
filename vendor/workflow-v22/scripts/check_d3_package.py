#!/usr/bin/env python3
"""
Gate G8 automated package validator for Short Drama Workflow v2.2 (D3 dual-track).
Read-only independent verification tool aligned with:
  02-D3-AI制作衔接双轨规范v2.2.md (Track J: Jimeng/LibTV, Track S: Seedance 2.0).

Exit codes:
  0 -> PASS or WARNING (no BLOCK)
  2 -> BLOCK (hard failure)
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import sys
from typing import Any

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp"}
AT_REF_RE = re.compile(r"@([^\s,，。；;、()（）\[\]【】\"'<>`]+\.[A-Za-z0-9]+)")
PACK_DIR_RE = re.compile(r"^镜头(\d+)-(\d+(?:\.\d+)?)秒$")
VIDEO_DUR_RE = re.compile(r"^视频时长[：:]\s*(\d+(?:\.\d+)?)秒\s*$")
SHOT_TIME_RE = re.compile(r"^##\s*(\d+\.\d+)[–\-](\d+\.\d+)秒\s*$")
SEEDANCE_DUR_RE = re.compile(r"(?:时长|duration)[：:]\s*(\d+(?:\.\d+)?)\s*(?:秒|s|S)", re.IGNORECASE)

FORBIDDEN_LEGACY_LABELS = [
    "视频生成执行词：",
    "视频生成执行词:",
    "镜头目的：",
    "镜头目的:",
    "### 镜头目的",
    "### 景别",
    "### 机位",
    "### 构图",
    "### 画面内容",
    "### 表演",
    "### 台词与声音",
    "### 接戏",
    "### 布光",
]

FORBIDDEN_INTERNAL_TERMS = [
    "Context Pack",
    "Gate G",
    "Recycle",
    "ESCALATED",
    "TODO",
    "TBD",
    "待补充",
    "占位符",
]

RULER_FILENAME_TOKENS = [
    "带尺",
    "测量版",
    "标尺",
    "ruler",
    "measure",
]

TRACK_J_REQUIRED_SECTIONS = [
    "# 01｜资产引用",
    "# 02｜视觉风格",
    "# 03｜禁止项",
    "# 04｜分镜",
]


def _add_issue(
    bucket: list[dict[str, Any]],
    rule: str,
    target: str,
    detail: str,
    line: int | None = None,
) -> None:
    bucket.append(
        {
            "rule": rule,
            "target": target,
            "line": line,
            "detail": detail,
        }
    )


def _check_common_hygiene(
    text: str,
    rel_name: str,
    blocks: list[dict[str, Any]],
    forbid_lighting_section: bool = True,
) -> None:
    lines = text.splitlines()
    for ln, raw in enumerate(lines, start=1):
        for term in FORBIDDEN_INTERNAL_TERMS:
            if term in raw:
                _add_issue(
                    blocks,
                    "D3-BLK-HYGIENE",
                    rel_name,
                    f"Forbidden internal workflow term or placeholder found: '{term}'",
                    ln,
                )
        for label in FORBIDDEN_LEGACY_LABELS:
            if not forbid_lighting_section and label == "### 布光":
                continue
            if label in raw:
                _add_issue(
                    blocks,
                    "D3-BLK-LEGACY",
                    rel_name,
                    f"Forbidden legacy or misplaced section label found: '{label}'",
                    ln,
                )


def _check_studio_slots(duration, slots, rel, blocks):
    step = duration / 5
    if slots != [(i * step, (i + 1) * step) for i in range(5)]:
        _add_issue(blocks, "D3-BLK-SLOTS", rel, f"Expected five consecutive {step:g}s slots from 0 to {duration:g}s.")


def _validate_track_j_pack(
    pack_dir: pathlib.Path,
    max_chars: int,
    max_duration: float,
    max_shot_duration: float | None,
    blocks: list[dict[str, Any]],
    warnings: list[dict[str, Any]],
) -> dict[str, Any]:
    dir_name = pack_dir.name
    m_dir = PACK_DIR_RE.match(dir_name)
    dir_duration: float | None = None
    if not m_dir:
        _add_issue(
            blocks,
            "D3J-BLK-DIRNAME",
            dir_name,
            "Track J pack directory name must match '镜头<序号>-<实际时长>秒'.",
        )
    else:
        dir_duration = float(m_dir.group(2))
        if dir_duration > max_duration + 1e-6:
            _add_issue(
                blocks,
                "D3J-BLK-DUR",
                dir_name,
                f"Directory duration {dir_duration}s exceeds max_duration {max_duration}s.",
            )

    entries = sorted(pack_dir.iterdir(), key=lambda p: p.name)
    subdirs = [p for p in entries if p.is_dir()]
    for sd in subdirs:
        _add_issue(
            blocks,
            "D3J-BLK-SUBDIR",
            f"{dir_name}/{sd.name}",
            "Subdirectories are forbidden inside a Track J lens package.",
        )

    files = [p for p in entries if p.is_file()]
    prompt_files = [p for p in files if p.suffix.lower() == ".md" and "视频生成提示词" in p.name]
    if len(prompt_files) != 1:
        _add_issue(
            blocks,
            "D3J-BLK-PROMPT",
            dir_name,
            f"Expected exactly 1 prompt markdown file containing '视频生成提示词', found {len(prompt_files)}.",
        )
        return {
            "pack": dir_name,
            "total_chars": 0,
            "shot_count": 0,
            "duration": dir_duration,
            "ref_count": 0,
        }

    prompt_file = prompt_files[0]
    rel_prompt = f"{dir_name}/{prompt_file.name}"
    text = prompt_file.read_text(encoding="utf-8")
    total_chars = len(text)

    if total_chars > max_chars:
        _add_issue(
            blocks,
            "D3J-BLK-MAXCHARS",
            rel_prompt,
            f"Full four-section prompt length {total_chars} exceeds limit {max_chars} Unicode chars.",
        )

    _check_common_hygiene(text, rel_prompt, blocks, forbid_lighting_section=True)

    # Check 4 required top-level headings in order
    lines = text.splitlines()
    h1_positions: list[tuple[int, str]] = []
    for ln, raw in enumerate(lines, start=1):
        s = raw.strip()
        if s.startswith("# ") and not s.startswith("## "):
            h1_positions.append((ln, s))

    h1_titles = [t for _, t in h1_positions]
    if h1_titles != TRACK_J_REQUIRED_SECTIONS:
        _add_issue(
            blocks,
            "D3J-BLK-SECTIONS",
            rel_prompt,
            f"Top-level sections must be exactly {TRACK_J_REQUIRED_SECTIONS}, got {h1_titles}.",
        )

    # Check @references 1-to-1 correspondence and ruler-free filenames
    refs = set(AT_REF_RE.findall(text))
    actual_non_prompt = {p.name for p in files if p != prompt_file}

    for ref_name in sorted(refs):
        lower_ref = ref_name.lower()
        for tok in RULER_FILENAME_TOKENS:
            if tok in lower_ref:
                _add_issue(
                    blocks,
                    "D3J-BLK-RULER",
                    rel_prompt,
                    f"Measurement/ruler asset '{ref_name}' is forbidden in production prompt packages.",
                )
        if ref_name not in actual_non_prompt:
            _add_issue(
                blocks,
                "D3J-BLK-MISSING-REF",
                rel_prompt,
                f"Referenced file '@{ref_name}' does not exist in package directory '{dir_name}'.",
            )

    for extra_name in sorted(actual_non_prompt - refs):
        # Allow visual style markdown only if referenced via @ or exact filename in text
        if extra_name.endswith(".md") and extra_name in text:
            continue
        _add_issue(
            blocks,
            "D3J-BLK-EXTRA-FILE",
            f"{dir_name}/{extra_name}",
            f"Unreferenced file '{extra_name}' found in package directory (whitelist violation).",
        )

    # Parse Section 04 shots, duration, continuity, and <= 500 chars per shot
    sec4_start = next((ln for ln, t in h1_positions if t == "# 04｜分镜"), None)
    shot_count = 0
    declared_dur: float | None = None
    if sec4_start is not None:
        sec4_lines = list(enumerate(lines[sec4_start:], start=sec4_start + 1))
        shots: list[dict[str, Any]] = []
        cur_shot: dict[str, Any] | None = None

        for ln, raw in sec4_lines:
            s = raw.strip()
            if not s:
                continue
            m_vd = VIDEO_DUR_RE.match(s)
            if m_vd and declared_dur is None and cur_shot is None:
                declared_dur = float(m_vd.group(1))
                continue
            m_st = SHOT_TIME_RE.match(s)
            if m_st:
                if cur_shot is not None:
                    shots.append(cur_shot)
                cur_shot = {
                    "line": ln,
                    "start": float(m_st.group(1)),
                    "end": float(m_st.group(2)),
                    "paragraphs": [],
                }
                continue
            if cur_shot is not None:
                cur_shot["paragraphs"].append((ln, s))

        if cur_shot is not None:
            shots.append(cur_shot)

        if dir_duration in (15, 30):
            _check_studio_slots(dir_duration, [(sh["start"], sh["end"]) for sh in shots], rel_prompt, blocks)
        shot_count = len(shots)
        if shot_count == 0:
            _add_issue(
                blocks,
                "D3J-BLK-NOSHOTS",
                rel_prompt,
                "Section '# 04｜分镜' contains no valid '## start–end秒' shot entries.",
            )
        else:
            prev_end: float | None = None
            for idx, sh in enumerate(shots, start=1):
                if sh["end"] <= sh["start"]:
                    _add_issue(
                        blocks,
                        "D3J-BLK-TIMECODE",
                        rel_prompt,
                        f"Shot {idx} end time {sh['end']} <= start time {sh['start']}.",
                        sh["line"],
                    )
                elif max_shot_duration is not None:
                    shot_dur = round(sh["end"] - sh["start"], 4)
                    if shot_dur > max_shot_duration + 1e-6:
                        _add_issue(
                            blocks,
                            "D3J-BLK-SHOTDUR",
                            rel_prompt,
                            f"Shot {idx} duration {shot_dur}s exceeds max_shot_duration {max_shot_duration}s.",
                            sh["line"],
                        )
                if prev_end is not None and abs(sh["start"] - prev_end) > 0.05:
                    _add_issue(
                        blocks,
                        "D3J-BLK-TIMECODE",
                        rel_prompt,
                        f"Shot {idx} start {sh['start']}s is discontinuous from previous end {prev_end}s.",
                        sh["line"],
                    )
                prev_end = sh["end"]

                if len(sh["paragraphs"]) != 1:
                    _add_issue(
                        blocks,
                        "D3J-BLK-MULTIPARA",
                        rel_prompt,
                        f"Shot {idx} must have exactly 1 continuous paragraph, found {len(sh['paragraphs'])}.",
                        sh["line"],
                    )
                else:
                    p_ln, p_text = sh["paragraphs"][0]
                    if len(p_text) > 500:
                        _add_issue(
                            blocks,
                            "D3J-BLK-SHOT500",
                            rel_prompt,
                            f"Shot {idx} continuous paragraph length {len(p_text)} exceeds 500 Unicode chars.",
                            p_ln,
                        )

            span = round(shots[-1]["end"] - shots[0]["start"], 2)
            if declared_dur is None:
                _add_issue(
                    blocks,
                    "D3J-BLK-NODUR",
                    rel_prompt,
                    "Missing '视频时长：XX秒' declaration at top of '# 04｜分镜'.",
                )
            else:
                if abs(declared_dur - span) > 0.15:
                    _add_issue(
                        warnings,
                        "D3J-WRN-DURSPAN",
                        rel_prompt,
                        f"Declared duration {declared_dur}s differs from shot span {span}s.",
                    )
                if dir_duration is not None and abs(declared_dur - dir_duration) > 0.15:
                    _add_issue(
                        blocks,
                        "D3J-BLK-DURMATCH",
                        rel_prompt,
                        f"Directory duration {dir_duration}s does not match declared '视频时长：{declared_dur}秒'.",
                    )

    return {
        "pack": dir_name,
        "total_chars": total_chars,
        "shot_count": shot_count,
        "duration": declared_dur if declared_dur is not None else dir_duration,
        "ref_count": len(refs),
    }


def _validate_track_s_dir(
    root: pathlib.Path,
    max_chars: int,
    max_images: int,
    min_dur: float,
    max_dur: float | None,
    blocks: list[dict[str, Any]],
    warnings: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    md_files = sorted(
        p for p in root.rglob("*.md") if p.name != "BGM_Cue_Sheet.md" and not p.name.startswith("00-")
    )
    summaries: list[dict[str, Any]] = []
    if not md_files:
        _add_issue(
            blocks,
            "D3S-BLK-EMPTY",
            str(root),
            "No Track S Seedance prompt markdown files found.",
        )
        return summaries

    for mf in md_files:
        rel = str(mf.relative_to(root))
        text = mf.read_text(encoding="utf-8")
        char_len = len(text)
        _check_common_hygiene(text, rel, blocks, forbid_lighting_section=False)

        if char_len > max_chars:
            _add_issue(
                blocks,
                "D3S-BLK-MAXCHARS",
                rel,
                f"Track S prompt length {char_len} exceeds limit {max_chars} chars.",
            )

        refs = set(AT_REF_RE.findall(text))
        img_refs = [r for r in refs if pathlib.Path(r).suffix.lower() in IMAGE_EXTS]
        if len(img_refs) > max_images:
            _add_issue(
                blocks,
                "D3S-BLK-MAXIMG",
                rel,
                f"Track S references {len(img_refs)} images, exceeding max {max_images}.",
            )

        for r in sorted(refs):
            for tok in RULER_FILENAME_TOKENS:
                if tok in r.lower():
                    _add_issue(
                        blocks,
                        "D3S-BLK-RULER",
                        rel,
                        f"Measurement/ruler asset '{r}' is forbidden in production prompts.",
                    )
            if not (mf.parent / r).exists():
                _add_issue(
                    blocks,
                    "D3S-BLK-MISSING-REF",
                    rel,
                    f"Referenced file '@{r}' not found alongside '{rel}'.",
                )

        m_dur = SEEDANCE_DUR_RE.search(text)
        heading = re.search(r"^## 连续镜头指令（(\d+)秒）", text, re.MULTILINE)
        pack = PACK_DIR_RE.match(mf.parent.name)
        limit = max_dur if max_dur is not None else 15.0
        if pack and float(pack.group(2)) in (15, 30):
            duration = float(pack.group(2))
            if max_dur is None:
                limit = duration
            if max_dur is not None and duration > max_dur:
                _add_issue(blocks, "D3S-BLK-DUR", rel, "Directory duration exceeds the specified limit.")
            slots = re.findall(r"^(\d+\.\d+)[–-](\d+\.\d+)秒[：:]", text, re.MULTILINE)
            _check_studio_slots(duration, [(float(a), float(b)) for a, b in slots], rel, blocks)
            if any(float(m.group(1)) != duration for m in (heading, m_dur) if m):
                _add_issue(blocks, "D3S-BLK-DUR", rel, "Prompt duration differs from directory duration.")
        m_dur = m_dur or heading
        dur_val: float | None = None
        if m_dur:
            dur_val = float(m_dur.group(1))
            if dur_val < min_dur - 1e-6 or dur_val > limit + 1e-6:
                _add_issue(
                    blocks,
                    "D3S-BLK-DUR",
                    rel,
                    f"Track S duration {dur_val}s out of allowed [{min_dur}, {limit}]s range.",
                )
        else:
            _add_issue(
                warnings,
                "D3S-WRN-NODUR",
                rel,
                "No explicit duration field found in Track S prompt.",
            )

        summaries.append(
            {
                "file": rel,
                "total_chars": char_len,
                "image_ref_count": len(img_refs),
                "duration": dur_val,
            }
        )
    return summaries


def validate_d3(
    target_dir: pathlib.Path,
    track: str = "J",
    max_chars: int | None = None,
    max_duration: float | None = None,
    max_shot_duration: float | None = None,
    max_images: int = 9,
) -> dict[str, Any]:
    blocks: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    packs: list[dict[str, Any]] = []

    if not target_dir.exists() or not target_dir.is_dir():
        _add_issue(blocks, "D3-BLK-PATH", str(target_dir), "Target directory does not exist.")
    elif track == "J":
        eff_chars = max_chars if max_chars is not None else 15000
        eff_dur = max_duration if max_duration is not None else 30.0
        # Target can be a single pack dir or a scene dir containing pack dirs
        if PACK_DIR_RE.match(target_dir.name):
            pack_dirs = [target_dir]
        else:
            pack_dirs = sorted(p for p in target_dir.iterdir() if p.is_dir())
            stray_files = [p for p in target_dir.iterdir() if p.is_file()]
            for sf in stray_files:
                _add_issue(
                    blocks,
                    "D3J-BLK-STRAY",
                    sf.name,
                    "Loose file found in Track J scene delivery root (must contain only '镜头X-Y秒/' dirs).",
                )
        if not pack_dirs:
            _add_issue(
                blocks,
                "D3J-BLK-EMPTY",
                str(target_dir),
                "No lens package directories found for Track J validation.",
            )
        for pd in pack_dirs:
            packs.append(
                _validate_track_j_pack(pd, eff_chars, eff_dur, max_shot_duration, blocks, warnings)
            )
    else:
        eff_chars = max_chars if max_chars is not None else 2000
        packs = _validate_track_s_dir(target_dir, eff_chars, max_images, 4.0, max_duration, blocks, warnings)

    verdict = "BLOCK" if blocks else ("WARNING" if warnings else "PASS")
    return {
        "target_dir": str(target_dir),
        "track": track,
        "verdict": verdict,
        "packs": packs,
        "blocks": blocks,
        "warnings": warnings,
    }


def render_markdown(res: dict[str, Any]) -> str:
    lines = [
        f"# Gate G8 D3 自动校验报告（Track {res['track']}）",
        "",
        f"- 校验目录：`{res['target_dir']}`",
        f"- 综合判定：**{res['verdict']}**（BLOCK: {len(res['blocks'])} / WARNING: {len(res['warnings'])}）",
        "",
        "## 一、硬拦截清单（BLOCK）",
        "",
    ]
    if res["blocks"]:
        for b in res["blocks"]:
            loc = f"{b['target']}" + (f":{b['line']}" if b["line"] else "")
            lines.append(f"- `{b['rule']}`（{loc}）：{b['detail']}")
    else:
        lines.append("- 无")

    lines.extend(["", "## 二、警戒清单（WARNING）", ""])
    if res["warnings"]:
        for w in res["warnings"]:
            loc = f"{w['target']}" + (f":{w['line']}" if w["line"] else "")
            lines.append(f"- `{w['rule']}`（{loc}）：{w['detail']}")
    else:
        lines.append("- 无")

    return "\n".join(lines) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser(description="Gate G8 D3 dual-track validator (Short Drama Workflow v2.2)")
    ap.add_argument("target_dir", type=pathlib.Path, help="Scene delivery dir or single lens package dir")
    ap.add_argument("--track", choices=["J", "S"], default="J", help="J=Jimeng/LibTV, S=Seedance 2.0")
    ap.add_argument("--max-chars", type=int, default=None, help="Override character limit (default J=15000, S=2000)")
    ap.add_argument("--max-duration", type=float, default=None, help="Override pack duration limit (default J=30s, S=15s or 30s for structured 30s packs)")
    ap.add_argument("--max-shot-duration", type=float, default=None, help="Optional max duration per shot for Track J (e.g. 3.0)")
    ap.add_argument("--max-images", type=int, default=9, help="Max reference images for Track S (default 9)")
    ap.add_argument("--report-md", type=pathlib.Path, default=None)
    ap.add_argument("--report-json", type=pathlib.Path, default=None)
    args = ap.parse_args()

    res = validate_d3(
        target_dir=args.target_dir,
        track=args.track,
        max_chars=args.max_chars,
        max_duration=args.max_duration,
        max_shot_duration=args.max_shot_duration,
        max_images=args.max_images,
    )
    md = render_markdown(res)
    if args.report_md:
        args.report_md.parent.mkdir(parents=True, exist_ok=True)
        args.report_md.write_text(md, encoding="utf-8")
    if args.report_json:
        args.report_json.parent.mkdir(parents=True, exist_ok=True)
        args.report_json.write_text(json.dumps(res, ensure_ascii=False, indent=2), encoding="utf-8")
    print(md)
    return 2 if res["verdict"] == "BLOCK" else 0


if __name__ == "__main__":
    sys.exit(main())
