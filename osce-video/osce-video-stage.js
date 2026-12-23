/* NeoClinIQ OSCE SI Tutor — 9-channel video presentation layer.
   Zero-new-payment: pre-recorded persona loops (speaking / listening / thinking states),
   existing voice/text engine unchanged. No lip-sync vendor. Paid-subscriber gate,
   case engine, hidden info, curveball and scoring are NOT touched by this file. */
(function () {
  "use strict";
  var BASE = "/osce-video/videos/";
  // 9 PEBC channels -> default channel persona (same 9 videos as the announcement)
  var CHANNELS = {
    minor_ailments:               { label: "1 · Minor Ailments",                persona: "youngman24" },
    otc_recommendations:          { label: "2 · OTC Recommendations",           persona: "sara34" },
    natural_product_inquiries:    { label: "3 · Natural Health Products",       persona: "margaret72" },
    rx_dispensary:                { label: "4 · Prescription Dispensing",       persona: "caregiver38" },
    rx_counselling:               { label: "5 · Prescription Counselling",      persona: "mike58" },
    healthcare_provider_inquiries:{ label: "6 · Healthcare Provider Inquiries", persona: "drlee45" },
    rx_patient_inquiries:         { label: "7 · Patient Prescription Inquiries",persona: "olderman78" },
    rx_validation:                { label: "8 · Prescription Validation",       persona: "pharmwoman40" },
    referral_scope:               { label: "9 · Referral & Scope",              persona: "malenurse36" }
  };
  var PERSONAS = [
    { id: "youngman24",   age: 24, gender: "man",   role: "patient" },
    { id: "sara34",       age: 34, gender: "woman", role: "patient" },
    { id: "margaret72",   age: 72, gender: "woman", role: "patient" },
    { id: "caregiver38",  age: 38, gender: "woman", role: "caregiver" },
    { id: "mike58",       age: 58, gender: "man",   role: "patient" },
    { id: "drlee45",      age: 45, gender: "man",   role: "prescriber" },
    { id: "olderman78",   age: 78, gender: "man",   role: "patient" },
    { id: "pharmwoman40", age: 40, gender: "woman", role: "pharmacist" },
    { id: "malenurse36",  age: 36, gender: "man",   role: "nurse" }
  ];
  function pickPersona(channelId, role, gender, age) {
    var ch = CHANNELS[channelId];
    var pool = PERSONAS.slice();
    // exact role first when the encounter is with a provider/caregiver
    if (role && role !== "patient") {
      var byRole = pool.filter(function (p) { return p.role === role; });
      if (byRole.length) pool = byRole;
    } else {
      var patients = pool.filter(function (p) { return p.role === "patient" || p.role === "caregiver"; });
      if (patients.length) pool = patients;
    }
    if (gender) {
      var byGender = pool.filter(function (p) { return p.gender === gender; });
      if (byGender.length) pool = byGender;
    }
    pool.sort(function (a, b) {
      var da = Math.abs(a.age - (age || 45)) - (ch && a.id === ch.persona ? 12 : 0);
      var db = Math.abs(b.age - (age || 45)) - (ch && b.id === ch.persona ? 12 : 0);
      return da - db;
    });
    return pool[0];
  }
  // expose for tests
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { CHANNELS: CHANNELS, PERSONAS: PERSONAS, pickPersona: pickPersona };
    return;
  }

  function $(id) { return document.getElementById(id); }
  var stage = $("osce-video-stage");
  if (!stage) return;
  var video = $("osce-video-el"), channelEl = $("osce-video-channel"), stateEl = $("osce-video-state");
  var currentId = null;

  function setState(state, label) {
    stage.dataset.state = state;
    stateEl.lastChild.textContent = label;
    if (state === "speaking") { video.playbackRate = 1; video.play().catch(function(){}); }
    else if (state === "listening") { video.playbackRate = 0.4; video.play().catch(function(){}); }
    else if (state === "thinking") { video.pause(); }
    else { video.playbackRate = 0.4; video.play().catch(function(){}); }
  }
  function refreshPersona() {
    var freeCriterion = new URLSearchParams(location.search).get("free");
    var criterion = (freeCriterion && CHANNELS[freeCriterion]) ? freeCriterion
      : (($("osce-criterion") || {}).value || "rx_counselling");
    var ch = CHANNELS[criterion] || CHANNELS.rx_counselling;
    channelEl.textContent = ch.label;
    var nameText = ($("live-name") || {}).textContent || "";
    var roleText = (($("live-role-label") || {}).textContent || "").toLowerCase();
    var ageMatch = nameText.match(/·\s*(\d{1,3})\s*·/);
    var age = ageMatch ? +ageMatch[1] : null;
    var gender = /woman|female/i.test(nameText) ? "woman" : /·\s*man\b|male/i.test(nameText) ? "man" : null;
    var channelRole = { healthcare_provider_inquiries: "prescriber", rx_validation: "pharmacist", referral_scope: "nurse" }[criterion];
    var role = channelRole || (/prescriber|physician|doctor/.test(roleText) ? "prescriber"
      : /pharmacist/.test(roleText) ? "pharmacist"
      : /nurse/.test(roleText) ? "nurse"
      : /caregiver/.test(roleText) ? "caregiver" : "patient");
    // Free stations: lock inside character to the outside card persona for that channel.
    // Otherwise channel default wins until a real station profile (name+age) is loaded.
    var persona = (freeCriterion && CHANNELS[freeCriterion])
      ? PERSONAS.filter(function (p) { return p.id === ch.persona; })[0]
      : age ? pickPersona(criterion, role, gender, age)
                      : PERSONAS.filter(function (p) { return p.id === ch.persona; })[0];
    if (persona && persona.id !== currentId) {
      currentId = persona.id;
      video.poster = BASE + persona.id + ".jpg";
      video.src = BASE + persona.id + ".mp4";
      video.load();
      setState(stage.dataset.state || "idle", stateEl.lastChild.textContent || "Ready");
    }
  }
  function refreshState() {
    var status = (($("live-status") || {}).textContent || "").toLowerCase();
    var audio = $("live-audio");
    if (audio && !audio.paused && !audio.ended) return setState("speaking", "Speaking");
    if (/speaking/.test(status)) return setState("speaking", "Speaking");
    if (/thinking|preparing/.test(status)) return setState("thinking", "Thinking…");
    if (/listening/.test(status)) return setState("listening", "Listening");
    if (/door note|read the instructions/.test(status)) return setState("idle", "Door note");
    return setState("idle", "Ready");
  }
  ["osce-criterion", "live-name", "live-role-label"].forEach(function (id) {
    var el = $(id); if (!el) return;
    new MutationObserver(refreshPersona).observe(el, { childList: true, characterData: true, subtree: true });
    el.addEventListener("change", refreshPersona);
  });
  var statusEl = $("live-status");
  if (statusEl) new MutationObserver(refreshState).observe(statusEl, { childList: true, characterData: true, subtree: true });
  var audioEl = $("live-audio");
  if (audioEl) ["play", "pause", "ended"].forEach(function (ev) { audioEl.addEventListener(ev, refreshState); });

  // Local preview only (never on production host): lets Ahmed approve screenshots.
  if (/^(127\.0\.0\.1|localhost)$/.test(location.hostname) &&
      new URLSearchParams(location.search).get("osce-video-preview") === "1") {
    var app = $("app"); if (app) app.classList.remove("hidden");
    var gate = $("gate"); if (gate) gate.textContent = "PREVIEW ONLY — paid-subscriber gate unchanged in production.";
    var crit = $("osce-criterion");
    if (crit) { crit.disabled = false; crit.value = new URLSearchParams(location.search).get("channel") || "rx_counselling"; }
    var nm = $("live-name"); if (nm) nm.textContent = "Mike · 58 · man";
    var rp = $("live-reply"); if (rp) rp.textContent = "Hi, I'm Mike. My blood pressure pills ran out three days ago, and I've had a headache since yesterday.";
    var st = $("live-status"); if (st) st.textContent = "Listening — speak naturally.";
  }
  refreshPersona(); refreshState();
})();
