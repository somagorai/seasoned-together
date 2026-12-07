// V2 actions. Anything not listed here falls back to the V1 handler in actions.js.

import { state, scenario, recipeById, persist, freshAdd2, applyScenario, resolveScenario, effectiveConditions, freshOnboarding } from "./store.js";
import { snackbar, confirmDialog, formDialog, esc, icon } from "./ui.js";
import { go, rerender, currentView } from "./router.js";
import {
  startSession, endSession, pauseSession, resumeSession, isPaused, doneNext, undoStep, advanceDish, setActiveDish,
  dismissAlert, setCameraLost, startTimer, dishName,
} from "./cooking.js";
import { makeRecipe, addRecipe } from "./actions.js";
import { listen } from "./voice.js";
import { ruleForTool, GUIDES, learnLabel, SAMPLE_SPOKEN_RECIPE } from "./views2.js";

const $ = (id) => document.getElementById(id);

// ---------- Speech output (read-aloud, "Read it back") ----------
let speaking = null;
export function say(text, onEnd) {
  stopSaying();
  const synth = window.speechSynthesis;
  if (!synth) { snackbar("Reading aloud isn't available in this browser", "volume_off"); onEnd?.(); return; }
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 0.9;
  u.onend = () => { speaking = null; onEnd?.(); };
  speaking = u;
  synth.speak(u);
}
export function stopSaying() {
  try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
  speaking = null;
}

// ---------- Simple dialog (guides and videos) ----------
function showDialog(inner) {
  const dlg = document.createElement("md-dialog");
  dlg.innerHTML = inner;
  // main.js ignores clicks inside dialogs, so the few actions that live in one are dispatched here.
  dlg.addEventListener("click", (e) => {
    const act = e.target.closest("[data-action]");
    if (act && actions2[act.dataset.action]) actions2[act.dataset.action]({ ...act.dataset });
    if (e.target.closest("[data-close]")) dlg.close();
  });
  dlg.addEventListener("closed", () => { stopSaying(); dlg.remove(); });
  document.body.appendChild(dlg);
  requestAnimationFrame(() => dlg.show());
  return dlg;
}

// ---------- Turning what people say / type / snap into a draft recipe ----------
const QTY = /\d|\b(cup|cups|tbsp|tsp|lb|oz|clove|cloves|pinch|can|carton|jar|bag|pack|bunch|handful|slice|slices|g|kg|ml)\b/i;
const VERB = /^(preheat|heat|add|stir|mix|pour|put|place|lay|spread|roast|bake|simmer|boil|cook|chop|cut|slice|brown|fry|whisk|season|serve|rest|let|cover|drain|blend|microwave|lock|press|set|turn|bring|check|remove|sprinkle|drizzle|squeeze|tip|ladle|air|melt|toss|layer|line|slide|lower|fold|wait|refrigerate|chill|rinse|peel|crack|beat|knead|grill|steam|flip|taste)\b/i;
const minutesIn = (t) => { const m = t.match(/(\d+)\s*(?:min|mins|minutes?)\b/i); return m ? +m[1] : 0; };

export function parseSpokenRecipe(text) {
  const raw = String(text).replace(/\s+/g, " ").trim();
  const lines = raw.includes("\n") ? raw.split(/\n+/) : raw.split(/(?<=[.!?])\s+/);
  const chunks = lines.map((x) => x.trim().replace(/[.]+$/, "")).filter(Boolean);
  if (!chunks.length) return null;
  let title = chunks.shift();
  if (/^(name|recipe)[:\s]/i.test(title)) title = title.replace(/^(name|recipe)[:\s]+/i, "");
  title = title.split(/[,;]/)[0].trim().replace(/(^|\s)([a-z])/g, (m, sp, c) => sp + c.toUpperCase());
  const ingredients = [], steps = [];
  for (let c of chunks) {
    c = c.replace(/^(ingredients|steps)[:\s]+/i, "");
    const isStep = VERB.test(c) || (!QTY.test(c) && c.split(/\s+/).length > 9);
    if (isStep) steps.push({ text: c.charAt(0).toUpperCase() + c.slice(1), timerMinutes: minutesIn(c) });
    else c.split(/,\s*|\s+and\s+/).map((x) => x.trim()).filter(Boolean).forEach((x) => ingredients.push({ text: x.charAt(0).toUpperCase() + x.slice(1), flag: false }));
  }
  if (!ingredients.length && steps.length) ingredients.push({ text: "(ingredients not caught)", flag: true });
  if (!steps.length) steps.push({ text: "Add your first step", timerMinutes: 0 });
  // The app "isn't sure" about the last thing it heard, so the person checks it (Figma: "Check?").
  if (ingredients.length > 1) ingredients[ingredients.length - 1].flag = true;
  return { title, ingredients, steps };
}

/** A draft built from one of the scenario's own recipes, for photo / video / link imports. */
function draftFromRecipe(base, title, { flagIngredient = 2, flagStep = -1 } = {}) {
  return {
    title: title || base.title,
    ingredients: base.ingredients.map((t, i) => ({ text: t, flag: i === flagIngredient })),
    steps: base.steps.map((st, i) => ({ text: st.text, timerMinutes: st.timerMinutes || 0, flag: i === flagStep })),
    photo: base.photo,
  };
}
function toCheck(draft, busy, ms = 1500) {
  state.add2.busy = busy; rerender();
  setTimeout(() => { state.add2.busy = ""; state.add2.draft = draft; go("check"); }, ms);
}
export function photoDraft(file) {
  const base = scenario().recipes[1] || scenario().recipes[0];
  const d = draftFromRecipe(base, null, { flagIngredient: 1 });
  d.photo = URL.createObjectURL(file);
  toCheck(d, "Reading your recipe card");
}
export function videoDraft(file) {
  const base = scenario().recipes[2] || scenario().recipes[0];
  const title = file.name.replace(/\.\w+$/, "").replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  toCheck(draftFromRecipe(base, title, { flagStep: 1 }), "Watching your video", 1800);
}

/** Keep the Say/Type and Link buttons in step with the text, without re-rendering (so typing keeps focus). */
export function refreshAddButtons() {
  const a = state.add2;
  const review = $("r-review"); if (review) review.disabled = !a.text.trim();
  const get = $("r-get"); if (get) get.disabled = !a.link.trim();
}

// ---------- Bottom sheet sizes: "min" (dish chips) → "step" (one step) → "all" (every step) ----------
const SHEET_ORDER = ["min", "step", "all"];
function resizeSheet(dir) {
  const s = state.session;
  if (!s) return;
  const i = SHEET_ORDER.indexOf(s.sheet);
  const next = SHEET_ORDER[Math.min(2, Math.max(0, i + dir))];
  if (next !== s.sheet) { s.sheet = next; rerender(); }
}
let drag = null;
document.addEventListener("pointerdown", (e) => {
  const h = e.target.closest('[data-drag="sheet"]');
  if (!h) return;
  drag = { y: e.clientY, t: Date.now() };
  e.preventDefault();
});
document.addEventListener("pointerup", (e) => {
  if (!drag) return;
  const dy = e.clientY - drag.y;
  const tap = Math.abs(dy) < 12 && Date.now() - drag.t < 400;
  drag = null;
  if (tap) { const s = state.session; if (s) { s.sheet = s.sheet === "min" ? "step" : "min"; rerender(); } }
  else if (dy < -30) resizeSheet(+1);
  else if (dy > 30) resizeSheet(-1);
});
document.addEventListener("pointercancel", () => { drag = null; });

export const actions2 = {
  // ----- Where cooking starts: always the Camera page -----
  startCook() { state.detailMode = "simplified"; startSession([...state.selected]); go("camera"); },
  cookOne({ id }) { startSession([...new Set([...state.selected, id])]); go("camera"); },
  cookFromCamera({ id }) { state.detailMode = "simplified"; startSession([id]); go("camera"); },
  resumeCooking() { go("camera"); },
  cookWithout() { snackbar("You'll tick steps yourself", "touch_app"); go("recipes"); },
  /** Onboarding: the camera is connected on the Camera page, so after "Your needs" V2 goes straight home. */
  confirmNeeds() {
    const ids = effectiveConditions();
    if (!ids.length) return;
    applyScenario(resolveScenario(ids), ids);
    state.onboarding = freshOnboarding();
    go("home");
  },

  // ----- Session bar -----
  togglePause() {
    if (isPaused()) { resumeSession(); snackbar("Resumed. Timers carry on from where they stopped.", "play_arrow"); }
    else { pauseSession(); snackbar("Paused: all timers and camera alerts", "pause"); }
    rerender();
  },
  sheet({ mode }) { state.session.sheet = mode; rerender(); },
  pickDish({ id }) { setActiveDish(id); rerender(); },

  // ----- Steps -----
  doneNext() {
    const cur = doneNext();
    if (!cur) return;
    const r = recipeById(cur.item.id);
    const finishedAll = advanceDish();
    if (finishedAll) snackbar("Everything is done!", "celebration");
    else if (state.session.activeDish !== cur.item.id) snackbar(`${dishName(r.title)} is done. On to the next dish.`, "check_circle");
    rerender();
  },
  undoStep({ k }) { undoStep(k); snackbar("Step unticked", "undo"); rerender(); },
  startTimer({ k }) { startTimer(k); rerender(); },
  readAloud({ text }) { say(text); },
  dismissTip({ k }) { state.session.tipsDismissed[k] = true; rerender(); },

  // ----- Alerts & camera status (Change 3) -----
  gotIt({ id }) { dismissAlert(id); rerender(); },
  loseCamera() { setCameraLost(true); rerender(); },
  reconnectCamera() {
    setCameraLost(false);
    snackbar("Camera is back. Steps are ticked for you again.", "videocam");
    rerender();
  },
  linkCamera({ next }) {
    state.cameraLinked = true;
    if (state.session) { state.session.camera = true; state.session.camLost = false; }
    persist();
    snackbar("Connected: Stove cam", "videocam");
    go(next || "camera");
  },
  camSettings() {
    showDialog(`<div slot="headline">Stove cam</div>
      <div slot="content" class="stack-sm">
        <md-list>
          <md-list-item type="button" data-close>${icon("edit", 'slot="start"')}<div slot="headline">Rename camera</div></md-list-item>
          <md-list-item type="button" data-close>${icon("center_focus_strong", 'slot="start"')}<div slot="headline">Check the view</div></md-list-item>
          <md-list-item type="button" data-action="disconnectCamera" data-close>${icon("link_off", 'slot="start"')}<div slot="headline">Disconnect</div></md-list-item>
        </md-list></div>
      <div slot="actions"><md-text-button data-close>Close</md-text-button></div>`);
  },
  disconnectCamera() {
    state.cameraLinked = false;
    if (state.session) state.session.camera = false;
    persist(); snackbar("Camera disconnected", "videocam_off"); rerender();
  },
  finishCook() {
    const names = state.session.items.map((it) => recipeById(it.id).title).join(" and ");
    stopSaying(); endSession();
    snackbar(`Nicely done! Enjoy your ${names}.`, "celebration");
    go("home");
  },
  endSession() { stopSaying(); endSession(); snackbar("Cooking session ended", "close"); go("home"); },

  // ----- Record while you cook → Check your recipe -----
  recordNew() {
    if (!state.cameraLinked) { go("camera-connect"); return; }
    startSession([], { recording: true });
    go("camera");
  },
  stopRecording() {
    const s = scenario();
    const minutes = Math.max(5, Math.round((Date.now() - state.session.startedAt) / 1000));
    endSession();
    state.add2.draft = {
      title: `New dish · ${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}`,
      ingredients: s.recipes[0].ingredients.slice(0, 4).map((t, i) => ({ text: t, flag: i === 3 })),
      steps: [
        { text: "Place the pot on the front burner and add oil", timerMinutes: 0 },
        { text: `Add ${s.recipes[0].ingredients[0]}`, timerMinutes: 0, flag: true },
        { text: "Add liquid and bring to a simmer", timerMinutes: Math.min(minutes, 30) },
        { text: "Lower the heat, cover and rest", timerMinutes: 5 },
      ],
      photo: s.recipes[0].photo,
    };
    go("check");
  },

  // ----- Tools that help: guides and videos -----
  learnTool({ tool: name }) {
    const tool = scenario().tools.find((t) => t.name === name) || { name, why: "" };
    const rule = ruleForTool(tool);
    const g = (rule && GUIDES[rule.id]) || {};
    if (g.guide) {
      showDialog(`<div slot="headline">${esc(tool.name)}</div>
        <div slot="content"><p class="md-typescale-body-large muted" style="margin-bottom:12px">${esc(tool.why)}</p>
          <ol class="guide-steps">${g.guide.map((t) => `<li><span class="tool-photo sm">${icon("image")}</span><span class="md-typescale-body-large">${esc(t)}</span></li>`).join("")}</ol></div>
        <div slot="actions"><md-text-button data-action="readAloud" data-text="${esc(g.guide.join(". "))}">${icon("volume_up", 'slot="icon"')}Read aloud</md-text-button><md-filled-button data-close>Got it</md-filled-button></div>`);
    } else {
      const narration = g.watch || tool.why;
      const dlg = showDialog(`<div slot="headline">${esc(tool.name)}</div>
        <div slot="content" class="stack-sm">
          <button class="video-box" data-action="playNarration" aria-label="Play 1-minute video">${icon("play_circle")}<span>1 min · narrated</span></button>
          <p class="md-typescale-body-large">${esc(narration)}</p></div>
        <div slot="actions"><md-filled-button data-close>Done</md-filled-button></div>`);
      dlg.dataset.narration = narration;
    }
  },
  playNarration() {
    const dlg = document.querySelector("md-dialog[open]");
    const box = dlg?.querySelector(".video-box");
    if (box) box.classList.add("playing");
    say(dlg?.dataset.narration || "", () => box?.classList.remove("playing"));
  },

  // ----- Add a recipe -----
  addMethod({ m }) { state.add2.method = m; state.add2.voice = "idle"; rerender(); },
  typeRecipe() { state.add2.voice = "idle"; rerender(); setTimeout(() => $("r-text")?.focus(), 50); },
  sayRecipe() {
    const a = state.add2;
    if (a.voice === "listening") { a.voice = "idle"; rerender(); return; }
    a.voice = "listening"; rerender();
    listen((text, why) => {
      if (a.voice !== "listening") return;
      a.voice = "idle";
      if (text) a.text = [a.text.trim(), text].filter(Boolean).join("\n");
      else if (why === "unsupported") a.text = SAMPLE_SPOKEN_RECIPE;
      else snackbar("Sorry, we didn't catch that. Try again or tap Type.", "mic_off");
      if (currentView() === "add") rerender();
    });
  },
  reviewRecipe() {
    const a = state.add2;
    a.text = $("r-text")?.value ?? a.text;
    const d = parseSpokenRecipe(a.text);
    if (!d) { snackbar("Say or type the recipe first", "mic"); return; }
    toCheck(d, "Writing it down", 900);
  },
  takePhoto() {
    const base = scenario().recipes[1] || scenario().recipes[0];
    toCheck(draftFromRecipe(base, null, { flagIngredient: 1 }), "Reading the page");
  },
  getRecipe() {
    const url = ($("r-link")?.value || state.add2.link).trim();
    if (!url) return;
    const slug = url.split(/[?#]/)[0].split("/").filter(Boolean).pop() || "";
    const title = /\.\w+$|^\d|watch|v=/.test(slug) || slug.length < 6 ? null
      : slug.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    const base = scenario().recipes[0];
    toCheck(draftFromRecipe(base, title, { flagIngredient: 0 }), /youtu|video|tiktok/i.test(url) ? "Watching the video" : "Reading the page");
  },

  // ----- Check your recipe -----
  readBack() {
    const a = state.add2, d = a.draft;
    if (a.reading) { stopSaying(); a.reading = false; rerender(); return; }
    a.reading = true; rerender();
    const text = `${d.title}. Ingredients: ${d.ingredients.map((x) => x.text).join(", ")}. Steps: ${d.steps.map((s, i) => `${i + 1}. ${s.text}`).join(". ")}.`;
    say(text, () => { a.reading = false; if (currentView() === "check") rerender(); });
  },
  async editTitle() {
    const d = state.add2.draft;
    const v = await formDialog({ title: "Recipe name", fields: [{ id: "t", label: "Name", value: d.title }] });
    if (v && v.t) { d.title = v.t; rerender(); }
  },
  async editIng({ i }) {
    const d = state.add2.draft, ing = d.ingredients[+i];
    const v = await formDialog({ title: "Ingredient", fields: [{ id: "t", label: "Ingredient", value: ing.text }], confirm: "Save" });
    if (!v) return;
    if (!v.t) d.ingredients.splice(+i, 1); else { ing.text = v.t; ing.flag = false; }
    rerender();
  },
  async addIng() {
    const v = await formDialog({ title: "Add ingredient", fields: [{ id: "t", label: "Ingredient" }], confirm: "Add" });
    if (v && v.t) { state.add2.draft.ingredients.push({ text: v.t, flag: false }); rerender(); }
  },
  async editStep({ i }) {
    const d = state.add2.draft, st = d.steps[+i];
    const v = await formDialog({ title: `Step ${+i + 1}`, fields: [
      { id: "t", label: "What to do", value: st.text, type: "textarea" }, { id: "m", label: "Timer (minutes, optional)", value: st.timerMinutes || "" }] });
    if (!v) return;
    if (!v.t) d.steps.splice(+i, 1); else { st.text = v.t; st.timerMinutes = +v.m || 0; st.flag = false; }
    rerender();
  },
  async addStep() {
    const v = await formDialog({ title: "Add step", fields: [{ id: "t", label: "What to do", type: "textarea" }, { id: "m", label: "Timer (minutes, optional)" }], confirm: "Add" });
    if (v && v.t) { state.add2.draft.steps.push({ text: v.t, timerMinutes: +v.m || 0 }); rerender(); }
  },
  saveChecked() {
    const d = state.add2.draft;
    stopSaying();
    const r = makeRecipe({
      title: d.title, ingredients: d.ingredients.map((x) => x.text), photo: d.photo || "",
      steps: d.steps.map((s) => ({ text: s.text, timerMinutes: s.timerMinutes || 0 })),
    });
    state.add2 = freshAdd2();
    addRecipe(r);
  },

  // ----- Profile -----
  async deleteConstraint({ id }) {
    const c = state.constraints.find((x) => x.id === id);
    const ok = await confirmDialog({ title: `Delete “${c.title}”?`, body: "Recipes simplified for this will be updated." });
    if (!ok) return;
    state.constraints = state.constraints.filter((x) => x.id !== id);
    snackbar("Deleted", "delete"); rerender();
  },
};
