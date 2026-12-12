import { CanvasSettingsPopover, type SettingsPlacement } from "./canvas-settings-popover";

import { ImageSettingsPanel, imageQualityLabel, imageSizeLabel } from "@workbench/components/image-settings-panel";
import type { AiConfig } from "@workbench/stores/use-config-store";

type CanvasImageSettingsPopoverProps = {
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    onMissingConfig?: () => void;
    onOpenChange?: (open: boolean) => void;
    buttonClassName?: string;
    getPopupContainer?: (triggerNode: HTMLElement) => HTMLElement;
    fixedRatio?: string;
    placement?: SettingsPlacement;
    autoAdjustOverflow?: boolean;
};

export function CanvasImageSettingsPopover({ config, onConfigChange, onOpenChange, buttonClassName, fixedRatio, placement = "topLeft" }: CanvasImageSettingsPopoverProps) {
    const quality = config.quality || "auto";
    const count = Math.max(1, Math.min(15, Math.floor(Math.abs(Number(config.count)) || 1)));
    const activeSize = config.size || "auto";
    return (
        <CanvasSettingsPopover mode="image" placement={placement} buttonClassName={buttonClassName} onOpenChange={onOpenChange}
            label={<>{imageQualityLabel(quality)} · {imageSizeLabel(activeSize)}{fixedRatio ? "" : ` · ${count} 张`}</>}>
            {theme => (
                <ImageSettingsPanel config={config} fixedRatio={fixedRatio} onConfigChange={(key, value) => onConfigChange(key, value)} theme={theme} className="space-y-4" />
            )}
        </CanvasSettingsPopover>
    );
}
