import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Settings2 } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";

import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";

export type SettingsPlacement = "topLeft" | "top" | "topRight" | "bottomLeft" | "bottom" | "bottomRight";
type Mode = "image" | "video" | "audio" | "text";
type Theme = (typeof canvasThemes)[keyof typeof canvasThemes];

const buttonWidths = { image: "max-w-[180px]", video: "max-w-[220px]", audio: "max-w-[170px]", text: "max-w-[170px]" };

export function CanvasSettingsPopover({ mode, label, placement, buttonClassName, onOpenChange, children }: {
    mode: Mode;
    label: ReactNode;
    placement: SettingsPlacement;
    buttonClassName?: string;
    onOpenChange?: (open: boolean) => void;
    children: (theme: Theme) => ReactNode;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const buttonRef = useRef<HTMLSpanElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [buttonRect, setButtonRect] = useState<DOMRect | null>(null);
    const updateOpen = (nextOpen: boolean) => {
        setOpen(nextOpen);
        onOpenChange?.(nextOpen);
    };

    useEffect(() => {
        if (!open) return;
        const syncPosition = () => setButtonRect(buttonRef.current?.getBoundingClientRect() || null);
        const closeOnOutsidePointer = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
            if (mode === "image" && document.activeElement instanceof HTMLElement && panelRef.current?.contains(document.activeElement)) document.activeElement.blur();
            setOpen(false);
            onOpenChange?.(false);
        };

        syncPosition();
        window.addEventListener("resize", syncPosition);
        window.addEventListener("scroll", syncPosition, true);
        window.addEventListener("pointerdown", closeOnOutsidePointer, true);
        return () => {
            window.removeEventListener("resize", syncPosition);
            window.removeEventListener("scroll", syncPosition, true);
            window.removeEventListener("pointerdown", closeOnOutsidePointer, true);
        };
    }, [mode, onOpenChange, open]);

    return (
        <>
            <span ref={buttonRef} className="inline-flex min-w-0">
                <Button type="button" size="sm" variant="ghost" aria-expanded={open}
                    className={buttonClassName || `h-8 ${buttonWidths[mode]} justify-start rounded-full px-2.5`}
                    style={{ background: theme.node.fill, color: theme.node.text }} onClick={() => updateOpen(!open)}>
                    <Settings2 className="size-3.5" />
                    <span className="truncate">{label}</span>
                </Button>
            </span>
            {open && buttonRect && createPortal(
                <div ref={panelRef} data-canvas-no-zoom data-canvas-shortcuts-ignore style={panelStyle(buttonRect, placement, theme, mode)}
                    onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
                    {children(theme)}
                </div>, document.body,
            )}
        </>
    );
}

function panelStyle(buttonRect: DOMRect, placement: SettingsPlacement, theme: Theme, mode: Mode) {
    const width = mode === "image" ? Math.min(520, window.innerWidth - 24) : 356;
    const gap = 8;
    const margin = 12;
    const alignRight = placement?.endsWith("Right");
    const alignCenter = placement === "top" || placement === "bottom";
    const left = alignCenter ? buttonRect.left + buttonRect.width / 2 - width / 2 : alignRight ? buttonRect.right - width : buttonRect.left;
    const topPlacement = placement?.startsWith("top");
    return {
        position: "fixed",
        zIndex: 1200,
        width,
        left: Math.max(margin, Math.min(window.innerWidth - width - margin, left)),
        ...(topPlacement ? { bottom: window.innerHeight - buttonRect.top + gap, maxHeight: mode === "text" ? undefined : Math.max(260, buttonRect.top - margin * 2) } : { top: buttonRect.bottom + gap, maxHeight: mode === "text" ? undefined : Math.max(260, window.innerHeight - buttonRect.bottom - margin * 2) }),
        background: theme.toolbar.panel,
        borderRadius: 18,
        boxShadow: "0 18px 54px rgba(28, 25, 23, 0.16)",
        padding: 18,
        overflowY: mode === "text" ? undefined : "auto",
        color: theme.node.text,
    } as const;
}
