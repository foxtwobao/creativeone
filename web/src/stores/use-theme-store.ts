import { workbenchPalette } from "@/lib/workbench-palettes";
import { create } from "zustand";
import { persist } from "zustand/middleware";

export type ThemeName = "light" | "dark";
export type ThemeMode = ThemeName | "system";

const resolveTheme = (mode: ThemeMode): ThemeName => mode === "system"
    ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
    : mode;

type ThemeStore = {
    theme: ThemeName;
    mode: ThemeMode;
    palette?: string;
    setTheme: (mode: ThemeMode, palette?: string) => void;
};

export const useThemeStore = create<ThemeStore>()(
    persist(
        (set) => ({
            theme: resolveTheme("system"),
            mode: "system",
            setTheme: (mode, palette) => set({ mode, theme: resolveTheme(mode), palette }),
        }),
        {
            name: "infinite-canvas:theme_store",
            partialize: ({ mode, palette }) => ({ mode, palette }),
            merge: (persisted, current) => {
                const saved = (persisted as { mode?: ThemeMode } | undefined)?.mode;
                const mode = saved === "light" || saved === "dark" ? saved : "system";
                const palette = workbenchPalette((persisted as { palette?: string })?.palette);
                return { ...current, mode, theme: resolveTheme(mode), palette: palette?.mode === mode ? palette.id : undefined };
            },
        },
    ),
);
