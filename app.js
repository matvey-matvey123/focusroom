/* FocusRoom — помодоро-таймер, задачи и статистика фокуса.
   Полностью клиентское приложение: без аккаунта и сервера.
   Все данные хранятся только в localStorage этого браузера. */

(function () {
  "use strict";

  var STORE = "focusroom_v1";
  var RADIUS = 118;
  var CIRC = 2 * Math.PI * RADIUS;
  var WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];

  var DEFAULTS = {
    settings: {
      focus: 25,
      short: 5,
      long: 15,
      longEvery: 4,
      sound: true,
      autoStart: false,
      theme: "dark"
    },
    timer: { mode: "focus", total: 1500, remaining: 1500, running: false, endAt: null, round: 0 },
    tasks: [],
    sessions: [],
    activeTaskId: null
  };

  var state = loadState();
  var filter = "all";
  var ticker = null;
  var audioCtx = null;

  /* ---------------- helpers ---------------- */

  function byId(id) { return document.getElementById(id); }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function clamp(value, min, max) {
    var n = Number(value);
    if (!isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  function fmtTime(seconds) {
    var sec = Math.max(0, Math.round(seconds));
    return pad2(Math.floor(sec / 60)) + ":" + pad2(sec % 60);
  }

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function dateKey(date) {
    var d = date || new Date();
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function durationFor(mode, settings) {
    if (mode === "short") return settings.short * 60;
    if (mode === "long") return settings.long * 60;
    return settings.focus * 60;
  }

  function modeName(mode) {
    if (mode === "short") return "Короткий перерыв";
    if (mode === "long") return "Длинный перерыв";
    return "Фокус";
  }

  function findTask(id) {
    for (var i = 0; i < state.tasks.length; i++) {
      if (state.tasks[i].id === id) return state.tasks[i];
    }
    return null;
  }

  /* ---------------- storage ---------------- */

  function loadState() {
    var raw = null;
    try { raw = JSON.parse(localStorage.getItem(STORE) || "null"); } catch (e) { raw = null; }
    var src = raw && typeof raw === "object" ? raw : {};

    var loaded = {
      settings: Object.assign({}, DEFAULTS.settings, src.settings || {}),
      timer: Object.assign({}, DEFAULTS.timer, src.timer || {}),
      tasks: Array.isArray(src.tasks) ? src.tasks : [],
      sessions: Array.isArray(src.sessions) ? src.sessions : [],
      activeTaskId: typeof src.activeTaskId === "string" ? src.activeTaskId : null
    };

    var s = loaded.settings;
    var t = loaded.timer;

    s.focus = Math.round(clamp(s.focus, 1, 120));
    s.short = Math.round(clamp(s.short, 1, 60));
    s.long = Math.round(clamp(s.long, 1, 120));
    s.longEvery = Math.round(clamp(s.longEvery, 2, 8));
    s.sound = s.sound !== false;
    s.autoStart = s.autoStart === true;
    s.theme = s.theme === "light" ? "light" : "dark";

    if (["focus", "short", "long"].indexOf(t.mode) === -1) t.mode = "focus";
    t.round = Math.max(0, Math.round(Number(t.round) || 0));
    t.total = clamp(t.total, 1, 7200);
    t.remaining = clamp(t.remaining, 0, 7200);
    t.running = t.running === true && !!t.endAt;
    if (!t.running) t.endAt = null;

    if (!src.timer) {
      t.total = durationFor(t.mode, s);
      t.remaining = t.total;
    }

    loaded.tasks = loaded.tasks.map(function (task) {
      return {
        id: String(task && task.id || uid()),
        text: String(task && task.text || "").slice(0, 140),
        done: !!(task && task.done),
        pomos: Math.max(0, Math.round(Number(task && task.pomos) || 0)),
        created: Number(task && task.created) || Date.now()
      };
    }).filter(function (task) { return task.text; });

    loaded.sessions = loaded.sessions.map(function (session) {
      return {
        date: String(session && session.date || ""),
        minutes: Math.max(0, Number(session && session.minutes) || 0),
        ts: Number(session && session.ts) || 0
      };
    }).filter(function (session) { return session.date && session.minutes > 0; });

    var activeExists = loaded.tasks.some(function (task) { return task.id === loaded.activeTaskId; });
    if (!activeExists) loaded.activeTaskId = null;

    return loaded;
  }

  function saveState() {
    try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { /* приватный режим / переполнение */ }
  }

  /* ---------------- timer ---------------- */

  function startTicker() {
    stopTicker();
    ticker = setInterval(tick, 250);
  }

  function stopTicker() {
    if (ticker) {
      clearInterval(ticker);
      ticker = null;
    }
  }

  function tick() {
    var t = state.timer;
    if (!t.running) { stopTicker(); return; }
    var remaining = Math.max(0, Math.ceil((t.endAt - Date.now()) / 1000));
    if (remaining !== t.remaining) {
      t.remaining = remaining;
      renderTimer();
      if (remaining <= 0) completeSession(false);
    }
  }

  function ensureAudio() {
    if (audioCtx) return audioCtx;
    try {
      var AudioCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtor) return null;
      audioCtx = new AudioCtor();
    } catch (e) {
      audioCtx = null;
    }
    return audioCtx;
  }

  function beep(count) {
    if (!state.settings.sound) return;
    var ctx = ensureAudio();
    if (!ctx) return;
    try {
      if (ctx.state === "suspended") ctx.resume();
      var start = ctx.currentTime + 0.02;
      for (var i = 0; i < count; i++) {
        var at = start + i * 0.22;
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(660, at);
        osc.frequency.exponentialRampToValueAtTime(990, at + 0.12);
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.2, at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.17);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(at);
        osc.stop(at + 0.2);
      }
    } catch (e) { /* звук не критичен */ }
  }

  function startTimer() {
    var t = state.timer;
    if (t.running) return;
    if (t.remaining <= 0) t.remaining = t.total || durationFor(t.mode, state.settings);
    t.running = true;
    t.endAt = Date.now() + t.remaining * 1000;
    ensureAudio();
    startTicker();
    saveState();
    renderTimer();
  }

  function pauseTimer() {
    var t = state.timer;
    if (!t.running) return;
    t.remaining = Math.max(0, Math.ceil((t.endAt - Date.now()) / 1000));
    t.running = false;
    t.endAt = null;
    stopTicker();
    saveState();
    renderTimer();
  }

  function resetTimer() {
    var t = state.timer;
    stopTicker();
    t.running = false;
    t.endAt = null;
    t.total = durationFor(t.mode, state.settings);
    t.remaining = t.total;
    saveState();
    renderTimer();
  }

  function skipTimer() {
    var t = state.timer;
    stopTicker();
    t.running = false;
    t.endAt = null;
    if (t.mode === "focus") {
      setMode(((t.round + 1) % state.settings.longEvery === 0) ? "long" : "short");
    } else {
      setMode("focus");
    }
    saveState();
    renderAll();
  }

  function setMode(mode) {
    var t = state.timer;
    t.mode = mode;
    t.total = durationFor(mode, state.settings);
    t.remaining = t.total;
    t.running = false;
    t.endAt = null;
  }

  function recordFocus(seconds, when) {
    var d = when ? new Date(when) : new Date();
    state.sessions.push({
      date: dateKey(d),
      minutes: seconds / 60,
      ts: d.getTime()
    });
    if (state.sessions.length > 2000) state.sessions = state.sessions.slice(-2000);
  }

  function completeSession(quiet) {
    stopTicker();
    var t = state.timer;
    var finishedFocus = t.mode === "focus";
    var finishedAt = t.endAt || Date.now();

    t.running = false;
    t.endAt = null;
    t.remaining = 0;

    if (finishedFocus) {
      recordFocus(t.total, finishedAt);
      if (state.activeTaskId) {
        var task = findTask(state.activeTaskId);
        if (task) task.pomos += 1;
      }
      t.round += 1;
      setMode((t.round % state.settings.longEvery === 0) ? "long" : "short");
    } else {
      setMode("focus");
    }

    saveState();
    if (!quiet) {
      beep(finishedFocus ? 3 : 2);
      if (state.settings.autoStart) startTimer();
    }
    renderAll();
  }

  /* ---------------- render: timer ---------------- */

  function renderTimer() {
    var t = state.timer;

    byId("timeDisplay").textContent = fmtTime(t.remaining);
    byId("modeLabel").textContent = modeName(t.mode) + (t.running ? " · идёт" : "");
    byId("timerPanel").setAttribute("data-mode", t.mode);

    var ring = byId("ringProgress");
    var fraction = t.total > 0 ? t.remaining / t.total : 0;
    ring.style.strokeDashoffset = String(CIRC * (1 - fraction));

    byId("startBtn").textContent = t.running ? "Пауза" : (t.remaining < t.total ? "Продолжить" : "Старт");
    byId("roundInfo").textContent = "Завершено помодоро: " + t.round;

    var modeButtons = document.querySelectorAll(".mode-btn[data-mode]");
    for (var i = 0; i < modeButtons.length; i++) {
      var active = modeButtons[i].getAttribute("data-mode") === t.mode;
      modeButtons[i].classList.toggle("is-active", active);
      modeButtons[i].setAttribute("aria-pressed", String(active));
    }

    var perCycle = state.settings.longEvery;
    var filled = t.round % perCycle;
    if (t.round > 0 && filled === 0) filled = perCycle;
    var dots = "";
    for (var j = 0; j < perCycle; j++) {
      dots += '<span class="dot' + (j < filled ? " on" : "") + '"></span>';
    }
    byId("roundDots").innerHTML = dots;

    if (t.running) {
      document.title = fmtTime(t.remaining) + " · " + modeName(t.mode) + " — FocusRoom";
    } else {
      document.title = "FocusRoom — помодоро, задачи и статистика";
    }
  }

  function renderActiveTask() {
    var host = byId("activeTaskBar");
    var task = state.activeTaskId ? findTask(state.activeTaskId) : null;
    if (!task) {
      host.innerHTML = '<span class="muted">Выберите задачу, чтобы считать по ней помодоро.</span>';
      return;
    }
    host.innerHTML =
      '<span class="active-label">Сейчас:</span> <b>' + esc(task.text) + "</b>" +
      (task.pomos ? ' <span class="task-pomos">🍅 ' + task.pomos + "</span>" : "") +
      ' <button class="link-btn" id="clearActive" type="button">снять</button>';
  }

  /* ---------------- render: tasks ---------------- */

  function renderTasks() {
    var list = byId("taskList");
    var shown = state.tasks.filter(function (task) {
      if (filter === "active") return !task.done;
      if (filter === "done") return task.done;
      return true;
    });

    list.innerHTML = shown.map(function (task) {
      var classes = "task" + (task.done ? " is-done" : "") + (task.id === state.activeTaskId ? " is-active" : "");
      return '<li class="' + classes + '" data-id="' + esc(task.id) + '">' +
        '<button class="task-check" type="button" data-act="toggle" aria-pressed="' + task.done + '" aria-label="Отметить выполненной">' +
        (task.done ? "✓" : "") + "</button>" +
        '<button class="task-title" type="button" data-act="select" title="Выбрать для таймера">' + esc(task.text) + "</button>" +
        (task.pomos ? '<span class="task-pomos" title="Завершённых помодоро по задаче">🍅 ' + task.pomos + "</span>" : "") +
        '<button class="task-del" type="button" data-act="del" aria-label="Удалить задачу">✕</button>' +
        "</li>";
    }).join("");

    var empty = byId("taskEmpty");
    empty.hidden = shown.length > 0;
    empty.textContent = state.tasks.length === 0
      ? "Пока нет задач. Добавьте первую и запустите фокус."
      : "В этом фильтре пусто.";

    var doneCount = state.tasks.filter(function (task) { return task.done; }).length;
    byId("taskCount").textContent = doneCount + " / " + state.tasks.length + " готово";

    renderActiveTask();
  }

  /* ---------------- render: stats ---------------- */

  function streakDays() {
    var days = {};
    state.sessions.forEach(function (session) { days[session.date] = true; });

    var cursor = new Date();
    if (!days[dateKey(cursor)]) cursor.setDate(cursor.getDate() - 1);

    var count = 0;
    while (days[dateKey(cursor)] && count < 3650) {
      count += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    return count;
  }

  function renderStats() {
    var today = dateKey();
    var todayMinutes = 0;
    var todayCount = 0;
    var totalMinutes = 0;

    state.sessions.forEach(function (session) {
      totalMinutes += session.minutes;
      if (session.date === today) {
        todayMinutes += session.minutes;
        todayCount += 1;
      }
    });

    byId("statTodayMin").textContent = String(Math.round(todayMinutes));
    byId("statTodayPomos").textContent = String(todayCount);
    byId("statStreak").textContent = String(streakDays());
    byId("statTotal").textContent = String(Math.round(totalMinutes));

    var days = [];
    var max = 1;
    for (var i = 6; i >= 0; i--) {
      var d = new Date();
      d.setDate(d.getDate() - i);
      var key = dateKey(d);
      var minutes = 0;
      state.sessions.forEach(function (session) {
        if (session.date === key) minutes += session.minutes;
      });
      days.push({ key: key, minutes: minutes, label: WEEKDAYS[d.getDay()] });
      if (minutes > max) max = minutes;
    }

    byId("chart").innerHTML = days.map(function (day) {
      var height = Math.max(3, Math.round(day.minutes / max * 100));
      return '<div class="bar-col' + (day.key === today ? " is-today" : "") + '">' +
        '<div class="bar-wrap"><div class="bar" style="height:' + height + '%" title="' + Math.round(day.minutes) + ' мин"></div></div>' +
        '<span class="bar-val">' + Math.round(day.minutes) + "</span>" +
        '<span class="bar-label">' + day.label + "</span>" +
        "</div>";
    }).join("");
  }

  /* ---------------- render: settings ---------------- */

  function renderSettings() {
    var s = state.settings;
    byId("setFocus").value = s.focus;
    byId("setShort").value = s.short;
    byId("setLong").value = s.long;
    byId("setLongEvery").value = s.longEvery;
    byId("setAuto").checked = s.autoStart;

    var soundBtn = byId("soundBtn");
    soundBtn.textContent = s.sound ? "🔊" : "🔇";
    soundBtn.setAttribute("aria-pressed", String(s.sound));
    soundBtn.setAttribute("aria-label", s.sound ? "Выключить звук" : "Включить звук");

    var themeBtn = byId("themeBtn");
    themeBtn.textContent = s.theme === "light" ? "☀️" : "🌙";
    themeBtn.setAttribute("aria-label", s.theme === "light" ? "Тёмная тема" : "Светлая тема");
  }

  function applyTheme() {
    document.documentElement.setAttribute("data-theme", state.settings.theme);
  }

  function renderAll() {
    renderTimer();
    renderTasks();
    renderStats();
    renderSettings();
  }

  /* ---------------- events ---------------- */

  function bind() {
    byId("startBtn").addEventListener("click", function () {
      if (state.timer.running) pauseTimer();
      else startTimer();
    });
    byId("resetBtn").addEventListener("click", resetTimer);
    byId("skipBtn").addEventListener("click", skipTimer);

    var modeSwitch = document.querySelector(".mode-switch");
    modeSwitch.addEventListener("click", function (event) {
      var button = event.target.closest("button[data-mode]");
      if (!button) return;
      stopTicker();
      setMode(button.getAttribute("data-mode"));
      saveState();
      renderAll();
    });

    byId("taskForm").addEventListener("submit", function (event) {
      event.preventDefault();
      var input = byId("taskInput");
      var text = input.value.trim();
      if (!text) return;
      var task = { id: uid(), text: text.slice(0, 140), done: false, pomos: 0, created: Date.now() };
      state.tasks.push(task);
      if (!state.activeTaskId) state.activeTaskId = task.id;
      input.value = "";
      saveState();
      renderTasks();
    });

    byId("taskList").addEventListener("click", function (event) {
      var button = event.target.closest("button[data-act]");
      if (!button) return;
      var row = button.closest("li[data-id]");
      if (!row) return;
      var id = row.getAttribute("data-id");
      var task = findTask(id);
      if (!task) return;

      var action = button.getAttribute("data-act");
      if (action === "toggle") {
        task.done = !task.done;
      } else if (action === "select") {
        state.activeTaskId = state.activeTaskId === id ? null : id;
      } else if (action === "del") {
        state.tasks = state.tasks.filter(function (item) { return item.id !== id; });
        if (state.activeTaskId === id) state.activeTaskId = null;
      } else {
        return;
      }
      saveState();
      renderTasks();
    });

    byId("taskFilters").addEventListener("click", function (event) {
      var button = event.target.closest("button[data-filter]");
      if (!button) return;
      filter = button.getAttribute("data-filter");
      var chips = byId("taskFilters").querySelectorAll(".chip");
      for (var i = 0; i < chips.length; i++) {
        chips[i].classList.toggle("is-active", chips[i] === button);
      }
      renderTasks();
    });

    byId("activeTaskBar").addEventListener("click", function (event) {
      if (event.target.id === "clearActive") {
        state.activeTaskId = null;
        saveState();
        renderTasks();
      }
    });

    var durationFields = ["setFocus", "setShort", "setLong", "setLongEvery"];
    durationFields.forEach(function (id) {
      byId(id).addEventListener("change", function () {
        var s = state.settings;
        s.focus = Math.round(clamp(byId("setFocus").value, 1, 120));
        s.short = Math.round(clamp(byId("setShort").value, 1, 60));
        s.long = Math.round(clamp(byId("setLong").value, 1, 120));
        s.longEvery = Math.round(clamp(byId("setLongEvery").value, 2, 8));

        byId("setFocus").value = s.focus;
        byId("setShort").value = s.short;
        byId("setLong").value = s.long;
        byId("setLongEvery").value = s.longEvery;

        if (!state.timer.running) {
          state.timer.total = durationFor(state.timer.mode, s);
          state.timer.remaining = state.timer.total;
        }
        saveState();
        renderTimer();
      });
    });

    byId("setAuto").addEventListener("change", function () {
      state.settings.autoStart = byId("setAuto").checked;
      saveState();
    });

    byId("soundBtn").addEventListener("click", function () {
      state.settings.sound = !state.settings.sound;
      saveState();
      renderSettings();
      if (state.settings.sound) beep(1);
    });

    byId("themeBtn").addEventListener("click", function () {
      state.settings.theme = state.settings.theme === "light" ? "dark" : "light";
      applyTheme();
      saveState();
      renderSettings();
    });

    byId("resetDataBtn").addEventListener("click", function () {
      var ok = window.confirm("Удалить все задачи, статистику и историю? Настройки останутся.");
      if (!ok) return;
      stopTicker();
      state.tasks = [];
      state.sessions = [];
      state.activeTaskId = null;
      state.timer.round = 0;
      setMode("focus");
      saveState();
      renderAll();
    });

    document.addEventListener("keydown", function (event) {
      var target = event.target;
      var tag = (target && target.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || (target && target.isContentEditable)) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      if (event.code === "Space" || event.key === " ") {
        event.preventDefault();
        if (state.timer.running) pauseTimer();
        else startTimer();
      } else if (event.key === "r" || event.key === "R" || event.key === "к" || event.key === "К") {
        resetTimer();
      } else if (event.key === "s" || event.key === "S" || event.key === "ы" || event.key === "Ы") {
        skipTimer();
      }
    });
  }

  /* ---------------- init ---------------- */

  function init() {
    applyTheme();
    byId("ringProgress").style.strokeDasharray = String(CIRC);
    bind();

    if (state.timer.running && state.timer.endAt) {
      if (state.timer.endAt <= Date.now()) {
        state.timer.remaining = 0;
        completeSession(true);
      } else {
        state.timer.remaining = Math.max(1, Math.ceil((state.timer.endAt - Date.now()) / 1000));
        startTicker();
      }
    }

    renderAll();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
