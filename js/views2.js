// V2 screens (Figma "518 Aging Gracefully" changes 1–3). Shares state, data and the V1 screens it doesn't change.
//
//  Change 1  Separate feature → one session: cooking happens on the Camera page. Live view on top, the
//            current step in a bottom sheet, one dish chip per recipe ("Chicken 2/5"), session Pause/Resume.
//  Change 2  Available options → accessible interactions: big one-action steps with "More details", read-aloud,
//            tips that match the person's difficulties, Profile tools with guides, camera set-up on the Camera
//            page, and an Add flow with Say/Type · Photo · Video · Link that always ends on "Check your recipe".
//  Change 3  Camera status always visible, alerts that stay until "Got it", camera-ticked steps marked + Undo.

import { state, data, scenario, recipeById, conditionById, firstName } from "./store.js";
import { esc, icon, photo, avatar, fmtMinutes, mmss } from "./ui.js";
import { views as v1 } from "./views.js";
import {
  dishSteps, dishCurrent, dishProgress, activeItem, elapsedText, isPaused, cameraOn, timerFor, waitFor, readout,
  timerMinutesFor, WAIT_KINDS, cameraPhoto, dishName, applianceOf, activityOf,
} from "./cooking.js";

// ---------- Shared pieces ----------
const smallIcon = (name, extra = "") => icon(name, `style="--md-icon-size:20px;vertical-align:-5px;${extra}"`);

function header(title, { back = "", trailing = "" } = {}) {
  return `<header class="hdr2">
    ${back ? `<md-icon-button data-action="nav" data-to="${back}" aria-label="Back">${icon("arrow_back")}</md-icon-button>` : ""}
    <h1 class="md-typescale-title-large">${esc(title)}</h1>
    ${trailing || ""}
  </header>`;
}

/** One short action per step; anything after the first sentence is kept under "More details". */
export function splitStep(text) {
  const parts = (String(text).match(/[^.!?]+[.!?]*/g) || [String(text)]).map((x) => x.trim());
  // A very short opener ("Sit at the counter.") keeps the sentence that carries the real instruction with it.
  let n = 1;
  while (n < parts.length && parts.slice(0, n).join(" ").split(/\s+/).length < 5) n++;
  return { action: parts.slice(0, n).join(" "), details: parts.slice(n).join(" ") };
}

/** Timer in recipe minutes written into the step text ("for 35 minutes") or set on the step. */
const stepMinutes = (st) => timerMinutesFor(st);

// ---------- Tools that help: tips during cooking (B) and guides in Profile (C) ----------
// A tip shows only on steps that clash with the person's difficulty, and only if the step doesn't already use the tool.
const TIP_RULES = [
  { id: "stool", tool: /stool/i, step: /\b(sit|seated|counter|prep|chop|stir|brush|layer|lay|spread|tip)\b/i, has: /stool/i,
    title: "Use your perching stool", sub: "Sit for this step", mode: "watch" },
  { id: "mat", tool: /\bmat\b/i, step: /\b(stove|stand|brown|fry|skillet|pan|simmer)\b/i, has: /\bmat\b/i,
    title: "Stand on your anti-fatigue mat", sub: "Easier on your knees", mode: "guide" },
  { id: "opener", tool: /opener/i, step: /\b(jar|jarred|lid|twist|open|unscrew|carton)\b/i, has: /opener/i,
    title: "Use the jar opener", sub: "No twisting with your fingers", mode: "guide" },
  { id: "knife", tool: /knife/i, step: /\b(chop|cut|slice|cube|dice|tear|break)\b/i, has: /knife|scissors/i,
    title: "Use your rocker knife", sub: "Rock it, don't saw", mode: "guide" },
  { id: "peeler", tool: /peeler/i, step: /\bpeel/i, has: /peeler/i,
    title: "Use the wide-grip peeler", sub: "Easy on your fingers", mode: "guide" },
  { id: "airfryer", tool: /air fryer/i, step: /\b(oven|roast|bake)\b/i, has: /air[- ]?fr/i,
    title: "Use the countertop air fryer", sub: "No bending to the oven", mode: "watch" },
  { id: "cooker", tool: /slow cooker|instant pot/i, step: /\b(simmer|stirring often|stir often)\b/i, has: /slow cooker|instant pot|pressure/i,
    title: "Try the slow cooker", sub: "Hands-off, so you can sit", mode: "watch" },
];
export const GUIDES = {
  stool: { watch: "Pull the stool up to the counter and sit with your feet flat. Keep the board and the bowl within arm's reach, so nothing needs a stretch." },
  mat: { guide: ["Unroll the mat in front of the stove", "Stand with both feet on it", "Shift your weight now and then", "Roll it up after cooking so nobody trips"] },
  opener: { guide: ["Push the jar up into the opener under the cabinet", "Turn the jar with your whole arm, not your fingers", "The lid loosens; unscrew it with your palm"] },
  knife: { guide: ["Hold the handle with your whole hand", "Rest the blade on the food", "Rock it from tip to heel", "Let the knife's weight do the work"] },
  peeler: { guide: ["Hold the fat handle in your palm", "Peel away from you in long strokes", "Turn the food, not your wrist"] },
  airfryer: { watch: "The basket sits on the counter at waist height. Slide the food in, close it, set the time. No bending and no heavy oven door." },
  cooker: { watch: "Add everything in the morning, set it to low and sit down. It cooks on its own for hours, and there's nothing to stir." },
};
const TOOL_ICONS = { stool: "chair", mat: "crop_landscape", opener: "lock_open", knife: "cut", peeler: "content_cut", airfryer: "microwave", cooker: "skillet" };
export const ruleForTool = (tool) => TIP_RULES.find((r) => r.tool.test(tool.name)) || null;
const guideSteps = (rule) => (rule && GUIDES[rule.id]?.guide) || [];
export const learnLabel = (rule) => (!rule || rule.mode === "watch" ? "Watch · 1 min" : `See guide · ${guideSteps(rule).length} steps`);

export function tipFor(step, key) {
  const s = state.session;
  if (!s || s.tipsDismissed[key]) return null;
  for (const tool of scenario().tools) {
    const rule = ruleForTool(tool);
    if (rule && rule.step.test(step.text) && !rule.has.test(step.text)) return { tool, rule };
  }
  return null;
}

function toolTile(rule) {
  return `<div class="tool-photo" aria-hidden="true">${icon(TOOL_ICONS[rule?.id] || "handyman")}</div>`;
}

// Tip cards during cooking were tried and removed: the tool suggestions didn't fit the steps well enough.
// Tools still live in Profile → Tools that help. (Kept for reference; not rendered.)
// eslint-disable-next-line no-unused-vars
function tipCard(step, key) {
  const tip = tipFor(step, key);
  if (!tip) return "";
  const { tool, rule } = tip;
  return `<div class="tip2" role="note">
    <button class="tip2-thumb" data-action="learnTool" data-tool="${esc(tool.name)}" aria-label="${esc(learnLabel(rule))}">${toolTile(rule)}</button>
    <div class="grow">
      <div class="md-typescale-title-medium">${esc(rule.title)}</div>
      <div class="row md-typescale-body-medium muted" style="gap:4px;flex-wrap:wrap">${esc(rule.sub)} ·
        <md-text-button data-action="learnTool" data-tool="${esc(tool.name)}" style="--md-text-button-container-height:36px">${icon(rule.mode === "watch" ? "play_circle" : "photo_library", 'slot="icon"')}${rule.mode === "watch" ? "Watch" : "See guide"}</md-text-button></div>
    </div>
    <md-icon-button data-action="dismissTip" data-k="${key}" aria-label="Hide this tip">${icon("close")}</md-icon-button>
  </div>`;
}

// ---------- Navigation bar: Camera is always there (set-up lives on it) ----------
export function navBar2(active) {
  const item = (id, label, name) => `<button class="nav-item" data-action="tab" data-to="${id}" ${active === id ? 'aria-current="page"' : ""}>
      <span class="indicator"><md-ripple></md-ripple>${icon(name)}</span>
      <span class="label">${label}</span>
      ${id === "camera" && state.session ? '<span class="badge" aria-label="Cooking in progress"></span>' : ""}
      <md-focus-ring style="--md-focus-ring-shape: 16px"></md-focus-ring>
    </button>`;
  return item("home", "Home", "home") + item("recipes", "Recipes", "menu_book") + item("camera", "Camera", "videocam")
    + item("add", "Add", "add_circle") + item("profile", "Profile", "person");
}

// ---------- Timer chip: only on timed steps, one line ----------
function timerChip(key, st) {
  const w = waitFor(key);
  const t = timerFor(key);
  const minutes = stepMinutes(st);
  if (w) {
    const kind = WAIT_KINDS[w.kind];
    return `<div class="tchip running">${icon("local_fire_department")}<span class="time" data-left="${key}">${readout(w).text}</span><span>${esc(kind.left)}</span></div>`;
  }
  if (t && t.finished) {
    return `<div class="tchip done">${icon("alarm_on")}<span class="time">Time's up</span><span class="grow"></span>
      <md-text-button data-action="addMinute" data-k="${key}">+1:00</md-text-button>
      <md-filled-button data-action="stopTimer" data-k="${key}" style="--md-filled-button-container-height:44px">Done</md-filled-button></div>`;
  }
  if (t) {
    return `<div class="tchip running"><div class="ring sm"><md-circular-progress data-ring="${key}" value="${readout(t).value}" aria-hidden="true"></md-circular-progress></div>
      <span class="time" data-left="${key}">${readout(t).text}</span><span class="muted">left</span><span class="grow"></span>
      <md-text-button data-action="addMinute" data-k="${key}" aria-label="Add 1 minute">+1:00</md-text-button>
      <md-icon-button data-action="stopTimer" data-k="${key}" aria-label="Stop timer">${icon("stop")}</md-icon-button></div>`;
  }
  if (!minutes) return "";
  return `<button class="tchip idle" data-action="startTimer" data-k="${key}">${icon("play_arrow")}<span>Start timer</span><span class="time">${mmss(minutes * 60000)}</span></button>`;
}

const readAloud = (text) => `<md-icon-button class="read-aloud" data-action="readAloud" data-text="${esc(text)}" aria-label="Read this step aloud">${icon("volume_up")}</md-icon-button>`;

function stepBody(cur, { card = false } = {}) {
  const { step, key, item } = cur;
  const { action, details } = splitStep(step.text);
  const r = recipeById(item.id);
  return `<div class="step2 ${card ? "card2" : ""}">
    ${card ? `<div class="step2-now md-typescale-label-large">NOW · STEP ${cur.i + 1}</div>` : ""}
    <div class="step2-main">
      ${card ? photo(r.photo, "", "step2-visual") : ""}
      <p class="step2-text">${esc(action)}</p>
      ${readAloud(step.text)}
    </div>
    ${details ? `<details class="more2"><summary>${icon("expand_more")}More details</summary><p class="md-typescale-body-large">${esc(details)}</p></details>` : ""}
    ${timerChip(key, step)}
    <md-filled-button class="full" data-action="doneNext">Done · Next step</md-filled-button>
  </div>`;
}

// ---------- Camera page ----------
function sessionPill() {
  const paused = isPaused();
  return `<button class="s-pill ${paused ? "paused" : ""}" data-action="togglePause" aria-label="${paused ? "Resume cooking" : "Pause cooking"}">
    <span class="dot"></span><span>${paused ? "Paused" : "Cooking"} <b data-elapsed>${elapsedText()}</b></span>
    <span class="sep"></span>${icon(paused ? "play_arrow" : "pause")}<span>${paused ? "Resume" : "Pause"}</span></button>`;
}
function camChip() {
  const s = state.session;
  if (!s.camera) return `<button class="cam-chip off" data-action="nav" data-to="camera-connect">${icon("videocam_off")}Connect</button>`;
  return s.camLost
    ? `<button class="cam-chip lost" data-action="reconnectCamera">${icon("videocam_off")}Lost</button>`
    : `<button class="cam-chip on" data-action="loseCamera" title="Demo: tap to simulate losing the camera">${icon("videocam")}On</button>`;
}

function detectionBoxes() {
  const s = state.session;
  return s.items.slice(0, 3).map((it, i) => {
    const active = it.id === s.activeDish;
    const name = dishName(recipeById(it.id).title);
    const cur = dishCurrent(it);
    const key = cur?.key;
    const t = key && (waitFor(key) || timerFor(key));
    const label = !cur ? `${name} · done` : t ? `${name} <span data-left="${key}">${readout(t).text}</span>` : `${name} · ${applianceOf(cur.step)}`;
    return `<button class="dbox b${i} ${active ? "active" : ""}" data-action="pickDish" data-id="${it.id}" aria-label="Switch to ${esc(name)}"><span class="dlabel">${label}</span></button>`;
  }).join("");
}

function alertBar() {
  const s = state.session;
  if (!s.alerts.length) return "";
  return `<div class="alerts2" aria-live="assertive">${s.alerts.map((a) => a.kind === "lost"
    ? `<div class="alert2 lost">${icon(a.icon)}<span class="grow"><b>Camera disconnected</b><br /><span class="md-typescale-body-medium">Tick steps yourself for now</span></span>
        <md-filled-button data-action="reconnectCamera" style="--md-filled-button-container-height:44px">Reconnect</md-filled-button></div>`
    : `<div class="alert2">${icon(a.icon)}<span class="grow md-typescale-title-medium">${esc(a.text)}</span>
        <md-filled-button data-action="gotIt" data-id="${a.id}" style="--md-filled-button-container-height:44px">Got it</md-filled-button></div>`).join("")}</div>`;
}

function dishChips() {
  const s = state.session;
  return `<div class="chips2" role="tablist" aria-label="Dishes">${s.items.map((it) => {
    const p = dishProgress(it);
    const name = dishName(recipeById(it.id).title);
    return `<button class="chip2 ${it.id === s.activeDish ? "on" : ""} ${p.finished ? "fin" : ""}" role="tab" aria-selected="${it.id === s.activeDish}" data-action="pickDish" data-id="${it.id}">
      ${p.finished ? icon("check") : ""}${esc(name)} ${p.finished ? "" : `${p.now}/${p.total}`}</button>`;
  }).join("")}</div>`;
}

function allDoneBlock() {
  return `<div class="stack center" style="padding:8px 0 4px">${icon("celebration", 'style="--md-icon-size:40px;color:var(--st-primary-text);margin:0 auto"')}
    <p class="step2-text" style="text-align:center">Everything is done. Enjoy!</p>
    <md-filled-button class="full" data-action="finishCook">Finish cooking</md-filled-button></div>`;
}

/** Drag handle: drag up for more, down for less; tap toggles between the chips and the step. */
const handle = () => `<button class="handle-btn" data-drag="sheet" aria-label="Resize the step sheet"><span class="handle"></span></button>`;

function sheetStep() {
  const s = state.session;
  const it = activeItem();
  const cur = it && dishCurrent(it);
  const p = it ? dishProgress(it) : { done: 0, total: 1 };
  const min = s.sheet === "min";
  return `<div class="sheet2 ${min ? "min" : ""}">
    ${handle()}
    <div class="spread">${dishChips()}<md-text-button data-action="sheet" data-mode="${min ? "step" : "all"}">${min ? "This step" : "All steps"} ${icon("expand_less", 'slot="icon"')}</md-text-button></div>
    ${min ? "" : `<md-linear-progress value="${p.total ? p.done / p.total : 0}" aria-label="${p.done} of ${p.total} steps done"></md-linear-progress>
    ${cur ? stepBody(cur) : allDoneBlock()}`}
  </div>`;
}

function sheetAll() {
  const it = activeItem();
  const s = state.session;
  const r = it && recipeById(it.id);
  const cur = it && dishCurrent(it);
  const rows = it ? dishSteps(it).map((x) => {
    const by = s.done[x.key];
    const { action } = splitStep(x.step.text);
    if (by) return `<div class="srow done">${icon("check_circle")}<div class="grow"><span class="md-typescale-body-large">${x.i + 1}. ${esc(action)}</span><br />
        <span class="seen md-typescale-label-medium">${icon(by === "camera" ? "videocam" : "touch_app")}${by === "camera" ? "Ticked by camera" : "Ticked by you"}</span></div>
        <md-outlined-button data-action="undoStep" data-k="${x.key}" style="--md-outlined-button-container-height:44px">Undo</md-outlined-button></div>`;
    if (cur && cur.key === x.key) return stepBody(x, { card: true });
    return `<div class="srow todo"><span class="num">${x.i + 1}</span><span class="md-typescale-body-large">${esc(action)}</span></div>`;
  }).join("") : "";
  return `<div class="sheet2 all">
    ${handle()}
    <button class="peek-hint" data-action="sheet" data-mode="step">${icon("expand_more")}${s.camera ? "Camera" : "One step at a time"}</button>
    ${dishChips()}
    <h2 class="md-typescale-title-medium" style="margin-top:4px">${r ? esc(r.title) : ""}</h2>
    <div class="stack-sm">${rows}</div>
    ${!cur ? allDoneBlock() : `<md-outlined-button class="full" data-action="finishCook">Finish cooking</md-outlined-button>`}
    <label class="row md-typescale-body-small muted" style="gap:8px;justify-content:center">2-min demo pace <md-switch data-action="fastTimers" ${state.fastTimers ? "selected" : ""} aria-label="Speed timers up so cooking takes about 2 minutes"></md-switch></label>
  </div>`;
}

/** The cooking session: live view on top, the current step in a bottom sheet. */
function cameraCooking() {
  const s = state.session;
  const all = s.sheet === "all";
  const feed = !s.camera
    ? `<div class="feed2 none">${icon("videocam_off")}<span>No camera linked</span><md-text-button data-action="nav" data-to="camera-connect">Connect</md-text-button></div>`
    : `<div class="feed2 ${s.camLost ? "lost" : ""}">${photo(cameraPhoto(), "Live stove camera")}
        ${s.camLost ? `<div class="nosignal">${icon("signal_disconnected")}No camera signal</div>` : `<div class="live-tag"><span class="dot"></span>LIVE</div>`}
        ${s.camLost || all ? "" : `<div class="dboxes">${detectionBoxes()}</div>`}
      </div>`;
  return `<div class="cook2 ${all ? "all" : ""} ${s.sheet === "min" ? "min" : ""} ${s.camera ? "" : "nocam"}">
    ${feed}
    <div class="cook2-top">
      <md-filled-icon-button class="back2" data-action="nav" data-to="home" aria-label="Back">${icon("arrow_back")}</md-filled-icon-button>
      ${camChip()}
      <span class="grow"></span>
      ${sessionPill()}
    </div>
    ${alertBar()}
    ${all ? sheetAll() : sheetStep()}
  </div>`;
}

function cameraConnect() {
  const tile = (n, name, label) => `<div class="setup-tile"><span class="n">${n}</span>${icon(name)}<span class="md-typescale-label-large">${label}</span></div>`;
  return `<div class="pad2">${header("Camera", { back: state.session ? "camera" : "" })}
    <div class="stack center" style="padding-top:8px">
      <div class="big-icon">${icon("videocam")}<span class="plus">${icon("add")}</span></div>
      <h2 class="md-typescale-headline-small">Connect your camera</h2>
      <p class="md-typescale-body-large muted">It ticks off steps for you while you cook.</p>
      <div class="setup-tiles">${tile(1, "power", "Plug in")}${tile(2, "center_focus_strong", "Aim at stove")}${tile(3, "qr_code_scanner", "Scan code")}</div>
      <md-filled-button class="full" data-action="linkCamera" data-next="camera">Connect camera</md-filled-button>
      <md-text-button class="full" data-action="cookWithout">Cook without camera</md-text-button>
    </div></div>`;
}

function cameraReady() {
  return `<div class="pad2">${header("Camera", { trailing: `<md-icon-button data-action="camSettings" aria-label="Camera settings">${icon("settings")}</md-icon-button>` })}
    <div class="stack">
      <div class="feed2 still">${photo(cameraPhoto(), "Live view of the stove")}<div class="live-tag ok">${icon("videocam")}Stove cam · Linked</div></div>
      <h2 class="md-typescale-headline-small">Camera is ready</h2>
      <p class="md-typescale-body-large muted">Cook a recipe, or record a new one while you cook.</p>
      <md-filled-button class="full" data-action="nav" data-to="recipes">${icon("skillet", 'slot="icon"')}Start cooking</md-filled-button>
      <md-outlined-button class="full" data-action="recordNew">${icon("radio_button_checked", 'slot="icon"')}Record a new recipe</md-outlined-button>
    </div></div>`;
}

function cameraRecording() {
  return `<div class="pad2">${header("Recording a recipe", { back: "home" })}
    <div class="stack">
      <div class="feed2 still">${photo(cameraPhoto(), "Live stove camera")}<div class="live-tag rec"><span class="dot"></span>REC <span data-elapsed>00:00</span></div></div>
      <div class="card filled stack-sm"><span class="md-typescale-label-large">Spotted so far</span><ul class="md-typescale-body-large" data-detected style="margin:0;padding-left:20px"></ul></div>
      <md-filled-button class="full" data-action="stopRecording">${icon("stop_circle", 'slot="icon"')}Stop · Check the recipe</md-filled-button>
      <md-text-button class="full" data-action="endSession">Cancel</md-text-button>
    </div></div>`;
}

// ---------- Add a recipe (Say/Type · Photo · Video · Link) ----------
function methodBar() {
  const a = state.add2;
  const b = (id, name, label) => `<button class="method ${a.method === id ? "on" : ""}" data-action="addMethod" data-m="${id}" aria-pressed="${a.method === id}">${icon(name)}<span>${label}</span></button>`;
  return `<div class="method-bar" aria-label="How to add it">${b("say", "mic", "Say / Type")}${b("photo", "photo_camera", "Photo")}${b("video", "videocam", "Video")}${b("link", "link", "Link")}</div>`;
}

function addSay() {
  const a = state.add2;
  const listening = a.voice === "listening";
  return `<div class="stack">
    <div class="saybox ${listening ? "listening" : ""}">
      <textarea id="r-text" class="saytext" rows="7" placeholder="Your recipe will appear here.&#10;Name → ingredients → steps" aria-label="Your recipe">${esc(a.text)}</textarea>
      <button class="type-chip" data-action="typeRecipe">${icon("keyboard")}Type</button>
      ${listening ? `<div class="wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>` : ""}
    </div>
    <div class="stack-sm center">
      <div class="mic ${listening ? "listening" : ""}"><md-filled-icon-button data-action="sayRecipe" aria-label="${listening ? "Stop listening" : "Start talking"}">${icon(listening ? "stop" : "mic")}</md-filled-icon-button></div>
      <p class="md-typescale-body-large muted">${listening ? "Listening… say the name, ingredients, then the steps." : "Tap to start talking"}</p>
    </div>
    <md-filled-button id="r-review" class="full" data-action="reviewRecipe" ${a.text.trim() ? "" : "disabled"}>Done, review recipe</md-filled-button>
  </div>`;
}

function addPhoto() {
  return `<div class="stack">
    <div class="viewfinder" aria-label="Camera view"><span class="corner tl"></span><span class="corner tr"></span><span class="corner bl"></span><span class="corner br"></span>
      <span class="hint">Fit the whole page inside</span><span class="md-typescale-body-small" style="opacity:.7">[Camera view]</span></div>
    <div class="shutter-row">
      <md-text-button data-action="pickFile" data-input="photo2">${icon("photo_library", 'slot="icon"')}Photos</md-text-button>
      <button class="shutter" data-action="takePhoto" aria-label="Take photo"><span></span></button>
      <span style="width:96px"></span>
    </div>
    <p class="md-typescale-title-medium center">Take photo</p>
    <input id="photo2" type="file" accept="image/*" hidden />
  </div>`;
}

function addVideo() {
  const linked = state.cameraLinked;
  return `<div class="stack">
    <button class="card tile secondary" data-action="recordNew"><md-ripple></md-ripple>${icon("videocam")}
      <span class="md-typescale-title-large">Record while you cook</span>
      <span class="md-typescale-body-medium">The kitchen camera watches and writes down each step for you.</span>
      <span class="live-tag ${linked ? "ok" : ""}" style="position:static;margin-top:8px">${icon(linked ? "videocam" : "videocam_off")}${linked ? "Stove cam · Linked" : "Not connected · tap to connect"}</span></button>
    <md-list class="card outlined"><md-list-item type="button" data-action="pickFile" data-input="vid2">${icon("upload", 'slot="start"')}
      <div slot="headline">Upload a video</div><div slot="supporting-text">One you already recorded</div>${icon("chevron_right", 'slot="end"')}</md-list-item></md-list>
    <input id="vid2" type="file" accept="video/*" hidden />
    <p class="md-typescale-body-medium muted center">Video online? Use <b>Link</b> instead.</p>
  </div>`;
}

function addLink() {
  const a = state.add2;
  return `<div class="stack">
    <h2 class="md-typescale-title-large">Paste a website or video link</h2>
    <md-outlined-text-field id="r-link" class="full" type="url" label="Paste link here" value="${esc(a.link)}">${icon("link", 'slot="leading-icon"')}</md-outlined-text-field>
    <p class="md-typescale-body-medium muted">Recipe websites and cooking videos both work.</p>
    <md-filled-button id="r-get" class="full" data-action="getRecipe" ${a.link.trim() ? "" : "disabled"}>Get recipe</md-filled-button>
  </div>`;
}

function addBusy() {
  return `<div class="card filled stack center" style="padding:40px 16px"><md-circular-progress indeterminate style="margin:0 auto"></md-circular-progress>
    <p class="md-typescale-title-medium">${esc(state.add2.busy)}…</p></div>`;
}

// ---------- Views ----------
function partOfDay() {
  const h = new Date().getHours();
  return h < 12 ? "morning" : h < 17 ? "afternoon" : "evening";
}
function sessionTitle() {
  const s = state.session;
  if (!s) return "";
  return s.recording ? "Recording a new recipe" : s.items.map((it) => recipeById(it.id).title).join(" + ");
}

export const views2 = {
  ...v1,   // welcome, signup, needs, camera-setup (onboarding), recipes, recipe are shared

  /** Home: greeting, cooking in progress, then the recipes as photo cards. */
  home() {
    return `<div class="stack-lg" style="padding-top:16px">
        <div class="row">
          ${avatar(firstName())}
          <div class="grow"><p class="md-typescale-body-medium muted">Good ${partOfDay()},</p>
          <h2 class="md-typescale-headline-small">What are you cooking today, ${esc(firstName())}?</h2></div>
        </div>
        ${state.session ? `<button class="card primary row" data-action="resumeCooking"><md-ripple></md-ripple>${icon("skillet")}
            <span class="grow"><span class="md-typescale-title-medium">Cooking in progress</span><br /><span class="md-typescale-body-medium">${esc(sessionTitle())}</span></span>${icon("chevron_right")}</button>` : ""}
        <section class="stack-sm">
          <div class="spread"><h3 class="md-typescale-title-medium">Recipes</h3>
            <md-text-button data-action="nav" data-to="recipes">See all</md-text-button></div>
          <div class="recipe-grid">${state.recipes.map((r) => `
            <button class="card flush" data-action="openRecipe" data-id="${r.id}"><md-elevation></md-elevation><md-ripple></md-ripple>
              ${photo(r.photo, r.title)}
              <span class="body stack-sm" style="display:block"><span class="md-typescale-title-medium" style="display:block">${esc(r.title)}</span>
              <span class="md-typescale-body-small muted">${esc(fmtMinutes(r.time))}</span></span>
            </button>`).join("")}</div>
        </section>
      </div>`;
  },

  camera() {
    const s = state.session;
    if (s && s.recording) return cameraRecording();
    if (s) return cameraCooking();
    return state.cameraLinked ? cameraReady() : cameraConnect();
  },
  "camera-connect": () => cameraConnect(),

  add() {
    const a = state.add2;
    const body = a.busy ? addBusy() : { say: addSay, photo: addPhoto, video: addVideo, link: addLink }[a.method]();
    // Full-height page: the body scrolls, the method bar sits in the same spot above the nav on every input screen.
    return `<div class="add-page">
      <div class="add-head">${header("Add a recipe", { back: "home" })}</div>
      <div class="add-body stack">${body}</div>
      ${a.busy ? "" : `<div class="method-cta">${methodBar()}</div>`}
    </div>`;
  },

  check() {
    const d = state.add2.draft;
    const a = state.add2;
    const ingRow = (ing, i) => `<div class="crow"><span class="grow md-typescale-body-large">${esc(ing.text)}
        ${ing.flag ? `<span class="flag md-typescale-label-medium">${icon("help")}Check?</span>` : ""}</span>
      <md-icon-button data-action="editIng" data-i="${i}" aria-label="Change ${esc(ing.text)}">${icon("edit")}</md-icon-button></div>`;
    const stepRow = (st, i) => `<div class="crow"><span class="num">${i + 1}</span><span class="grow md-typescale-body-large">${esc(st.text)}${st.timerMinutes ? ` <span class="muted">(${esc(fmtMinutes(st.timerMinutes))})</span>` : ""}
        ${st.flag ? `<span class="flag md-typescale-label-medium">${icon("help")}Check?</span>` : ""}</span>
      <md-icon-button data-action="editStep" data-i="${i}" aria-label="Change step ${i + 1}">${icon("edit")}</md-icon-button></div>`;
    return `${header("Check your recipe", { back: "add" })}
      <div class="stack">
        <div class="spread"><p class="md-typescale-body-large muted">Tap any item to change it.</p>
          <md-outlined-button data-action="readBack" style="--md-outlined-button-container-height:44px">${icon(a.reading ? "stop" : "volume_up", 'slot="icon"')}${a.reading ? "Stop" : "Read it back"}</md-outlined-button></div>
        <section class="stack-sm"><h3 class="sec">NAME</h3>
          <div class="crow"><span class="grow md-typescale-title-large">${esc(d.title)}</span><md-icon-button data-action="editTitle" aria-label="Change the name">${icon("edit")}</md-icon-button></div></section>
        <section class="stack-sm"><h3 class="sec">INGREDIENTS · ${d.ingredients.length}</h3>
          ${d.ingredients.map(ingRow).join("")}
          <md-text-button data-action="addIng">${icon("add", 'slot="icon"')}Add ingredient</md-text-button></section>
        <section class="stack-sm"><h3 class="sec">STEPS · ${d.steps.length}</h3>
          ${d.steps.map(stepRow).join("")}
          <md-text-button data-action="addStep">${icon("add", 'slot="icon"')}Add step</md-text-button></section>
        <div class="sticky-cta"><md-filled-button class="full" data-action="saveChecked">Save recipe</md-filled-button></div>
      </div>`;
  },

  profile() {
    const s = scenario();
    const cond = state.conditionIds.map((id) => conditionById(id)).filter(Boolean);
    return `${header("Profile")}
      <div class="stack-lg">
        <div class="profile-head">
          ${avatar(firstName(), "lg")}
          <h2 class="md-typescale-headline-small">${esc(state.userName || s.persona.name)}</h2>
          <md-chip-set aria-label="What makes cooking hard">${cond.map((c) => `<md-assist-chip label="${esc(c.label)}">${icon(c.icon, 'slot="icon"')}</md-assist-chip>`).join("")}</md-chip-set>
          <p class="md-typescale-body-medium muted">${esc(s.persona.bio)}</p>
        </div>
        <section class="stack-sm">
          <h3 class="md-typescale-title-medium">What makes cooking hard</h3>
          <md-text-button data-action="changeNeeds" style="margin:-4px 0 0 -12px">${icon("refresh", 'slot="icon"')}Redo the quiz</md-text-button>
          ${state.constraints.length ? state.constraints.map((c) => `<div class="need-row card outlined">
              <span class="grow"><span class="md-typescale-body-large">${esc(c.title)}</span><br /><span class="md-typescale-body-small muted">${esc(c.detail)}</span></span>
              <md-icon-button data-action="editConstraint" data-id="${c.id}" aria-label="Edit ${esc(c.title)}">${icon("edit")}</md-icon-button>
              <md-icon-button data-action="deleteConstraint" data-id="${c.id}" aria-label="Delete ${esc(c.title)}">${icon("delete")}</md-icon-button></div>`).join("")
            : `<div class="card filled empty">${icon("info")}<p class="md-typescale-body-large">Nothing listed. Simplified recipes are turned off until you add something.</p></div>`}
          <md-text-button data-action="addConstraint">${icon("add", 'slot="icon"')}Add something</md-text-button>
        </section>
        <section class="stack-sm"><h3 class="md-typescale-title-medium">Tools that help</h3>
          ${s.tools.map((t) => { const rule = ruleForTool(t); return `<div class="tool-card card outlined">
            ${toolTile(rule)}
            <div class="grow stack-sm" style="--gap:4px">
              <span class="md-typescale-title-medium">${esc(t.name)}</span>
              <span class="md-typescale-body-medium muted">${esc(t.why)}</span>
              <md-outlined-button data-action="learnTool" data-tool="${esc(t.name)}" style="--md-outlined-button-container-height:44px;align-self:flex-start">${icon(!rule || rule.mode === "watch" ? "play_circle" : "photo_library", 'slot="icon"')}${esc(learnLabel(rule))}</md-outlined-button>
            </div></div>`; }).join("")}
        </section>
        <md-text-button class="full" data-action="restart">Log out & restart demo</md-text-button>
      </div>`;
  },
};

// For actions2: the sample a facilitator's browser falls back to when speech recognition isn't available.
export const SAMPLE_SPOKEN_RECIPE = "Sheet-pan lemon chicken. Chicken thighs, baby potatoes, pre-cut vegetable mix, oil, bottled lemon juice, thyme. Preheat the oven to 425. Spread the veggies and potatoes on the pan. Lay the chicken on top, add oil, lemon juice and thyme. Roast for 35 minutes. Check the chicken is cooked.";
export { activityOf };
