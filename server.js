const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID, timingSafeEqual } = require("node:crypto");

const PORT = Number(process.env.PORT || 3000);
const DATA_FILE = path.join(__dirname, "data", "app.json");
const PUBLIC_DIR = path.join(__dirname, "public");
const PASSCODE_HEADER = "x-focus-passcode";

const DEFAULT_SETTINGS = {
  defaultFocusMinutes: 25,
  shortBreakMinutes: 5,
};

const CONTENT_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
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

async function readState(dataFile = DATA_FILE) {
  try {
    const body = await fs.readFile(dataFile, "utf8");
    return normalizeState(JSON.parse(body));
  } catch (error) {
    if (error.code === "ENOENT") {
      return createInitialState();
    }
    throw error;
  }
}

async function writeState(state, dataFile = DATA_FILE) {
  await fs.mkdir(path.dirname(dataFile), { recursive: true });
  const tempFile = `${dataFile}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tempFile, `${JSON.stringify(normalizeState(state), null, 2)}\n`, "utf8");
  await fs.rename(tempFile, dataFile);
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function sendError(res, statusCode, message) {
  sendJson(res, statusCode, { error: message });
}

function getConfiguredPasscode(options = {}) {
  const passcode = options.passcode ?? process.env.FOCUS_PASSCODE ?? "";
  return typeof passcode === "string" ? passcode.trim() : "";
}

function safeEquals(left, right) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function isAuthorized(req, options = {}) {
  const configuredPasscode = getConfiguredPasscode(options);
  if (!configuredPasscode) {
    return true;
  }

  const submittedPasscode = typeof req.headers[PASSCODE_HEADER] === "string" ? req.headers[PASSCODE_HEADER].trim() : "";
  return Boolean(submittedPasscode) && safeEquals(submittedPasscode, configuredPasscode);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";

    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(Object.assign(new Error("Request body is too large"), { statusCode: 413 }));
        req.destroy();
      }
    });

    req.on("end", () => {
      if (!body.trim()) {
        resolve({});
        return;
      }

      try {
        const parsed = JSON.parse(body);
        if (!isPlainObject(parsed)) {
          reject(Object.assign(new Error("Request body must be a JSON object"), { statusCode: 400 }));
          return;
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error("Request body must be valid JSON"), { statusCode: 400 }));
      }
    });

    req.on("error", reject);
  });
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

async function handleApi(req, res, pathname, dataFile, options = {}) {
  if (!isAuthorized(req, options)) {
    sendError(res, 401, "Passcode required");
    return;
  }

  const state = await readState(dataFile);

  if (req.method === "GET" && pathname === "/api/state") {
    sendJson(res, 200, state);
    return;
  }

  if (req.method === "POST" && pathname === "/api/tasks") {
    const body = await readRequestBody(req);
    const result = validateTaskInput(body);
    if (result.error) {
      sendError(res, 400, result.error);
      return;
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
    await writeState(state, dataFile);
    sendJson(res, 201, { task, state });
    return;
  }

  const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
  if (taskMatch && req.method === "PATCH") {
    const body = await readRequestBody(req);
    const task = state.tasks.find((item) => item.id === decodeURIComponent(taskMatch[1]));
    if (!task) {
      sendError(res, 404, "Task not found");
      return;
    }

    const result = validateTaskInput(body, { partial: true });
    if (result.error) {
      sendError(res, 400, result.error);
      return;
    }

    const wasCompleted = task.status === "completed";
    Object.assign(task, result.changes, { updatedAt: new Date().toISOString() });
    if (Object.hasOwn(result.changes, "status")) {
      task.completedAt = result.changes.status === "completed" ? task.completedAt || task.updatedAt : null;
    } else if (wasCompleted) {
      task.completedAt = task.completedAt || task.updatedAt;
    }

    await writeState(state, dataFile);
    sendJson(res, 200, { task, state });
    return;
  }

  if (taskMatch && req.method === "DELETE") {
    const taskId = decodeURIComponent(taskMatch[1]);
    const nextTasks = state.tasks.filter((item) => item.id !== taskId);
    if (nextTasks.length === state.tasks.length) {
      sendError(res, 404, "Task not found");
      return;
    }

    state.tasks = nextTasks;
    await writeState(state, dataFile);
    sendJson(res, 200, { state });
    return;
  }

  if (req.method === "POST" && pathname === "/api/sessions") {
    const body = await readRequestBody(req);
    const duration = validatePositiveMinutes(body.durationMinutes, "Session duration");
    if (duration.error) {
      sendError(res, 400, duration.error);
      return;
    }

    const taskId = typeof body.taskId === "string" && body.taskId.trim() ? body.taskId.trim() : null;
    if (taskId && !state.tasks.some((task) => task.id === taskId)) {
      sendError(res, 400, "Session task does not exist");
      return;
    }

    const status = body.status || "completed";
    if (!["completed", "canceled"].includes(status)) {
      sendError(res, 400, "Session status must be completed or canceled");
      return;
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
    await writeState(state, dataFile);
    sendJson(res, 201, { session, state });
    return;
  }

  if (req.method === "PATCH" && pathname === "/api/settings") {
    const body = await readRequestBody(req);
    const changes = {};

    if (Object.hasOwn(body, "defaultFocusMinutes")) {
      const result = validatePositiveMinutes(body.defaultFocusMinutes, "Default focus minutes");
      if (result.error) {
        sendError(res, 400, result.error);
        return;
      }
      changes.defaultFocusMinutes = result.minutes;
    }

    if (Object.hasOwn(body, "shortBreakMinutes")) {
      const result = validatePositiveMinutes(body.shortBreakMinutes, "Short break minutes");
      if (result.error) {
        sendError(res, 400, result.error);
        return;
      }
      changes.shortBreakMinutes = result.minutes;
    }

    state.settings = { ...state.settings, ...changes };
    await writeState(state, dataFile);
    sendJson(res, 200, { settings: state.settings, state });
    return;
  }

  sendError(res, 404, "API route not found");
}

function getStaticPath(pathname, publicDir) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const resolved = path.resolve(publicDir, `.${decodeURIComponent(requested)}`);
  const root = path.resolve(publicDir);
  const relativePath = path.relative(root, resolved);
  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    return null;
  }
  return resolved;
}

async function serveStatic(req, res, pathname, publicDir) {
  if (!["GET", "HEAD"].includes(req.method)) {
    sendError(res, 405, "Method not allowed");
    return;
  }

  const filePath = getStaticPath(pathname, publicDir);
  if (!filePath) {
    sendError(res, 403, "Forbidden");
    return;
  }

  try {
    const content = await fs.readFile(filePath);
    res.writeHead(200, {
      "Content-Type": CONTENT_TYPES[path.extname(filePath)] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(req.method === "HEAD" ? undefined : content);
  } catch (error) {
    if (error.code === "ENOENT") {
      sendError(res, 404, "File not found");
      return;
    }
    throw error;
  }
}

function createServer(options = {}) {
  const dataFile = options.dataFile || DATA_FILE;
  const publicDir = options.publicDir || PUBLIC_DIR;

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      if (url.pathname.startsWith("/api/")) {
        await handleApi(req, res, url.pathname, dataFile, options);
      } else {
        await serveStatic(req, res, url.pathname, publicDir);
      }
    } catch (error) {
      const statusCode = error.statusCode || 500;
      sendError(res, statusCode, statusCode === 500 ? "Internal server error" : error.message);
    }
  });
}

if (require.main === module) {
  createServer().listen(PORT, () => {
    console.log(`Focus Planner running at http://localhost:${PORT}`);
  });
}

module.exports = {
  createInitialState,
  createServer,
  getConfiguredPasscode,
  isAuthorized,
  normalizeState,
  readState,
  writeState,
};
