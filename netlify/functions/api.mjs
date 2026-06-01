import { randomUUID, timingSafeEqual } from "node:crypto";
import { getStore } from "@netlify/blobs";

const STORE_NAME = "focus-planner";
const STATE_KEY = "state";
const PASSCODE_HEADER = "x-focus-passcode";

const DEFAULT_SETTINGS = {
  defaultFocusMinutes: 25,
  shortBreakMinutes: 5,
};

function createInitialState() {
  return {
    tasks: [],
    sessions: [],
    settings: { ...DEFAULT_SETTINGS },
  };
}

function normalizeState(raw) {
  return {
    tasks: Array.isArray(raw?.tasks) ? raw.tasks : [],
    sessions: Array.isArray(raw?.sessions) ? raw.sessions : [],
    settings: {
      ...DEFAULT_SETTINGS,
      ...(raw?.settings && typeof raw.settings === "object" ? raw.settings : {}),
    },
  };
}

async function readState() {
  const store = getStore(STORE_NAME);
  const saved = await store.get(STATE_KEY, { type: "json", consistency: "strong" });
  return saved ? normalizeState(saved) : createInitialState();
}

async function writeState(state) {
  const store = getStore(STORE_NAME);
  await store.setJSON(STATE_KEY, normalizeState(state));
}

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function errorResponse(status, message) {
  return jsonResponse(status, { error: message });
}

function getConfiguredPasscode() {
  const passcode = process.env.FOCUS_PASSCODE || "";
  return typeof passcode === "string" ? passcode.trim() : "";
}

function safeEquals(left, right) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function isAuthorized(request) {
  const configuredPasscode = getConfiguredPasscode();
  if (!configuredPasscode) {
    return true;
  }

  const submittedPasscode = request.headers.get(PASSCODE_HEADER)?.trim() || "";
  return Boolean(submittedPasscode) && safeEquals(submittedPasscode, configuredPasscode);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function readRequestBody(request) {
  const text = await request.text();
  if (!text.trim()) {
    return {};
  }

  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw Object.assign(new Error("Request body must be valid JSON"), { statusCode: 400 });
  }

  if (!isPlainObject(body)) {
    throw Object.assign(new Error("Request body must be a JSON object"), { statusCode: 400 });
  }

  return body;
}

function cleanText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function validateTaskInput(body, { partial = false } = {}) {
  const changes = {};

  if (!partial || Object.hasOwn(body, "title")) {
    const title = cleanText(body.title);
    if (!title) {
      return { error: "Task title is required" };
    }
    if (title.length > 120) {
      return { error: "Task title must be 120 characters or fewer" };
    }
    changes.title = title;
  }

  if (!partial || Object.hasOwn(body, "notes")) {
    const notes = cleanText(body.notes);
    if (notes.length > 1000) {
      return { error: "Task notes must be 1000 characters or fewer" };
    }
    changes.notes = notes;
  }

  if (Object.hasOwn(body, "status")) {
    if (!["active", "completed"].includes(body.status)) {
      return { error: "Task status must be active or completed" };
    }
    changes.status = body.status;
  }

  return { changes };
}

function validatePositiveMinutes(value, label) {
  const minutes = Number(value);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 240) {
    return { error: `${label} must be a whole number between 1 and 240` };
  }
  return { minutes };
}

function getApiPath(request, context) {
  if (context?.params?.splat) {
    return `/api/${context.params.splat}`;
  }

  const pathname = new URL(request.url).pathname;
  if (pathname.startsWith("/.netlify/functions/api/")) {
    return `/api/${pathname.slice("/.netlify/functions/api/".length)}`;
  }
  if (pathname === "/.netlify/functions/api") {
    return "/api/state";
  }
  return pathname;
}

async function handleApi(request, context) {
  const pathname = getApiPath(request, context);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }

  if (!isAuthorized(request)) {
    return errorResponse(401, "Passcode required");
  }

  const state = await readState();

  if (request.method === "GET" && pathname === "/api/state") {
    return jsonResponse(200, state);
  }

  if (request.method === "POST" && pathname === "/api/tasks") {
    const body = await readRequestBody(request);
    const result = validateTaskInput(body);
    if (result.error) {
      return errorResponse(400, result.error);
    }

    const now = new Date().toISOString();
    const task = {
      id: randomUUID(),
      title: result.changes.title,
      notes: result.changes.notes,
      status: "active",
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };

    state.tasks.unshift(task);
    await writeState(state);
    return jsonResponse(201, { task, state });
  }

  const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);

  if (taskMatch && request.method === "PATCH") {
    const body = await readRequestBody(request);
    const task = state.tasks.find((item) => item.id === decodeURIComponent(taskMatch[1]));
    if (!task) {
      return errorResponse(404, "Task not found");
    }

    const result = validateTaskInput(body, { partial: true });
    if (result.error) {
      return errorResponse(400, result.error);
    }

    const wasCompleted = task.status === "completed";
    Object.assign(task, result.changes, { updatedAt: new Date().toISOString() });
    if (Object.hasOwn(result.changes, "status")) {
      task.completedAt = result.changes.status === "completed" ? task.completedAt || task.updatedAt : null;
    } else if (wasCompleted) {
      task.completedAt = task.completedAt || task.updatedAt;
    }

    await writeState(state);
    return jsonResponse(200, { task, state });
  }

  if (taskMatch && request.method === "DELETE") {
    const taskId = decodeURIComponent(taskMatch[1]);
    const nextTasks = state.tasks.filter((item) => item.id !== taskId);
    if (nextTasks.length === state.tasks.length) {
      return errorResponse(404, "Task not found");
    }

    state.tasks = nextTasks;
    await writeState(state);
    return jsonResponse(200, { state });
  }

  if (request.method === "POST" && pathname === "/api/sessions") {
    const body = await readRequestBody(request);
    const duration = validatePositiveMinutes(body.durationMinutes, "Session duration");
    if (duration.error) {
      return errorResponse(400, duration.error);
    }

    const taskId = typeof body.taskId === "string" && body.taskId.trim() ? body.taskId.trim() : null;
    if (taskId && !state.tasks.some((task) => task.id === taskId)) {
      return errorResponse(400, "Session task does not exist");
    }

    const status = body.status || "completed";
    if (!["completed", "canceled"].includes(status)) {
      return errorResponse(400, "Session status must be completed or canceled");
    }

    const now = new Date().toISOString();
    const session = {
      id: randomUUID(),
      taskId,
      durationMinutes: duration.minutes,
      startedAt: typeof body.startedAt === "string" && body.startedAt ? body.startedAt : now,
      endedAt: typeof body.endedAt === "string" && body.endedAt ? body.endedAt : now,
      status,
    };

    state.sessions.unshift(session);
    await writeState(state);
    return jsonResponse(201, { session, state });
  }

  if (request.method === "PATCH" && pathname === "/api/settings") {
    const body = await readRequestBody(request);
    const changes = {};

    if (Object.hasOwn(body, "defaultFocusMinutes")) {
      const result = validatePositiveMinutes(body.defaultFocusMinutes, "Default focus minutes");
      if (result.error) {
        return errorResponse(400, result.error);
      }
      changes.defaultFocusMinutes = result.minutes;
    }

    if (Object.hasOwn(body, "shortBreakMinutes")) {
      const result = validatePositiveMinutes(body.shortBreakMinutes, "Short break minutes");
      if (result.error) {
        return errorResponse(400, result.error);
      }
      changes.shortBreakMinutes = result.minutes;
    }

    state.settings = { ...state.settings, ...changes };
    await writeState(state);
    return jsonResponse(200, { settings: state.settings, state });
  }

  return errorResponse(404, "API route not found");
}

export default async function handler(request, context) {
  try {
    return await handleApi(request, context);
  } catch (error) {
    const status = error.statusCode || 500;
    return errorResponse(status, status === 500 ? "Internal server error" : error.message);
  }
}
