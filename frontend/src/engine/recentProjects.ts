import type { PaperStandard } from "@/types/cad";

export interface RecentProjectEntry {
  path: string;
  name: string;
  paperStandard?: PaperStandard;
  lastOpenedIso: string;
}

const RECENT_KEY = "drawtool.recentProjects.v1";
const SPLASH_PREF_KEY = "drawtool.showSplashOnStartup.v1";
const MAX_RECENT = 12;

export function loadRecentProjects(): RecentProjectEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is RecentProjectEntry =>
        Boolean(x && typeof x.path === "string" && typeof x.name === "string")
    );
  } catch {
    return [];
  }
}

export function recordRecentProject(entry: Omit<RecentProjectEntry, "lastOpenedIso">): RecentProjectEntry[] {
  const list = loadRecentProjects().filter((r) => r.path !== entry.path);
  const next: RecentProjectEntry[] = [
    { ...entry, lastOpenedIso: new Date().toISOString() },
    ...list,
  ].slice(0, MAX_RECENT);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota errors in restricted webviews
  }
  return next;
}

export function removeRecentProject(path: string): RecentProjectEntry[] {
  const next = loadRecentProjects().filter((r) => r.path !== path);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Ignore
  }
  return next;
}

export function clearRecentProjects(): void {
  try {
    localStorage.removeItem(RECENT_KEY);
  } catch {
    // Ignore
  }
}

export function shouldShowSplashOnStartup(): boolean {
  try {
    const val = localStorage.getItem(SPLASH_PREF_KEY);
    if (val === "false") return false;
    return true;
  } catch {
    return true;
  }
}

export function setShowSplashOnStartup(show: boolean): void {
  try {
    localStorage.setItem(SPLASH_PREF_KEY, show ? "true" : "false");
  } catch {
    // Ignore
  }
}
