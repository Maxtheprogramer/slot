// app.js — screen code: reads saved data, draws the screens, handles taps.
// All time maths is in scheduler.js, all sentence rules in parser.js.

const WEEK_KEY = "slot.week";       // my fixed week (imported)
const PLANNED_KEY = "slot.planned"; // blocks I placed myself, each on a real date
const CHANGES_KEY = "slot.changes"; // one-day changes to fixed blocks

// For testing you can pretend it's another moment: index.html?day=Mon&time=17:10
const testClock = new URLSearchParams(location.search);

let currentScreen = "today";
let selectedOffset = 0;   // Week screen: 0 = today, 1 = tomorrow ... 6
let pendingTask = null;   // the task being added right now (not saved yet)
let showAllGaps = false;  // "See all gaps" open or closed

// ---------- Dates and time ----------

// JavaScript's getDay() says Sunday = 0, Monday = 1 ... so we convert.
function dayNameOf(date) {
  return DAY_NAMES[(date.getDay() + 6) % 7];
}

function todayDate() {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  // Test mode: move forward to the next date with the pretend weekday.
  while (testClock.get("day") && dayNameOf(date) !== testClock.get("day")) date.setDate(date.getDate() + 1);
  return date;
}

function todayName() {
  return dayNameOf(todayDate());
}

function todayIndex() {
  return DAY_NAMES.indexOf(todayName());
}

function addDays(date, days) {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

// A date as text for saving, e.g. "2026-12-18".
function dateKey(date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

// "Today", "Tomorrow" or e.g. "Sat 19"
function dayLabel(offset) {
  if (offset === 0) return "Today";
  if (offset === 1) return "Tomorrow";
  const date = addDays(todayDate(), offset);
  return `${dayNameOf(date)} ${date.getDate()}`;
}

// Minutes after midnight right now, e.g. 17:10 -> 1030.
function nowMinutes() {
  if (testClock.get("time")) return timeToMinutes(testClock.get("time"));
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes();
}

// ---------- Saved data ----------

// localStorage is a small key -> text store kept on the phone,
// like a Python dict that survives closing the app.
// A simple unique id, e.g. "mj3k9x2a7f"
function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function loadWeek() {
  const text = localStorage.getItem(WEEK_KEY);
  if (!text) return null;
  const week = JSON.parse(text);
  // Every fixed block needs an id so a one-day change knows which block it is about.
  if (week.fixed.some((block) => !block.id)) {
    week.fixed.forEach((block) => { block.id = block.id || newId(); });
    saveWeek(week);
  }
  return week;
}

function saveWeek(week) {
  localStorage.setItem(WEEK_KEY, JSON.stringify(week));
}

function loadPlanned() {
  return JSON.parse(localStorage.getItem(PLANNED_KEY) || "[]");
}

function savePlanned(list) {
  localStorage.setItem(PLANNED_KEY, JSON.stringify(list));
}

function loadChanges() {
  return JSON.parse(localStorage.getItem(CHANGES_KEY) || "[]");
}

function saveChanges(list) {
  localStorage.setItem(CHANGES_KEY, JSON.stringify(list));
}

// My own blocks on one date, in the shape scheduler.js expects.
function plannedOn(date) {
  const key = dateKey(date);
  return loadPlanned()
    .filter((p) => p.date === key)
    .map((p) => ({ kind: "block", type: "planned", id: p.id, title: p.title, start: p.start, end: p.end }));
}

function changesOn(date) {
  const key = dateKey(date);
  return loadChanges().filter((c) => c.date === key);
}

// Everything about one day: which date, which weekday, and its plan.
function dayInfo(week, offset) {
  const date = addDays(todayDate(), offset);
  const dayName = dayNameOf(date);
  const plan = planForDay(week, dayName, plannedOn(date), changesOn(date));
  return { offset, date, dayName, month: date.getMonth(), plan };
}

function showMessage(text, isError) {
  const box = document.getElementById("message");
  box.textContent = text;
  box.classList.toggle("error", Boolean(isError));
  box.hidden = !text;
}

// ---------- Import and backup ----------

// Accepts either my-week.json or a backup made with "Export".
async function importFile(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch (error) {
    showMessage("Could not import: this file is not valid JSON.", true);
    return;
  }

  const isBackup = data.app === "slot" && data.week;
  const week = isBackup ? data.week : data;
  const problems = validateWeek(week);
  if (problems.length > 0) {
    showMessage("Could not import: " + problems.join(" "), true);
    return;
  }

  saveWeek(week);
  if (isBackup) {
    savePlanned(data.planned || []);
    saveChanges(data.changes || []);
    showMessage(`Restored backup: ${week.fixed.length} fixed blocks, ${(data.planned || []).length} of my own.`, false);
  } else {
    showMessage(`Imported ${week.fixed.length} fixed blocks.`, false);
  }
  render();
}

// Everything in one file. On iPhone it lands in Files › Downloads.
function exportBackup() {
  const backup = {
    app: "slot",
    version: 1,
    exported: new Date().toISOString(),
    week: loadWeek(),
    planned: loadPlanned(),
    changes: loadChanges(),
  };
  const file = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = `slot-backup-${dateKey(new Date())}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  showMessage("Backup saved. Keep it somewhere safe, like iCloud Drive.", false);
}

function setUpImportButtons() {
  for (const id of ["import-file", "import-file-empty"]) {
    const input = document.getElementById(id);
    input.addEventListener("change", () => {
      if (input.files[0]) importFile(input.files[0]);
      input.value = ""; // lets you import the same file again
    });
  }
}

// ---------- Drawing helpers ----------

// Build an element: el("li", "gap", "Free") -> <li class="gap">Free</li>
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className, text, onTap) {
  const node = el("button", className, text);
  node.addEventListener("click", onTap);
  return node;
}

function timeRange(item) {
  return minutesToTime(item.start) + "–" + minutesToTime(item.end);
}

// A block row. With `day`, tapping it opens the editor.
function blockRow(block, day) {
  const row = el("li", "row block type-" + block.type + (block.changedToday ? " changed" : ""));
  row.append(
    el("span", "time", timeRange(block)),
    el("span", "title", block.title),
    el("span", "length", formatDuration(block.end - block.start))
  );
  if (day) makeTappable(row, () => openEditor(block, day));
  return row;
}

// A gap row. With `day`, tapping it adds a new block in that gap.
function gapRow(gap, day) {
  const row = el("li", "row gap");
  row.append(
    el("span", "time", timeRange(gap)),
    el("span", "title", "Free"),
    el("span", "length", formatDuration(gap.end - gap.start))
  );
  if (day) makeTappable(row, () => openNewBlock(day, gap.start, Math.min(gap.end, gap.start + 60)));
  return row;
}

function makeTappable(row, onTap) {
  row.classList.add("tappable");
  row.addEventListener("click", onTap);
}

// ---------- Week screen (the next 7 days, starting today) ----------

// 270 -> "4.5h" (short, fits under the day name)
function hoursLabel(minutes) {
  return Math.round((minutes / 60) * 10) / 10 + "h";
}

function renderDayPicker(week) {
  const picker = document.getElementById("day-picker");
  picker.replaceChildren();
  for (let offset = 0; offset < 7; offset++) {
    const day = dayInfo(week, offset);
    const pill = button("day-pill", undefined, () => {
      selectedOffset = offset;
      render();
    });
    pill.classList.toggle("selected", offset === selectedOffset);
    pill.classList.toggle("today", offset === 0);
    pill.append(el("span", "day-name", day.dayName), el("span", "day-free", hoursLabel(day.plan.freeMinutes)));
    picker.append(pill);
  }
}

function renderTimeline(week) {
  const day = dayInfo(week, selectedOffset);
  const list = document.getElementById("day-timeline");
  list.replaceChildren();

  list.append(el("li", "edge", `${dayLabel(selectedOffset)} · wake ${minutesToTime(day.plan.window.start)}`));
  for (const item of day.plan.items) {
    list.append(item.kind === "gap" ? gapRow(item, day) : blockRow(item, day));
  }
  list.append(el("li", "edge", `Bed ${minutesToTime(day.plan.window.end)}`));
  list.append(el("li", "day-total", `${formatDuration(day.plan.freeMinutes)} free on ${day.dayName}`));

  const add = el("li", "add-row");
  add.append(button("link-button", "+ Add a block", () => openNewBlock(day, 18 * 60, 19 * 60)));
  list.append(add);
}

// ---------- Today screen ----------

function renderToday(week) {
  const now = nowMinutes();
  const today = dayInfo(week, 0);
  const plan = today.plan;
  const status = todayStatus(plan, now);

  document.getElementById("today-date").textContent = todayDate().toLocaleDateString("en-GB", {
    weekday: "long", day: "numeric", month: "long",
  });
  fillCard("now-card", "Now", nowCardContent(plan, status, now));
  fillCard("next-card", "Next", nextCardContent(status, now));

  document.getElementById("plans-title").hidden = status.myBlocksLeft.length === 0;
  document.getElementById("plans-left").replaceChildren(...status.myBlocksLeft.map((b) => blockRow(b, today)));

  document.getElementById("free-left-title").textContent =
    status.freeMinutesLeft > 0 ? `Free time left · ${formatDuration(status.freeMinutesLeft)}` : "No free time left today";
  document.getElementById("gaps-left").replaceChildren(...status.gapsLeft.map((g) => gapRow(g, today)));
}

// Returns { title, detail, kind } for the "Now" card.
function nowCardContent(plan, status, now) {
  if (now < plan.window.start) {
    return { title: "Not up yet", detail: `Day starts at ${minutesToTime(plan.window.start)}`, kind: "quiet" };
  }
  if (now >= plan.window.end) {
    return { title: "Day is done", detail: "Past bedtime — sleep well", kind: "quiet" };
  }
  if (!status.current) {
    return { title: "Short break", detail: "Between blocks", kind: "quiet" };
  }
  const item = status.current;
  const left = formatDuration(item.end - now) + " left";
  if (item.kind === "gap") {
    return { title: "Free", detail: `Until ${minutesToTime(item.end)} · ${left}`, kind: "gap" };
  }
  return { title: item.title, detail: `${timeRange(item)} · ${left}`, kind: "type-" + item.type };
}

function nextCardContent(status, now) {
  if (!status.next) return { title: "Nothing else today", detail: "", kind: "quiet" };
  const next = status.next;
  return {
    title: next.title,
    detail: `${minutesToTime(next.start)} · in ${formatDuration(next.start - now)}`,
    kind: "type-" + next.type,
  };
}

function fillCard(id, label, content) {
  const card = document.getElementById(id);
  card.className = "status-card " + content.kind;
  card.replaceChildren(
    el("span", "card-label", label),
    el("span", "card-title", content.title),
    el("span", "card-detail", content.detail)
  );
}

// ---------- Add by sentence ----------

function setUpAddForm() {
  const form = document.getElementById("add-form");
  const input = document.getElementById("add-input");
  form.addEventListener("submit", (event) => {
    event.preventDefault(); // stop the browser from reloading the page
    const sentence = input.value.trim();
    if (!sentence) return;
    pendingTask = parseTask(sentence, todayIndex());
    showAllGaps = false;
    if (pendingTask.activity) {
      input.value = "";
      input.blur(); // closes the iPhone keyboard
    }
    renderTaskCard();
  });
}

function updateTask(changes) {
  Object.assign(pendingTask, changes); // like dict.update() in Python
  showAllGaps = false;
  renderTaskCard();
}

function cancelTask() {
  pendingTask = null;
  renderTaskCard();
}

function renderTaskCard() {
  const card = document.getElementById("task-card");
  card.hidden = !pendingTask;
  if (!pendingTask) return;

  if (!pendingTask.activity) {
    card.replaceChildren(el("p", "task-hint", "What do you need to do? Try: study physics 1h before Friday"), closeButton());
    return;
  }

  const question = nextQuestion(pendingTask, todayIndex());
  card.replaceChildren(
    el("span", "task-title", taskTitle(pendingTask)),
    taskChips(pendingTask),
    question ? questionBox(question) : suggestionBox(loadWeek(), pendingTask),
    closeButton()
  );
}

// "Study physics", or "Study physics (1/2)" when split in two.
function taskTitle(task) {
  return task.partsTotal ? `${task.activity} (${task.partNumber}/${task.partsTotal})` : task.activity;
}

function taskChips(task) {
  const chips = el("div", "chips");
  chips.append(
    el("span", task.minutes ? "chip" : "chip missing", task.minutes ? formatDuration(task.minutes) : "how long?"),
    el("span", task.deadline ? "chip" : "chip missing", task.deadline ? task.deadline.label : "by when?")
  );
  if (task.kind !== "other") chips.append(el("span", "chip kind", task.kind));
  return chips;
}

function questionBox(question) {
  const buttons = el("div", "choice-row");
  for (const choice of question.choices) {
    buttons.append(button("choice", choice.label, () => updateTask({ [question.field]: choice.value })));
  }
  const box = el("div", "question");
  box.append(el("p", "question-text", question.text), buttons);
  return box;
}

function closeButton() {
  const close = button("close", "×", cancelTask);
  close.setAttribute("aria-label", "Cancel");
  return close;
}

// ---------- Three suggestions ----------

// The days the task may go on, from the deadline.
function daysForTask(week, task) {
  const days = [];
  for (let offset = task.deadline.fromDay; offset <= task.deadline.toDay; offset++) days.push(dayInfo(week, offset));
  return days;
}

function suggestionBox(week, task) {
  const days = daysForTask(week, task);
  const now = nowMinutes();
  const picks = suggestTimes(task, days, now);
  if (picks.length === 0) return nothingFitsBox(task, days, now);

  const box = el("div", "suggestions");
  box.append(el("p", "question-text", "Pick a time"));
  for (const pick of picks) box.append(suggestionButton(task, pick));

  box.append(button("link-button", showAllGaps ? "Hide all gaps" : "See all gaps", () => {
    showAllGaps = !showAllGaps;
    renderTaskCard();
  }));
  if (showAllGaps) box.append(allGapsList(task, days, now));
  return box;
}

function suggestionButton(task, pick) {
  const option = button("suggestion", undefined, () => placeTask(task, pick.dayOffset, pick.start));
  option.append(
    el("span", "suggestion-time", `${dayLabel(pick.dayOffset)} · ${timeRange(pick)}`),
    el("span", "suggestion-reason", pick.reasons.slice(0, 2).join(" · "))
  );
  return option;
}

// Every gap the task fits in. Tapping one places the task at the start of that gap.
function allGapsList(task, days, now) {
  const list = el("div", "all-gaps");
  for (const range of allFittingRanges(task, days, now)) {
    const start = roundUpTo5(range.start) + task.minutes <= range.end ? roundUpTo5(range.start) : range.start;
    const label = `${dayLabel(range.dayOffset)} · ${timeRange(range)}${range.inStudyBlock ? " · study block" : ""}`;
    list.append(button("gap-option", label, () => placeTask(task, range.dayOffset, start)));
  }
  return list;
}

function nothingFitsBox(task, days, now) {
  const box = el("div", "question");
  box.append(el("p", "question-text", `Nothing fits ${task.deadline.label}.`));

  const buttons = el("div", "choice-row");
  const longest = Math.min(Math.floor(longestPossible(task, days, now) / 5) * 5, task.minutes - 5);
  if (longest >= 15) {
    buttons.append(button("choice", `Do ${formatDuration(longest)} instead`, () => updateTask({ minutes: longest })));
  }
  // Only offer to split when two halves really fit (suggestTimes never returns overlapping times).
  const half = roundUpTo5(task.minutes / 2);
  if (!task.partsTotal && suggestTimes({ ...task, minutes: half }, days, now).length >= 2) {
    buttons.append(button("choice", "Split in two", () => updateTask({ minutes: half, partsTotal: 2, partNumber: 1 })));
  }
  buttons.append(button("choice secondary", "Change deadline", () => updateTask({ deadline: null, deadlineChoices: null })));
  box.append(buttons);
  return box;
}

// Save the task as one of my own blocks on the chosen date.
function placeTask(task, dayOffset, start) {
  const placed = {
    id: newId(),
    title: taskTitle(task),
    kind: task.kind,
    date: dateKey(addDays(todayDate(), dayOffset)),
    start,
    end: start + task.minutes,
  };
  savePlanned(loadPlanned().concat(placed));
  showMessage(`Placed ${placed.title}: ${dayLabel(dayOffset)} ${timeRange(placed)}.`, false);

  if (task.partsTotal && task.partNumber < task.partsTotal) {
    updateTask({ partNumber: task.partNumber + 1 }); // now place part 2
  } else {
    cancelTask();
  }
  render();
}

// ---------- Screens and tab bar ----------

function setUpTabBar() {
  for (const tab of document.querySelectorAll(".tab")) {
    tab.addEventListener("click", () => {
      currentScreen = tab.dataset.screen;
      render();
    });
  }
}

function render() {
  const week = loadWeek();
  const showToday = Boolean(week) && currentScreen === "today";
  const showWeek = Boolean(week) && currentScreen === "week";

  document.getElementById("screen-title").textContent = currentScreen === "today" ? "Today" : "Week";
  document.getElementById("empty-state").hidden = Boolean(week);
  document.getElementById("today-screen").hidden = !showToday;
  document.getElementById("week-screen").hidden = !showWeek;
  for (const tab of document.querySelectorAll(".tab")) {
    tab.classList.toggle("selected", tab.dataset.screen === currentScreen);
  }

  if (showToday) renderToday(week);
  if (showWeek) {
    renderDayPicker(week);
    renderTimeline(week);
  }
}

setUpImportButtons();
document.getElementById("export-button").addEventListener("click", exportBackup);
setUpTabBar();
setUpAddForm();
render();

// Redraw every 30 seconds so "Now" and "left" stay correct while the app is open.
setInterval(render, 30 * 1000);
