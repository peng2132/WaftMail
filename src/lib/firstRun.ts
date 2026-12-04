import { create } from "zustand";

// What a newcomer still has ahead of them: the welcome scene, then the guided tour. After
// the welcome the window offers to add a mailbox; the tour starts as soon as the mailbox is
// in front of them again, over their own mail if they added one and over the samples if
// they did not. Both are remembered on this computer, so each is shown once.
export type FirstRunPhase = "intro" | "waiting" | "tour" | "done";

/**
 * Whether the guided tour should start now.
 *
 * It used to wait for the newcomer's own mailbox. Whoever closed the "add a mailbox" dialog
 * was then left with the samples and no guidance at all, on that launch and on every later
 * one, and the tour only appeared once they had removed the samples and signed in. The tour
 * explains the window over sample mail just as well (its last step is signing in), so any
 * mailbox on screen is enough.
 */
export function shouldStartTour(state: {
  phase: FirstRunPhase;
  /** The welcome just ended and the window has not yet offered to add a mailbox. */
  askForAccount: boolean;
  accountsReady: boolean;
  /** Mailboxes on screen, samples included. */
  accountCount: number;
  /** A dialog (adding a mailbox, settings) is open on top of the mailbox. */
  busy: boolean;
}): boolean {
  return (
    state.phase === "waiting" &&
    !state.askForAccount &&
    state.accountsReady &&
    state.accountCount > 0 &&
    !state.busy
  );
}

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
  return tour ? "done" : "waiting";
}

interface FirstRunState {
  phase: FirstRunPhase;
  /** The welcome scene just ended; the window adds a mailbox next if there is none. */
  askForAccount: boolean;
  /** The newcomer chose to enter from the welcome scene. */
  finishIntro: () => void;
  /** The window has acted on `askForAccount`. */
  accountAsked: () => void;
  /** Their first own mailbox is in: time for the tour. */
  startTour: () => void;
  finishTour: () => void;
  /** Shows the tour again on request. */
  replayTour: () => void;
}

export const useFirstRun = create<FirstRunState>((set, get) => ({
  phase: initialPhase(),
  askForAccount: false,
  finishIntro: () => {
    remember(INTRO_KEY);
    if (get().phase === "intro") set({ phase: "waiting", askForAccount: true });
  },
  accountAsked: () => set({ askForAccount: false }),
  startTour: () => {
    if (get().phase === "waiting") set({ phase: "tour" });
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
