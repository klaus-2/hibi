import type { FsrsCardState, FsrsRating, StudyDeckStats, StudyFlashcard } from "./studyTypes";

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

// FSRS-5 default parameter vector (w[0..18])
const W = [
  0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575,
  0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621,
] as const;

const FSRS_FACTOR = 19 / 81;
const FSRS_DECAY = -0.5;
const REQUESTED_RETENTION = 0.9;
const MAX_INTERVAL_DAYS = 3650;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function createInitialFsrsState(now = Date.now()): FsrsCardState {
  return {
    status: "new",
    dueAt: now,
    stability: 0,
    difficulty: 5.0,
    elapsedDays: 0,
    scheduledDays: 0,
    reps: 0,
    lapses: 0,
    lastReviewAt: null,
  };
}

export function computeRetrievability(elapsedDays: number, stability: number): number {
  if (stability <= 0) return 0;
  if (elapsedDays <= 0) return 1;
  return Math.pow(1 + (FSRS_FACTOR * elapsedDays) / stability, FSRS_DECAY);
}

function nextIntervalDays(stability: number): number {
  const raw = (stability / FSRS_FACTOR) * (Math.pow(REQUESTED_RETENTION, 1 / FSRS_DECAY) - 1);
  return clamp(Math.round(raw), 1, MAX_INTERVAL_DAYS);
}

function initDifficulty(rating: FsrsRating): number {
  return clamp(W[4] - Math.exp(W[5] * (rating - 1)) + 1, 1, 10);
}

function nextDifficulty(currentD: number, rating: FsrsRating): number {
  const delta = -W[6] * (rating - 3);
  const damped = currentD + delta * ((10 - currentD) / 9);
  const meanReverted = W[7] * initDifficulty(4) + (1 - W[7]) * damped;
  return clamp(meanReverted, 1, 10);
}

function nextRecallStability(
  difficulty: number,
  stability: number,
  retrievability: number,
  rating: FsrsRating
): number {
  const hardPenalty = rating === 2 ? W[15] : 1;
  const easyBonus = rating === 4 ? W[16] : 1;
  const gain =
    Math.exp(W[8]) *
    (11 - difficulty) *
    Math.pow(Math.max(0.1, stability), -W[9]) *
    (Math.exp((1 - retrievability) * W[10]) - 1) *
    hardPenalty *
    easyBonus;
  return Math.max(0.1, stability * (1 + gain));
}

function nextForgetStability(
  difficulty: number,
  stability: number,
  retrievability: number
): number {
  const next =
    W[11] *
    Math.pow(difficulty, -W[12]) *
    (Math.pow(stability + 1, W[13]) - 1) *
    Math.exp((1 - retrievability) * W[14]);
  return Math.max(0.1, Math.min(stability, next));
}

export function reviewFsrsCard(
  state: FsrsCardState,
  rating: FsrsRating,
  now = Date.now()
): FsrsCardState {
  const elapsedDays =
    state.lastReviewAt !== null ? Math.max(0, (now - state.lastReviewAt) / DAY_MS) : 0;

  if (state.status === "new" || state.reps === 0) {
    const initialS = Math.max(0.1, W[rating - 1]);
    const initialD = initDifficulty(rating);
    if (rating === 1) {
      return {
        status: "learning",
        dueAt: now + 10 * MINUTE_MS,
        stability: initialS,
        difficulty: initialD,
        elapsedDays: 0,
        scheduledDays: 0,
        reps: 1,
        lapses: state.lapses + 1,
        lastReviewAt: now,
      };
    }
    if (rating === 2) {
      return {
        status: "learning",
        dueAt: now + 12 * 60 * MINUTE_MS,
        stability: initialS,
        difficulty: initialD,
        elapsedDays: 0,
        scheduledDays: 0.5,
        reps: 1,
        lapses: state.lapses,
        lastReviewAt: now,
      };
    }
    const days = nextIntervalDays(initialS);
    return {
      status: "review",
      dueAt: now + days * DAY_MS,
      stability: initialS,
      difficulty: initialD,
      elapsedDays: 0,
      scheduledDays: days,
      reps: 1,
      lapses: state.lapses,
      lastReviewAt: now,
    };
  }

  const retrievability = computeRetrievability(elapsedDays, Math.max(0.1, state.stability));
  const nextD = nextDifficulty(state.difficulty, rating);

  if (rating === 1) {
    const nextS = nextForgetStability(nextD, Math.max(0.1, state.stability), retrievability);
    return {
      status: "relearning",
      dueAt: now + 10 * MINUTE_MS,
      stability: nextS,
      difficulty: nextD,
      elapsedDays,
      scheduledDays: 0,
      reps: state.reps + 1,
      lapses: state.lapses + 1,
      lastReviewAt: now,
    };
  }

  const nextS = nextRecallStability(nextD, Math.max(0.1, state.stability), retrievability, rating);
  let days = nextIntervalDays(nextS);
  if (rating === 2) {
    days = Math.max(1, Math.min(days, Math.max(1, Math.round(state.scheduledDays * 1.2))));
  } else if (rating === 4) {
    days = Math.max(days, Math.round(Math.max(1, state.scheduledDays) * 1.5) + 1);
  }

  return {
    status: "review",
    dueAt: now + days * DAY_MS,
    stability: nextS,
    difficulty: nextD,
    elapsedDays,
    scheduledDays: days,
    reps: state.reps + 1,
    lapses: state.lapses,
    lastReviewAt: now,
  };
}

export interface RatingIntervalPreview {
  rating: FsrsRating;
  intervalMs: number;
  label: string;
}

export function formatIntervalCompact(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE_MS));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(ms / DAY_MS);
  if (days < 30) return `${days}d`;
  const months = Math.round(days / 30);
  if (months < 12) return `${months}mo`;
  const years = (days / 365).toFixed(1).replace(/\.0$/, "");
  return `${years}y`;
}

export function previewFsrsIntervals(
  state: FsrsCardState,
  now = Date.now()
): Record<FsrsRating, RatingIntervalPreview> {
  const ratings: FsrsRating[] = [1, 2, 3, 4];
  const result = {} as Record<FsrsRating, RatingIntervalPreview>;
  for (const r of ratings) {
    const next = reviewFsrsCard(state, r, now);
    const ms = Math.max(MINUTE_MS, next.dueAt - now);
    result[r] = {
      rating: r,
      intervalMs: ms,
      label: formatIntervalCompact(ms),
    };
  }
  return result;
}

export function isCardDue(card: StudyFlashcard, now = Date.now()): boolean {
  return card.fsrs.dueAt <= now;
}

export function sortReviewQueue(cards: StudyFlashcard[], now = Date.now()): StudyFlashcard[] {
  return cards
    .filter((c) => isCardDue(c, now))
    .slice()
    .sort((a, b) => {
      // Learning/relearning cards come first, then overdue review cards, then new cards
      const rank = (c: StudyFlashcard) => {
        if (c.fsrs.status === "relearning" || c.fsrs.status === "learning") return 0;
        if (c.fsrs.status === "review") return 1;
        return 2;
      };
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra - rb;
      return a.fsrs.dueAt - b.fsrs.dueAt;
    });
}

export function computeStudyStats(cards: StudyFlashcard[], now = Date.now()): StudyDeckStats {
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  const dayStartMs = startOfDay.getTime();

  let dueNow = 0;
  let newCount = 0;
  let learningCount = 0;
  let masteredCount = 0;
  let syncedCount = 0;
  let reviewedToday = 0;
  let retentionSum = 0;
  let retentionSamples = 0;

  for (const card of cards) {
    if (card.fsrs.dueAt <= now) dueNow += 1;
    if (card.fsrs.status === "new") {
      newCount += 1;
    } else if (card.fsrs.status === "learning" || card.fsrs.status === "relearning") {
      learningCount += 1;
    } else if (card.fsrs.scheduledDays >= 7) {
      masteredCount += 1;
    } else {
      learningCount += 1;
    }

    if (card.ankiNoteId !== null) syncedCount += 1;
    if (card.fsrs.lastReviewAt !== null && card.fsrs.lastReviewAt >= dayStartMs) {
      reviewedToday += 1;
    }
    if (card.fsrs.stability > 0 && card.fsrs.lastReviewAt !== null) {
      const elapsed = Math.max(0, (now - card.fsrs.lastReviewAt) / DAY_MS);
      retentionSum += computeRetrievability(elapsed, card.fsrs.stability);
      retentionSamples += 1;
    }
  }

  return {
    total: cards.length,
    dueNow,
    newCount,
    learningCount,
    masteredCount,
    syncedCount,
    averageRetention:
      retentionSamples > 0 ? Math.round((retentionSum / retentionSamples) * 100) : 100,
    reviewedToday,
  };
}
