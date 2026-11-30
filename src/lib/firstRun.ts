import { create } from "zustand";

// What a newcomer still has ahead of them: the welcome scene, then the guided tour.
// Both are remembered on this computer, so each is shown once.
export type FirstRunPhase = "intro" | "tour" | "done";

const INTRO_KEY = "waftmail.firstRun.intro";
const TOUR_KEY = "waftmail.firstRun.tour";

function read(key: string): string | null | undefined {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return undefined;
  }
}

function remember(key: string) {
  try {
    window.localStorage.setItem(key, "1");
  } catch {
    // Best-effort only.
  }
}

function initialPhase(): FirstRunPhase {
  if (typeof window === "undefined") return "done";
  const intro = read(INTRO_KEY);
  const tour = read(TOUR_KEY);
  // Without working storage nothing could be remembered, and the welcome would come back
  // on every launch. Leave it out instead.
  if (intro === undefined || tour === undefined) return "done";
  if (!intro) return "intro";
  return tour ? "done" : "tour";
}

interface FirstRunState {
  phase: FirstRunPhase;
  /** The newcomer chose to enter from the welcome scene. */
  finishIntro: () => void;
  finishTour: () => void;
  /** Shows the tour again on request. */
  replayTour: () => void;
}

export const useFirstRun = create<FirstRunState>((set, get) => ({
  phase: initialPhase(),
  finishIntro: () => {
    remember(INTRO_KEY);
    if (get().phase === "intro") set({ phase: "tour" });
  },
  finishTour: () => {
    remember(TOUR_KEY);
    set({ phase: "done" });
  },
  replayTour: () => set({ phase: "tour" }),
}));

/** Development aid: forget that this computer has seen the welcome. */
export function forgetFirstRun() {
  try {
    window.localStorage.removeItem(INTRO_KEY);
    window.localStorage.removeItem(TOUR_KEY);
  } catch {
    // Best-effort only.
  }
}
