// scheduler.js — the "brain" of Slot.
// Only time logic lives here: no buttons, no HTML. That keeps it easy to test.
// Like a Python module full of plain functions.

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WEEKEND_DAYS = ["Sat", "Sun"];

// Gaps shorter than this are too small to use, so we don't list them.
const MIN_GAP_MINUTES = 15;

// "07:15" -> 435 (minutes after midnight). "24:00" -> 1440.
function timeToMinutes(text) {
  const [hours, minutes] = text.split(":").map(Number);
  return hours * 60 + minutes;
}

// 435 -> "07:15"
function minutesToTime(totalMinutes) {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return String(hours).padStart(2, "0") + ":" + String(minutes).padStart(2, "0");
}

// 90 -> "1 h 30 min", 45 -> "45 min", 120 -> "2 h"
function formatDuration(totalMinutes) {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return minutes + " min";
  if (minutes === 0) return hours + " h";
  return hours + " h " + minutes + " min";
}

function isWeekend(day) {
  return WEEKEND_DAYS.includes(day);
}

// The part of the day I'm awake: { start: wake, end: bedtime } in minutes.
function awakeWindow(week, day) {
  const settings = isWeekend(day) ? week.day.weekend : week.day.weekdays;
  return { start: timeToMinutes(settings.wake), end: timeToMinutes(settings.sleep) };
}

// All fixed blocks that happen on this day, sorted by start time.
// `changes` = one-day changes for this date: [{ fixedId, block }], where
// block is null (deleted that day) or the new { title, type, start, end, travel }.
function blocksForDay(week, day, changes = []) {
  const result = [];
  for (const fixed of week.fixed.filter((block) => block.days.includes(day))) {
    const change = changes.find((c) => c.fixedId === fixed.id);
    if (change && change.block === null) continue; // deleted on this day only
    const block = change ? change.block : fixed;
    result.push({
      kind: "block",
      id: fixed.id,
      title: block.title,
      type: block.type,
      travel: Boolean(block.travel), // optional "travel": true = 30 min buffer
      changedToday: Boolean(change),
      start: timeToMinutes(block.start),
      end: timeToMinutes(block.end),
    });
  }
  return result.sort((a, b) => a.start - b.start);
}

// Walk through the day from wake to bedtime. Every stretch not covered
// by a block is a gap. `blocks` must be sorted by start time.
function findGaps(blocks, window) {
  const gaps = [];
  let cursor = window.start; // the first minute that is still free

  for (const block of blocks) {
    const gapEnd = Math.min(block.start, window.end);
    if (gapEnd - cursor >= MIN_GAP_MINUTES) {
      gaps.push({ kind: "gap", start: cursor, end: gapEnd });
    }
    cursor = Math.max(cursor, block.end); // max() handles overlapping blocks
  }

  if (window.end - cursor >= MIN_GAP_MINUTES) {
    gaps.push({ kind: "gap", start: cursor, end: window.end });
  }
  return gaps;
}

// Everything the Week screen needs for one day: blocks and gaps in time order.
// `myBlocks` = blocks I placed myself on this date (type "planned").
// `changes` = one-day changes to fixed blocks on this date (see blocksForDay).
function planForDay(week, day, myBlocks = [], changes = []) {
  const window = awakeWindow(week, day);
  const blocks = blocksForDay(week, day, changes).concat(myBlocks).sort((a, b) => a.start - b.start);
  const gaps = findGaps(blocks, window);
  const items = blocks.concat(gaps).sort((a, b) => a.start - b.start);
  const freeMinutes = gaps.reduce((sum, gap) => sum + (gap.end - gap.start), 0);
  return { day, window, items, freeMinutes };
}

// Where am I in the day right now? `nowMinutes` = minutes after midnight.
// Returns what is happening now, the next block, and the free time still ahead.
function todayStatus(plan, nowMinutes) {
  // If my own block sits inside a fixed one (e.g. in a study block), mine is more specific.
  const mineFirst = (a, b) => (b.type === "planned") - (a.type === "planned");

  const current = plan.items
    .filter((item) => item.start <= nowMinutes && nowMinutes < item.end)
    .sort(mineFirst)[0] || null;
  const next = plan.items
    .filter((item) => item.kind === "block" && item.start > nowMinutes)
    .sort((a, b) => a.start - b.start || mineFirst(a, b))[0] || null;
  const myBlocksLeft = plan.items.filter((item) => item.type === "planned" && item.end > nowMinutes);

  // A gap that has already started only counts from now on.
  const gapsLeft = plan.items
    .filter((item) => item.kind === "gap" && item.end > nowMinutes)
    .map((gap) => ({ ...gap, start: Math.max(gap.start, nowMinutes) }))
    .filter((gap) => gap.end - gap.start >= MIN_GAP_MINUTES);

  const freeMinutesLeft = gapsLeft.reduce((sum, gap) => sum + (gap.end - gap.start), 0);
  return { current, next, gapsLeft, freeMinutesLeft, myBlocksLeft };
}

// ---------- Suggestions ----------
// A "day" here is { offset, dayName, month, plan }:
// offset = days from today, month = 0 (Jan) ... 11 (Dec), plan = planForDay(...).

const BUFFER_MINUTES = 10;
const TRAVEL_BUFFER_MINUTES = 30;
const CANDIDATE_STEP_MINUTES = 30; // try start times every 30 min inside a free stretch
const LATE_EVENING = timeToMinutes("21:00");

// Rough sunrise and sunset for each month (around 40° north). Weather comes in version 2.
const DAYLIGHT_BY_MONTH = [
  ["07:45", "17:20"], ["07:20", "17:55"], ["06:45", "18:25"], ["07:00", "20:00"],
  ["06:25", "20:30"], ["06:05", "20:50"], ["06:15", "20:50"], ["06:40", "20:20"],
  ["07:05", "19:35"], ["07:35", "18:50"], ["07:05", "17:15"], ["07:35", "17:05"],
];

function bufferAround(block) {
  return block.travel ? TRAVEL_BUFFER_MINUTES : BUFFER_MINUTES;
}

function roundUpTo5(minutes) {
  return Math.ceil(minutes / 5) * 5;
}

function blocksOf(plan) {
  return plan.items.filter((item) => item.kind === "block");
}

// Free stretches where a new block may go, keeping 10 min (or 30 with travel)
// away from the blocks on either side.
function usableRanges(plan) {
  const blocks = blocksOf(plan);
  const ranges = [];
  for (const gap of plan.items.filter((item) => item.kind === "gap")) {
    const before = blocks.find((block) => block.end === gap.start);
    const after = blocks.find((block) => block.start === gap.end);
    const start = gap.start + (before ? bufferAround(before) : 0);
    const end = gap.end - (after ? bufferAround(after) : 0);
    if (end > start) ranges.push({ start, end, inStudyBlock: false });
  }
  return ranges;
}

// The parts of my study blocks that nothing has been placed in yet.
function studyBlockRanges(plan) {
  const blocks = blocksOf(plan);
  const placed = blocks.filter((block) => block.type === "planned");
  return blocks
    .filter((block) => block.type === "study")
    .flatMap((study) => {
      const inside = placed.filter((p) => p.start < study.end && p.end > study.start);
      return findGaps(inside, { start: study.start, end: study.end })
        .map((gap) => ({ start: gap.start, end: gap.end, inStudyBlock: true }));
    });
}

// All stretches on one day where this task could go, cut to "not before now"
// and "not after the deadline".
function rangesForDay(task, day, nowMinutes) {
  const { fromDay, toDay, toMinutes } = task.deadline;
  if (day.offset < fromDay || day.offset > toDay) return [];

  const earliest = day.offset === 0 ? roundUpTo5(nowMinutes) : 0;
  const latest = day.offset === toDay ? toMinutes : 24 * 60;
  const study = task.kind === "study" ? studyBlockRanges(day.plan) : [];

  return usableRanges(day.plan).concat(study)
    .map((range) => ({ ...range, start: Math.max(range.start, earliest), end: Math.min(range.end, latest) }))
    .filter((range) => range.end > range.start);
}

// Every possible start time for the task, each with a score and reasons.
function allCandidates(task, days, nowMinutes) {
  const candidates = [];
  for (const day of days) {
    for (const range of rangesForDay(task, day, nowMinutes)) {
      for (let start = roundUpTo5(range.start); start + task.minutes <= range.end; start += CANDIDATE_STEP_MINUTES) {
        const slot = { dayOffset: day.offset, dayName: day.dayName, start, end: start + task.minutes,
          inStudyBlock: range.inStudyBlock, rangeMinutes: range.end - range.start };
        candidates.push({ ...slot, ...scoreSlot(task, day, slot) });
      }
    }
  }
  return candidates;
}

// Higher score = better. Only good things become reasons shown on screen.
function scoreSlot(task, day, slot) {
  let score = 0;
  const reasons = [];
  const hasPractice = blocksOf(day.plan).some((block) => block.type === "sport");

  if (slot.inStudyBlock) {
    score += 50;
    reasons.push("In your study block");
  }

  if (task.kind === "study" && !slot.inStudyBlock && hasPractice && slot.end > LATE_EVENING) {
    score -= 30; // demanding work, late, after practice
  }

  const daysToSpare = task.deadline.toDay - day.offset - (task.deadline.toMinutes === 0 ? 1 : 0);
  if (task.mentionsTest || task.deadline.toDay <= 2) {
    score -= day.offset * 15; // deadline is close: earlier is better
    if (daysToSpare >= 1) reasons.push(`${daysToSpare} day${daysToSpare > 1 ? "s" : ""} before the deadline`);
  } else {
    score -= day.offset * 2;
  }

  if (task.kind === "ride" || task.kind === "run") {
    const [sunrise, sunset] = DAYLIGHT_BY_MONTH[day.month].map(timeToMinutes);
    if (slot.start >= sunrise && slot.end <= sunset) {
      score += 30;
      reasons.push("In daylight");
    } else {
      score -= 25;
    }
    if (isWeekend(day.dayName)) {
      score += 20;
      reasons.push("Weekend");
    }
  }

  score -= slot.start / 1440; // tiny nudge: earlier in the day wins a tie
  if (reasons.length === 0) reasons.push(`Free gap of ${formatDuration(slot.rangeMinutes)}`);
  return { score, reasons };
}

function overlapsWithBuffer(a, b) {
  return a.dayOffset === b.dayOffset && a.start < b.end + BUFFER_MINUTES && b.start < a.end + BUFFER_MINUTES;
}

// Spread over different days only if that day is nearly as good as the best slot.
const SPREAD_SCORE_LIMIT = 40;

// The best 3: first the best slot of different days, then fill up with the next best.
function pickThree(candidates) {
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const picked = [];
  for (const c of sorted) {
    const goodEnough = sorted[0].score - c.score <= SPREAD_SCORE_LIMIT;
    if (picked.length < 3 && goodEnough && !picked.some((p) => p.dayOffset === c.dayOffset)) picked.push(c);
  }
  for (const c of sorted) {
    if (picked.length < 3 && !picked.some((p) => p === c || overlapsWithBuffer(p, c))) picked.push(c);
  }
  return picked.sort((a, b) => a.dayOffset - b.dayOffset || a.start - b.start);
}

function suggestTimes(task, days, nowMinutes) {
  return pickThree(allCandidates(task, days, nowMinutes));
}

// For "See all gaps": every stretch where the task fits, in time order.
function allFittingRanges(task, days, nowMinutes) {
  return days.flatMap((day) =>
    rangesForDay(task, day, nowMinutes)
      .filter((range) => range.end - range.start >= task.minutes)
      .map((range) => ({ ...range, dayOffset: day.offset, dayName: day.dayName }))
  ).sort((a, b) => a.dayOffset - b.dayOffset || a.start - b.start);
}

// For "nothing fits": the longest session that would still fit somewhere (0 if none).
function longestPossible(task, days, nowMinutes) {
  const lengths = days.flatMap((day) => rangesForDay(task, day, nowMinutes).map((r) => r.end - r.start));
  return Math.max(0, ...lengths);
}

// Check an imported file before trusting it. Returns a list of problems
// (empty list = all good), so the screen can show a clear message.
function validateWeek(data) {
  const problems = [];
  const timePattern = /^\d{2}:\d{2}$/;

  if (!data || typeof data !== "object") return ["The file is not a JSON object."];

  for (const part of ["weekdays", "weekend"]) {
    const settings = data.day && data.day[part];
    if (!settings || !timePattern.test(settings.wake) || !timePattern.test(settings.sleep)) {
      problems.push(`"day.${part}" needs "wake" and "sleep" like "07:00".`);
    }
  }

  if (!Array.isArray(data.fixed)) {
    problems.push('"fixed" must be a list of blocks.');
    return problems;
  }

  data.fixed.forEach((block, index) => {
    const name = `Block ${index + 1} (${block.title || "no title"})`;
    if (!block.title) problems.push(`${name}: missing "title".`);
    if (!Array.isArray(block.days) || block.days.some((d) => !DAY_NAMES.includes(d))) {
      problems.push(`${name}: "days" must use Mon, Tue, Wed, Thu, Fri, Sat, Sun.`);
    }
    if (!timePattern.test(block.start) || !timePattern.test(block.end)) {
      problems.push(`${name}: "start" and "end" must look like "17:30".`);
    } else if (timeToMinutes(block.end) <= timeToMinutes(block.start)) {
      problems.push(`${name}: ends before it starts.`);
    }
  });
  return problems;
}
