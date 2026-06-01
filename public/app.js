const state = {
  tasks: [],
  sessions: [],
  settings: {
    defaultFocusMinutes: 25,
    shortBreakMinutes: 5,
  },
};

const PASSCODE_STORAGE_KEY = "focusPlannerPasscode";

let activeTaskId = null;
let editingTaskId = null;
let timerMode = "idle";
let remainingSeconds = state.settings.defaultFocusMinutes * 60;
let intervalId = null;
let sessionStartedAt = null;
let authPasscode = window.localStorage.getItem(PASSCODE_STORAGE_KEY) || "";

const elements = {
  activeTaskTitle: document.querySelector("#activeTaskTitle"),
  authForm: document.querySelector("#authForm"),
  authGate: document.querySelector("#authGate"),
  breakMinutes: document.querySelector("#breakMinutes"),
  completedTasks: document.querySelector("#completedTasks"),
  completeSessionButton: document.querySelector("#completeSessionButton"),
  focusMinutes: document.querySelector("#focusMinutes"),
  lockButton: document.querySelector("#lockButton"),
  passcodeInput: document.querySelector("#passcodeInput"),
  refreshButton: document.querySelector("#refreshButton"),
  resetButton: document.querySelector("#resetButton"),
  sessionCount: document.querySelector("#sessionCount"),
  sessionHistory: document.querySelector("#sessionHistory"),
  startPauseButton: document.querySelector("#startPauseButton"),
  taskForm: document.querySelector("#taskForm"),
  taskList: document.querySelector("#taskList"),
  taskNotes: document.querySelector("#taskNotes"),
  taskTitle: document.querySelector("#taskTitle"),
  timerDisplay: document.querySelector("#timerDisplay"),
  toast: document.querySelector("#toast"),
  totalMinutes: document.querySelector("#totalMinutes"),
};

function formatDuration(seconds) {
  const minutes = Math.floor(seconds / 60);
  const nextSeconds = seconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(nextSeconds).padStart(2, "0")}`;
}

function formatDate(value) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

function currentFocusSeconds() {
  return Number(state.settings.defaultFocusMinutes || 25) * 60;
}

function getTask(taskId) {
  return state.tasks.find((task) => task.id === taskId) || null;
}

function setState(nextState) {
  state.tasks = Array.isArray(nextState.tasks) ? nextState.tasks : [];
  state.sessions = Array.isArray(nextState.sessions) ? nextState.sessions : [];
  state.settings = { ...state.settings, ...(nextState.settings || {}) };

  if (!activeTaskId || !getTask(activeTaskId)) {
    activeTaskId = state.tasks.find((task) => task.status !== "completed")?.id || null;
  }

  elements.focusMinutes.value = state.settings.defaultFocusMinutes;
  elements.breakMinutes.value = state.settings.shortBreakMinutes;

  if (timerMode === "idle") {
    remainingSeconds = currentFocusSeconds();
  }

  render();
}

async function api(path, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(authPasscode ? { "X-Focus-Passcode": authPasscode } : {}),
    ...(options.headers || {}),
  };

  const response = await fetch(path, {
    headers,
    ...options,
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || "Request failed");
    error.status = response.status;
    if (response.status === 401) {
      clearStoredPasscode();
      showAuthGate();
    }
    throw error;
  }
  return payload;
}

function setStoredPasscode(passcode) {
  authPasscode = passcode.trim();
  window.localStorage.setItem(PASSCODE_STORAGE_KEY, authPasscode);
}

function clearStoredPasscode() {
  authPasscode = "";
  window.localStorage.removeItem(PASSCODE_STORAGE_KEY);
}

function showAuthGate() {
  document.body.classList.add("is-locked");
  elements.passcodeInput.value = "";
  window.setTimeout(() => elements.passcodeInput.focus(), 0);
}

function hideAuthGate() {
  document.body.classList.remove("is-locked");
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("is-visible");
  window.clearTimeout(showToast.timeoutId);
  showToast.timeoutId = window.setTimeout(() => {
    elements.toast.classList.remove("is-visible");
  }, 2600);
}

function taskSessionCount(taskId) {
  return state.sessions.filter((session) => session.taskId === taskId && session.status === "completed").length;
}

function renderStats() {
  const completedMinutes = state.sessions
    .filter((session) => session.status === "completed")
    .reduce((total, session) => total + Number(session.durationMinutes || 0), 0);
  const completedTasks = state.tasks.filter((task) => task.status === "completed").length;

  elements.totalMinutes.textContent = completedMinutes;
  elements.completedTasks.textContent = completedTasks;
  elements.sessionCount.textContent = state.sessions.length;
}

function renderTasks() {
  if (!state.tasks.length) {
    elements.taskList.innerHTML = '<div class="empty-state">Add a task to start your first focus session.</div>';
    return;
  }

  elements.taskList.innerHTML = state.tasks
    .map((task) => {
      if (editingTaskId === task.id) {
        return `
          <article class="task-card" data-task-id="${task.id}">
            <form class="edit-form" data-action="save-edit">
              <label>
                <span>Task</span>
                <input name="title" maxlength="120" value="${escapeHtml(task.title)}" required>
              </label>
              <label>
                <span>Notes</span>
                <textarea name="notes" maxlength="1000" rows="3">${escapeHtml(task.notes || "")}</textarea>
              </label>
              <div class="task-actions">
                <button class="primary-button" type="submit">Save</button>
                <button class="secondary-button" type="button" data-action="cancel-edit">Cancel</button>
              </div>
            </form>
          </article>
        `;
      }

      const isCompleted = task.status === "completed";
      const classes = [
        "task-card",
        activeTaskId === task.id ? "is-active" : "",
        isCompleted ? "is-completed" : "",
      ].filter(Boolean).join(" ");
      const sessions = taskSessionCount(task.id);
      const doneLabel = isCompleted ? "Reopen" : "Done";

      return `
        <article class="${classes}" data-task-id="${task.id}">
          <div class="task-main">
            <div class="task-title-row">
              <h3 class="task-title">${escapeHtml(task.title)}</h3>
              <span class="task-meta">${isCompleted ? "Completed" : "Active"}</span>
            </div>
            ${task.notes ? `<p class="task-notes">${escapeHtml(task.notes)}</p>` : ""}
            <span class="task-meta">${sessions} focus ${sessions === 1 ? "session" : "sessions"}</span>
          </div>
          <div class="task-actions">
            <button class="secondary-button" type="button" data-action="select">Select</button>
            <button class="secondary-button" type="button" data-action="edit">Edit</button>
            <button class="secondary-button" type="button" data-action="toggle">${doneLabel}</button>
            <button class="danger-button" type="button" data-action="delete">Delete</button>
          </div>
        </article>
      `;
    })
    .join("");
}

function renderTimer() {
  const activeTask = getTask(activeTaskId);
  elements.activeTaskTitle.textContent = activeTask ? activeTask.title : "No task selected";
  elements.timerDisplay.textContent = formatDuration(remainingSeconds);
  elements.startPauseButton.textContent = timerMode === "running" ? "Pause" : timerMode === "paused" ? "Resume" : "Start";
}

function renderSessions() {
  const recent = state.sessions.slice(0, 8);
  if (!recent.length) {
    elements.sessionHistory.innerHTML = '<div class="empty-state">Completed focus sessions will appear here.</div>';
    return;
  }

  elements.sessionHistory.innerHTML = recent
    .map((session) => {
      const task = getTask(session.taskId);
      return `
        <article class="session-item">
          <div>
            <strong>${escapeHtml(task?.title || "Untitled focus")}</strong>
            <br>
            <small>${formatDate(session.endedAt)} &middot; ${escapeHtml(session.status)}</small>
          </div>
          <span>${session.durationMinutes}m</span>
        </article>
      `;
    })
    .join("");
}

function render() {
  renderStats();
  renderTasks();
  renderTimer();
  renderSessions();
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

async function loadState() {
  const nextState = await api("/api/state");
  setState(nextState);
  hideAuthGate();
}

async function saveSettings() {
  const defaultFocusMinutes = Number(elements.focusMinutes.value);
  const shortBreakMinutes = Number(elements.breakMinutes.value);
  const payload = await api("/api/settings", {
    method: "PATCH",
    body: JSON.stringify({ defaultFocusMinutes, shortBreakMinutes }),
  });
  setState(payload.state);
  showToast("Settings saved");
}

function stopTimer() {
  window.clearInterval(intervalId);
  intervalId = null;
}

function startTimer() {
  if (timerMode === "idle") {
    sessionStartedAt = new Date().toISOString();
    remainingSeconds = remainingSeconds || currentFocusSeconds();
  }

  timerMode = "running";
  stopTimer();
  intervalId = window.setInterval(() => {
    remainingSeconds = Math.max(remainingSeconds - 1, 0);
    renderTimer();
    if (remainingSeconds === 0) {
      completeSession();
    }
  }, 1000);
  renderTimer();
}

function pauseTimer() {
  timerMode = "paused";
  stopTimer();
  renderTimer();
}

function resetTimer() {
  stopTimer();
  timerMode = "idle";
  sessionStartedAt = null;
  remainingSeconds = currentFocusSeconds();
  renderTimer();
}

async function completeSession() {
  const elapsedSeconds = currentFocusSeconds() - remainingSeconds;
  const durationMinutes = Math.max(1, Math.round(elapsedSeconds / 60) || Number(state.settings.defaultFocusMinutes));
  const startedAt = sessionStartedAt || new Date(Date.now() - durationMinutes * 60 * 1000).toISOString();
  const endedAt = new Date().toISOString();

  stopTimer();
  timerMode = "idle";
  sessionStartedAt = null;

  const payload = await api("/api/sessions", {
    method: "POST",
    body: JSON.stringify({
      taskId: activeTaskId,
      durationMinutes,
      startedAt,
      endedAt,
      status: "completed",
    }),
  });

  setState(payload.state);
  resetTimer();
  showToast("Session completed");
}

elements.taskForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const title = elements.taskTitle.value;
  const notes = elements.taskNotes.value;

  try {
    const payload = await api("/api/tasks", {
      method: "POST",
      body: JSON.stringify({ title, notes }),
    });
    elements.taskForm.reset();
    activeTaskId = payload.task.id;
    setState(payload.state);
    showToast("Task added");
  } catch (error) {
    showToast(error.message);
  }
});

elements.taskList.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;

  const card = event.target.closest("[data-task-id]");
  const task = card ? getTask(card.dataset.taskId) : null;
  const action = button.dataset.action;
  if (!task) return;

  try {
    if (action === "select") {
      activeTaskId = task.id;
      render();
      showToast("Task selected");
    }

    if (action === "edit") {
      editingTaskId = task.id;
      renderTasks();
    }

    if (action === "cancel-edit") {
      editingTaskId = null;
      renderTasks();
    }

    if (action === "toggle") {
      const payload = await api(`/api/tasks/${encodeURIComponent(task.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ status: task.status === "completed" ? "active" : "completed" }),
      });
      setState(payload.state);
      showToast(task.status === "completed" ? "Task reopened" : "Task completed");
    }

    if (action === "delete") {
      const payload = await api(`/api/tasks/${encodeURIComponent(task.id)}`, { method: "DELETE" });
      if (activeTaskId === task.id) {
        activeTaskId = null;
      }
      setState(payload.state);
      showToast("Task deleted");
    }
  } catch (error) {
    showToast(error.message);
  }
});

elements.taskList.addEventListener("submit", async (event) => {
  const form = event.target.closest("form[data-action='save-edit']");
  if (!form) return;
  event.preventDefault();

  const card = form.closest("[data-task-id]");
  const formData = new FormData(form);

  try {
    const payload = await api(`/api/tasks/${encodeURIComponent(card.dataset.taskId)}`, {
      method: "PATCH",
      body: JSON.stringify({
        title: formData.get("title"),
        notes: formData.get("notes"),
      }),
    });
    editingTaskId = null;
    setState(payload.state);
    showToast("Task updated");
  } catch (error) {
    showToast(error.message);
  }
});

elements.startPauseButton.addEventListener("click", () => {
  try {
    if (timerMode === "running") {
      pauseTimer();
    } else {
      startTimer();
    }
  } catch (error) {
    showToast(error.message);
  }
});

elements.resetButton.addEventListener("click", resetTimer);

elements.completeSessionButton.addEventListener("click", () => {
  completeSession().catch((error) => showToast(error.message));
});

elements.focusMinutes.addEventListener("change", () => {
  saveSettings().catch((error) => {
    elements.focusMinutes.value = state.settings.defaultFocusMinutes;
    showToast(error.message);
  });
});

elements.breakMinutes.addEventListener("change", () => {
  saveSettings().catch((error) => {
    elements.breakMinutes.value = state.settings.shortBreakMinutes;
    showToast(error.message);
  });
});

elements.refreshButton.addEventListener("click", () => {
  loadState()
    .then(() => showToast("Data refreshed"))
    .catch((error) => showToast(error.message));
});

elements.authForm.addEventListener("submit", (event) => {
  event.preventDefault();
  setStoredPasscode(elements.passcodeInput.value);
  loadState()
    .then(() => showToast("Unlocked"))
    .catch((error) => {
      clearStoredPasscode();
      showAuthGate();
      showToast(error.status === 401 ? "Incorrect passcode" : error.message);
    });
});

elements.lockButton.addEventListener("click", () => {
  clearStoredPasscode();
  showAuthGate();
  showToast("Locked");
});

loadState().catch((error) => {
  if (error.status !== 401) {
    showToast(error.message);
  }
});
