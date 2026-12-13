import { useMemo, useState } from "react";
import { scriptIndex } from "@infinite-canvas/shared/drama-script";
import type { GateId } from "./api";
import { btn, primary } from "./script-report";

function directions(text: string) {
    const headings = [...text.matchAll(/^[ \t#*]*(?:(?:方向|方案|版本|大纲)[ \t]*([AB])|([AB])[ \t]*(?:版|方案|方向|大纲))[^\n]*$/gim)];
    if (headings.length !== 2 || (headings[0][1] || headings[0][2]).toUpperCase() !== "A" ||
        (headings[1][1] || headings[1][2]).toUpperCase() !== "B") return [];
    return [text.slice(0, headings[1].index), text.slice(headings[1].index)];
}

export function StageEditor({ gate, text, change, readOnly, direction, choose, write, blocked }: {
    gate: GateId;
    text: string;
    change: (value: string) => void;
    readOnly: boolean;
    direction: string;
    choose?: (value: string) => void;
    write: (n: number) => void;
    blocked: boolean;
}) {
    const [raw, setRaw] = useState(false);
    const [editing, setEditing] = useState<number>();
    const [draft, setDraft] = useState("");
    const cards = useMemo(() => {
        if (gate !== "G3") return [];
        try { return scriptIndex(text); } catch { return []; }
    }, [gate, text]);
    const options = useMemo(() => gate === "G2" ? directions(text) : [], [gate, text]);
    const structured = cards.length || options.length;
    return <>
        {(gate === "G2" || gate === "G3") && <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-xs">
            <strong>{gate === "G2" ? "剧情方向" : "分集故事卡"}</strong>
            {structured ? <button className={btn} onClick={() => {
                setEditing(undefined);
                setRaw(!raw);
            }}>
                {raw ? "切回卡片" : "查看与编辑原文"}
            </button> : <span className="text-muted-foreground">未匹配分段标题，显示完整原文</span>}
            {gate === "G2" && choose && ["方向 A", "方向 B"].map(label =>
                <button key={label} className={direction === label ? primary : btn}
                    disabled={blocked} aria-pressed={direction === label} onClick={() => choose(label)}>{label}</button>)}
            {gate === "G2" && <span>{choose ? "放行时锁定" : "已锁定 " + direction}</span>}
        </div>}
        {raw || !structured ? <textarea aria-label="项目文件正文" value={text}
            readOnly={readOnly} onChange={e => change(e.target.value)}
            className="min-h-32 flex-1 resize-none bg-card p-5 text-sm leading-7 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
            placeholder="请先生成阶段内容或从项目资料中选择文件" /> :
            <div className="min-h-0 flex-1 space-y-3 overflow-auto bg-muted/20 p-4 text-sm">
                {options.length > 0 && <div className="grid gap-3 xl:grid-cols-2">
                    {options.map((content, i) => {
                        const label = i ? "方向 B" : "方向 A";
                        return <article key={label} className={"rounded-lg border bg-card p-4 " +
                            (direction === label ? "border-primary" : "")}>
                            <h3 className="mb-3 font-semibold">{label}</h3>
                            <div className="whitespace-pre-wrap break-words leading-7">{content}</div>
                        </article>;
                    })}
                </div>}
                {cards.map(card => <article key={card.no} className="space-y-3 rounded-lg border bg-card p-4">
                    <div className="flex flex-wrap items-center gap-2">
                        <strong className="mr-auto">第 {card.no} 集 {card.title}</strong>
                        {!readOnly && <button className={btn} onClick={() => {
                            setDraft(card.body.replace(/^[^\n]*\n?/, ""));
                            setEditing(editing === card.no ? undefined : card.no);
                        }}>
                            {editing === card.no ? "收起编辑" : "编辑故事卡"}
                        </button>}
                        <button className={primary} disabled={blocked} onClick={() => write(card.no)}>进入本集正文</button>
                    </div>
                    {editing === card.no ? <textarea aria-label={"第 " + card.no + " 集故事卡内容"}
                        className="min-h-48 w-full rounded border bg-background p-3 leading-7" readOnly={readOnly}
                        value={draft}
                        onChange={e => {
                            const title = card.body.split(/\r?\n/)[0];
                            const body = e.target.value;
                            if (/^[ \t]*#{0,3}[ \t]*第[ \t]*[^\s集：:，。]{1,18}集(?![\p{L}\p{N}_])/mu.test(body)) {
                                window.alert("调整集号或拆分故事卡，请切换到原文编辑。");
                                return;
                            }
                            setDraft(body);
                            const newline = card.raw.includes("\r\n") ? "\r\n" : "\n";
                            change(text.slice(0, card.start) + title + newline + body.trimEnd().replace(/\r?\n/g, newline) + text.slice(card.end));
                        }} /> :
                        <div className="whitespace-pre-wrap break-words leading-7 text-muted-foreground">
                            {card.body.replace(/^[^\n]*\n?/, "")}
                        </div>}
                </article>)}
            </div>}
    </>;
}
