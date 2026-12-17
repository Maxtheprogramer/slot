// parser.js — turns a sentence like "study physics 1h before Friday" into a task.
// Simple rules (regular expressions), no AI service. No screen code here.
// Needs DAY_NAMES from scheduler.js, so load scheduler.js first.

// A regular expression ("regex") is a text pattern, like Python's `re` module.
// \b = word edge, \d+ = one or more digits, ? = optional, | = or.

const NUMBER_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4 };

const DAY_WORDS = {
  mon: 0, monday: 0,
  tue: 1, tues: 1, tuesday: 1,
  wed: 2, wednesday: 2,
  thu: 3, thur: 3, thurs: 3, thursday: 3,
  fri: 4, friday: 4,
  sat: 5, saturday: 5,
  sun: 6, sunday: 6,
};

// ---------- Length ----------

// Each rule: a pattern and a function that turns the match into minutes.
const LENGTH_RULES = [
  { pattern: /\bhalf (an )?hour\b/, minutes: () => 30 },
  { pattern: /\ban hour and a half\b/, minutes: () => 90 },
  { pattern: /\b(\d+)h(\d{1,2})\b/, minutes: (m) => Number(m[1]) * 60 + Number(m[2]) }, // 1h30
  {
    // "1h", "1.5 hours", "an hour", "2 hours 15 min"
    pattern: /\b(\d+(?:[.,]\d+)?|an?|one|two|three|four) ?(?:h|hr|hrs|hour|hours)\b(?: (?:and )?(\d+) ?(?:m|min|mins|minutes?)\b)?/,
    minutes: (m) => hoursFromWord(m[1]) * 60 + Number(m[2] || 0),
  },
  { pattern: /\b(\d+) ?(?:m|min|mins|minutes?)\b/, minutes: (m) => Number(m[1]) }, // 45 min
];

function hoursFromWord(word) {
  if (word in NUMBER_WORDS) return NUMBER_WORDS[word];
  return Number(word.replace(",", "."));
}

// Returns { minutes, matchedText } or null if no length was found.
function findLength(text) {
  for (const rule of LENGTH_RULES) {
    const match = text.match(rule.pattern);
    if (match) return { minutes: Math.round(rule.minutes(match)), matchedText: match[0] };
  }
  return null;
}

// ---------- Deadline ----------

// A deadline says which days the task may go on:
//   fromDay / toDay = days from today (0 = today, 1 = tomorrow ...)
//   toMinutes = the latest minute on toDay (0 means "before that day starts")
//   label = short text for the screen, e.g. "before Fri"
function makeDeadline(fromDay, toDay, toMinutes, label) {
  return { fromDay, toDay, toMinutes, label };
}

function shortDayName(dayIndex) {
  return DAY_NAMES[dayIndex];
}

// Days from today until that weekday: today Thu (3), target Sat (5) -> 2.
function daysUntil(targetIndex, todayIndex) {
  return (targetIndex - todayIndex + 7) % 7;
}

const DEADLINE_PATTERN = new RegExp(
  "\\b(?:(before|by|until|till|on) )?(today|tonight|tomorrow|tmrw|this weekend|the weekend|weekend|" +
    Object.keys(DAY_WORDS).join("|") + ")\\b"
);

// Returns { deadline, choices, matchedText } or null.
// `choices` is set instead of `deadline` when the sentence is unclear.
function findDeadline(text, todayIndex) {
  const match = text.match(DEADLINE_PATTERN);
  if (!match) return null;

  const word = match[1] === "until" || match[1] === "till" ? "by" : match[1] || "on";
  const when = match[2];
  const result = { deadline: null, choices: null, matchedText: match[0] };

  if (when === "today" || when === "tonight") {
    result.deadline = makeDeadline(0, 0, 1440, when);
  } else if (when === "tomorrow" || when === "tmrw") {
    result.deadline = word === "before"
      ? makeDeadline(0, 0, 1440, "by today")
      : makeDeadline(word === "on" ? 1 : 0, 1, 1440, word === "on" ? "tomorrow" : "by tomorrow");
  } else if (when.includes("weekend")) {
    result.deadline = weekendDeadline(todayIndex);
  } else {
    const target = DAY_WORDS[when];
    const offset = daysUntil(target, todayIndex);
    const name = shortDayName(target);
    if (word === "before") {
      const days = offset === 0 ? 7 : offset; // "before Thu" on a Thursday = next week
      result.deadline = makeDeadline(0, days, 0, `before ${days >= 7 ? "next " : ""}${name}`);
    } else if (offset === 0) {
      // "by Thu" said on a Thursday: today or next week? Ask.
      const from = (days) => (word === "on" ? days : 0);
      result.choices = [
        { label: "Today", value: makeDeadline(0, 0, 1440, word === "on" ? "today" : "by today") },
        { label: `Next ${name}`, value: makeDeadline(from(7), 7, 1440, `${word} next ${name}`) },
      ];
    } else {
      result.deadline = makeDeadline(word === "on" ? offset : 0, offset, 1440, `${word} ${name}`);
    }
  }
  return result;
}

function weekendDeadline(todayIndex) {
  if (todayIndex === 6) return makeDeadline(0, 0, 1440, "this weekend"); // already Sunday
  return makeDeadline(daysUntil(5, todayIndex), daysUntil(6, todayIndex), 1440, "this weekend");
}

// Buttons to show when the sentence had no deadline at all.
function defaultDeadlineChoices(todayIndex) {
  const toSunday = daysUntil(6, todayIndex);
  return [
    { label: "Today", value: makeDeadline(0, 0, 1440, "by today") },
    { label: "Tomorrow", value: makeDeadline(0, 1, 1440, "by tomorrow") },
    { label: "This week", value: makeDeadline(0, toSunday, 1440, "by Sun") },
    { label: "No rush", value: makeDeadline(0, 6, 1440, "within a week") },
  ];
}

const LENGTH_CHOICES = [
  { label: "30 min", value: 30 },
  { label: "1 h", value: 60 },
  { label: "1 h 30", value: 90 },
  { label: "2 h", value: 120 },
];

// ---------- Activity ----------

const FILLER_START = /^(?:(?:i )?(?:need|have|want|got) to |(?:to|do|go) )+/;
const FILLER_END = /(?: (?:for|in|at|the|a|this|next|and|from))+$/;

// What is left after taking out the length and deadline is the activity.
function cleanActivity(text, partsToRemove) {
  let rest = text;
  for (const part of partsToRemove) rest = rest.replace(part, " ");
  rest = rest.replace(/[,.!?]/g, " ").replace(/\s+/g, " ").trim();
  rest = rest.replace(FILLER_START, "").replace(FILLER_END, "").trim();
  return rest ? rest[0].toUpperCase() + rest.slice(1) : "";
}

// The kind decides scoring later: study goes into study blocks, rides and runs want daylight.
function guessKind(activity) {
  const words = activity.toLowerCase();
  if (/\b(run|running|jog|jogging)\b/.test(words)) return "run";
  if (/\b(ride|riding|bike|biking|cycle|cycling)\b/.test(words)) return "ride";
  if (/\b(study|studying|revise|revising|revision|homework|hw|exam|test|quiz|essay|read|reading|physics|chemistry|biology|maths?|history|english|spanish|literature|geography)\b/.test(words)) {
    return "study";
  }
  return "other";
}

// ---------- Putting it together ----------

// todayIndex: 0 = Monday ... 6 = Sunday.
function parseTask(sentence, todayIndex) {
  const text = sentence.toLowerCase().replace(/\s+/g, " ").trim();
  const length = findLength(text);
  const deadlineInfo = findDeadline(text, todayIndex);

  const removed = [length && length.matchedText, deadlineInfo && deadlineInfo.matchedText].filter(Boolean);
  const activity = cleanActivity(text, removed);

  return {
    activity,
    kind: guessKind(activity),
    mentionsTest: /\b(test|exam|quiz)\b/.test(text),
    minutes: length ? length.minutes : null,
    deadline: deadlineInfo ? deadlineInfo.deadline : null,
    deadlineChoices: deadlineInfo ? deadlineInfo.choices : null,
  };
}

// What should we still ask? Returns one question at a time, or null when the task is complete.
function nextQuestion(task, todayIndex) {
  if (task.minutes === null || task.minutes <= 0) {
    return { field: "minutes", text: "How long will it take?", choices: LENGTH_CHOICES };
  }
  if (task.deadline === null) {
    return {
      field: "deadline",
      text: task.deadlineChoices ? "Today or next week?" : "By when?",
      choices: task.deadlineChoices || defaultDeadlineChoices(todayIndex),
    };
  }
  return null;
}
