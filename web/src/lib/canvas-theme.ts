export type CanvasColorTheme = "light" | "dark";
export type CanvasBackgroundMode = "dots" | "lines" | "blank";

export const canvasThemes = {
    light: {
        canvas: {
            background: "var(--desk-background, #f4f2ed)",
            dot: "rgba(68,64,60,.28)",
            line: "rgba(68,64,60,.12)",
            selectionStroke: "var(--desk-accent, #1c1917)",
            selectionFill: "rgba(28,25,23,.06)",
        },
        node: {
            label: "var(--desk-text, #57534e)",
            fill: "var(--desk-surface, #e7e5df)",
            panel: "var(--desk-panel, #fbfaf7)",
            stroke: "var(--desk-border, #d6d3ca)",
            activeStroke: "var(--desk-accent, #1c1917)",
            placeholder: "var(--desk-muted, #8a8479)",
            text: "var(--desk-text, #292524)",
            muted: "var(--desk-muted, #78716c)",
            faint: "var(--desk-muted, #a8a29e)",
        },
        toolbar: {
            panel: "var(--desk-panel, rgba(251,250,247,.96))",
            border: "var(--desk-border, #d6d3ca)",
            item: "var(--desk-text, #57534e)",
            itemHover: "var(--desk-surface, #e7e5df)",
            activeBg: "var(--desk-surface, #e7e5df)",
            activeText: "var(--desk-text, #292524)",
        },
    },
    dark: {
        canvas: {
            background: "var(--desk-background, #181715)",
            dot: "rgba(245,245,244,.24)",
            line: "rgba(245,245,244,.10)",
            selectionStroke: "var(--desk-accent, #fafaf9)",
            selectionFill: "rgba(250,250,249,.10)",
        },
        node: {
            label: "var(--desk-text, #d6d3d1)",
            fill: "var(--desk-surface, #292524)",
            panel: "var(--desk-panel, #1f1d1a)",
            stroke: "var(--desk-border, #44403c)",
            activeStroke: "var(--desk-accent, #fafaf9)",
            placeholder: "var(--desk-muted, #a8a29e)",
            text: "var(--desk-text, #f5f5f4)",
            muted: "var(--desk-muted, #d6d3d1)",
            faint: "var(--desk-muted, #78716c)",
        },
        toolbar: {
            panel: "var(--desk-panel, rgba(31,29,26,.96))",
            border: "var(--desk-border, #44403c)",
            item: "var(--desk-text, #d6d3d1)",
            itemHover: "var(--desk-surface, #292524)",
            activeBg: "var(--desk-surface, #3a3631)",
            activeText: "var(--desk-text, #f5f5f4)",
        },
    },
} as const;

export type CanvasTheme = (typeof canvasThemes)[CanvasColorTheme];
