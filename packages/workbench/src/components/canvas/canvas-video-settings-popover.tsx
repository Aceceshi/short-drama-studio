import { CanvasSettingsPopover, type SettingsPlacement } from "./canvas-settings-popover";

import { VideoSettingsPanel, videoModeLabel, videoResolutionLabel, videoSecondsLabel, videoSizeLabel } from "@workbench/components/video-settings-panel";
import type { AiConfig } from "@workbench/stores/use-config-store";

type CanvasVideoSettingsPopoverProps = {
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    buttonClassName?: string;
    placement?: SettingsPlacement;
};

export function CanvasVideoSettingsPopover({ config, onConfigChange, buttonClassName, placement = "topLeft" }: CanvasVideoSettingsPopoverProps) {
    return (
        <CanvasSettingsPopover mode="video" placement={placement} buttonClassName={buttonClassName}
            label={<>{videoResolutionLabel(config.vquality)} · {videoSizeLabel(config.videoSize)} · {videoSecondsLabel(config.videoSeconds)} · {videoModeLabel(config.videoMode)}</>}>
            {theme => (
                <VideoSettingsPanel config={config} onConfigChange={(key, value) => onConfigChange(key, value)} theme={theme} className="space-y-4" />
            )}
        </CanvasSettingsPopover>
    );
}
