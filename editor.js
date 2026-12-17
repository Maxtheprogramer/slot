// editor.js — the sheet for adding, editing, moving and deleting blocks by hand.
// Uses helpers from app.js (loadWeek, savePlanned, render ...), so load it after app.js.

const BLOCK_TYPES = ["study", "sport", "lesson", "school", "routine"];

// What the sheet is editing right now:
//   mode  "new" | "planned" (my own block) | "fixed" (from my week)
//   scope "day" (only this date) | "week" (every week)
let editing = null;

function field(name) {
  return document.getElementById("field-" + name);
}

// ---------- Opening ----------

function openNewBlock(day, start, end) {
  editing = { mode: "new", block: { title: "", type: "routine", start, end, travel: false }, day, scope: "day" };
  showEditor();
}

function openEditor(block, day) {
  editing = { mode: block.type === "planned" ? "planned" : "fixed", block, day, scope: "day" };
  showEditor();
}

function showEditor() {
  fillFields();
  updateSheet();
  document.getElementById("editor").showModal(); // <dialog> = a pop-up built into the browser
}

function closeEditor() {
  document.getElementById("editor").close();
  editing = null;
}

// The every-week version of a fixed block, with times in minutes.
function weeklyVersion(fixedId) {
  const fixed = loadWeek().fixed.find((f) => f.id === fixedId);
  return { ...fixed, start: timeToMinutes(fixed.start), end: timeToMinutes(fixed.end) };
}

// Put the block's values into the form.
function fillFields() {
  const { mode, block, day, scope } = editing;
  const source = mode === "fixed" && scope === "week" ? weeklyVersion(block.id) : block;
  const days = mode === "fixed" ? weeklyVersion(block.id).days : [day.dayName];

  field("title").value = source.title;
  field("start").value = minutesToTime(source.start);
  field("end").value = minutesToTime(source.end % 1440); // 24:00 shows as 00:00
  field("date").value = dateKey(day.date);
  setTypeOptions(source.type);
  field("travel").checked = Boolean(source.travel);
  for (const box of document.querySelectorAll("#field-days input")) box.checked = days.includes(box.value);
}

// The type list, plus the block's own type if my file uses a different one.
function setTypeOptions(currentType) {
  const types = BLOCK_TYPES.includes(currentType) || currentType === "planned" ? BLOCK_TYPES : BLOCK_TYPES.concat(currentType);
  field("type").replaceChildren(...types.map((t) => el("option", "", t)));
  field("type").value = currentType === "planned" ? "routine" : currentType;
}

// Show only the parts of the sheet that make sense right now.
function updateSheet() {
  const { mode, block, day, scope } = editing;
  const shortDate = `${day.dayName} ${day.date.getDate()}`;
  const titles = { new: `New block · ${dayLabel(day.offset)}`, planned: "Edit my block", fixed: `Edit ${block.title}` };

  document.getElementById("editor-title").textContent = titles[mode];
  document.getElementById("scope-row").hidden = mode === "planned";
  document.getElementById("scope-day").textContent = `Only ${shortDate}`;
  for (const option of document.querySelectorAll("#scope-row button")) {
    option.classList.toggle("selected", option.dataset.scope === scope);
  }
  document.getElementById("date-field").hidden = mode !== "planned";
  document.getElementById("week-fields").hidden = mode === "planned" || scope === "day";

  const deleteButton = document.getElementById("editor-delete");
  deleteButton.hidden = mode === "new";
  deleteButton.textContent = mode === "fixed" ? (scope === "day" ? `Delete on ${shortDate} only` : "Delete every week") : "Delete";
  document.getElementById("editor-reset").hidden = !(mode === "fixed" && scope === "day" && block.changedToday);
  document.getElementById("editor-error").hidden = true;
}

function setScope(scope) {
  editing.scope = scope;
  fillFields();
  updateSheet();
}

// ---------- Reading the form ----------

// Returns the values, or a problem message as text.
function readFields() {
  const endText = field("end").value;
  const values = {
    title: field("title").value.trim(),
    start: field("start").value ? timeToMinutes(field("start").value) : null,
    end: endText === "00:00" ? 1440 : endText ? timeToMinutes(endText) : null, // 00:00 as an end = midnight
    date: field("date").value,
    type: field("type").value,
    travel: field("travel").checked,
    days: [...document.querySelectorAll("#field-days input:checked")].map((box) => box.value),
  };
  if (!values.title) return "Give it a title.";
  if (values.start === null || values.end === null) return "Pick a start and end time.";
  if (values.end <= values.start) return "The end must be after the start.";
  if (editing.mode === "planned" && !values.date) return "Pick a date.";
  if (editing.mode !== "planned" && editing.scope === "week" && values.days.length === 0) return "Pick at least one day.";
  return values;
}

function showEditorError(text) {
  const box = document.getElementById("editor-error");
  box.textContent = text;
  box.hidden = false;
}

// ---------- Saving ----------

function saveEditor() {
  const values = readFields();
  if (typeof values === "string") return showEditorError(values);

  const { mode, scope } = editing;
  if (mode === "planned") updatePlanned(values);
  else if (mode === "new" && scope === "day") addPlanned(values);
  else if (scope === "day") changeOneDay(values);
  else saveWeekly(values);

  finish("Saved.");
}

function addPlanned(values) {
  const block = { id: newId(), title: values.title, kind: "other", date: dateKey(editing.day.date), start: values.start, end: values.end };
  savePlanned(loadPlanned().concat(block));
}

function updatePlanned(values) {
  const list = loadPlanned().map((p) =>
    p.id === editing.block.id ? { ...p, title: values.title, date: values.date, start: values.start, end: values.end } : p);
  savePlanned(list);
}

// Change a fixed block on this date only. It keeps its type and travel setting.
function changeOneDay(values) {
  const { block } = editing;
  setOneDayChange(block.id, {
    title: values.title, type: block.type, travel: block.travel,
    start: minutesToTime(values.start), end: minutesToTime(values.end),
  });
}

// Add a new weekly block, or change one in every week.
function saveWeekly(values) {
  const week = loadWeek();
  const weekly = {
    title: values.title, type: values.type, days: DAY_NAMES.filter((d) => values.days.includes(d)),
    start: minutesToTime(values.start), end: minutesToTime(values.end), travel: values.travel,
  };
  if (editing.mode === "new") {
    week.fixed.push({ id: newId(), ...weekly });
  } else {
    week.fixed = week.fixed.map((f) => (f.id === editing.block.id ? { ...f, ...weekly } : f));
  }
  saveWeek(week);
}

// `block` = the new values for that day, or null to skip it that day.
function setOneDayChange(fixedId, block) {
  const date = dateKey(editing.day.date);
  const others = loadChanges().filter((c) => !(c.date === date && c.fixedId === fixedId));
  saveChanges(block === undefined ? others : others.concat({ date, fixedId, block }));
}

// ---------- Deleting ----------

function deleteFromEditor() {
  const { mode, scope, block, day } = editing;
  const where = mode === "fixed" && scope === "week" ? " from every week" : mode === "fixed" ? ` on ${day.dayName} ${day.date.getDate()}` : "";
  if (!confirm(`Delete "${block.title}"${where}?`)) return;

  if (mode === "planned") {
    savePlanned(loadPlanned().filter((p) => p.id !== block.id));
  } else if (scope === "day") {
    setOneDayChange(block.id, null);
  } else {
    const week = loadWeek();
    week.fixed = week.fixed.filter((f) => f.id !== block.id);
    saveWeek(week);
    saveChanges(loadChanges().filter((c) => c.fixedId !== block.id));
  }
  finish("Deleted.");
}

// Undo a one-day change: the block goes back to its every-week version.
function resetOneDay() {
  setOneDayChange(editing.block.id, undefined);
  finish("Back to normal for that day.");
}

function finish(message) {
  closeEditor();
  showMessage(message, false);
  render();
}

// ---------- Setting up ----------

function setUpEditor() {
  const dayBoxes = document.getElementById("field-days");
  for (const day of DAY_NAMES) {
    const label = el("label", "day-check");
    const box = el("input");
    box.type = "checkbox";
    box.value = day;
    label.append(box, el("span", "", day));
    dayBoxes.append(label);
  }

  for (const option of document.querySelectorAll("#scope-row button")) {
    option.addEventListener("click", () => setScope(option.dataset.scope));
  }
  document.getElementById("editor-form").addEventListener("submit", (event) => {
    event.preventDefault();
    saveEditor();
  });
  document.getElementById("editor-cancel").addEventListener("click", closeEditor);
  document.getElementById("editor-delete").addEventListener("click", deleteFromEditor);
  document.getElementById("editor-reset").addEventListener("click", resetOneDay);

  // Tapping the dark area outside the sheet closes it.
  const dialog = document.getElementById("editor");
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) closeEditor();
  });
}

setUpEditor();
