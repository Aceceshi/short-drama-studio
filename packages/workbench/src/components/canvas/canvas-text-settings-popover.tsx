import { useState } from "react";
import { CanvasSettingsPopover, type SettingsPlacement } from "./canvas-settings-popover";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";

import { reasoningEffortLabel, TextSettingsPanel } from "@workbench/components/text-settings-panel";
import type { AiConfig } from "@workbench/stores/use-config-store";
import type { ReasoningEffort } from "@infinite-canvas/shared/model-execution";

type CanvasTextSettingsPopoverProps = {
    config: AiConfig;
    onConfigChange: (key: "reasoningEffort", value: ReasoningEffort) => void;
    count?: number;
    onCountChange?: (count: number) => void;
    buttonClassName?: string;
    placement?: SettingsPlacement;
};

export function CanvasTextSettingsPopover({ config, onConfigChange, count, onCountChange, buttonClassName, placement = "topLeft" }: CanvasTextSettingsPopoverProps) {
    return (
        <CanvasSettingsPopover mode="text" placement={placement} buttonClassName={buttonClassName}
            label={<>推理 · {reasoningEffortLabel(config.reasoningEffort)}{onCountChange ? ` · ${`${count} 次`}` : ""}</>}>
            {theme => (
                <TextOptions config={config} onConfigChange={onConfigChange} count={count} onCountChange={onCountChange} theme={theme} />
            )}
        </CanvasSettingsPopover>
    );
}

function TextOptions({ config, onConfigChange, count, onCountChange, theme }: CanvasTextSettingsPopoverProps & {
    theme: React.ComponentProps<typeof TextSettingsPanel>["theme"];
}) {
    const [draftCount, setDraftCount] = useState<string | null>(null);
    return (
        <>
            <TextSettingsPanel config={config} onConfigChange={onConfigChange} theme={theme} />
            {onCountChange ? (
                <div className="mt-4 space-y-2.5">
                    <div className="text-sm font-medium" style={{ color: theme.node.muted }}>生成次数</div>
                    <Input aria-label="生成次数" type="number" className="w-full" min={1} max={15} step={1} value={draftCount ?? count ?? ""}
                        onChange={event => {
                            const input = event.currentTarget;
                            setDraftCount(input.value);
                            if (!input.value) onCountChange(1);
                            else if (input.validity.valid) onCountChange(input.valueAsNumber);
                        }}
                        onBlur={event => {
                            const next = Math.max(1, Math.min(15, Math.round(event.currentTarget.valueAsNumber || 1)));
                            if (next !== count) onCountChange(next);
                            setDraftCount(null);
                        }} />
                </div>
            ) : null}
        </>
    );
}
