const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createServer, readState } = require("../server");

async function withServer(fn, options = {}) {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "focus-planner-"));
  const publicDir = path.join(tempDir, "public");
  const dataFile = path.join(tempDir, "data", "app.json");
  await fs.mkdir(publicDir, { recursive: true });
  await fs.writeFile(path.join(publicDir, "index.html"), "<!doctype html><title>Test</title>", "utf8");

  const server = createServer({ dataFile, publicDir, passcode: options.passcode });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function request(route, options = {}) {
    const response = await fetch(`${baseUrl}${route}`, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    const payload = await response.json();
    return { response, payload };
  }

  try {
    await fn({ request, dataFile });
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

test("loads default state when no data file exists", async () => {
  await withServer(async ({ request }) => {
    const { response, payload } = await request("/api/state");

    assert.equal(response.status, 200);
    assert.deepEqual(payload.tasks, []);
    assert.deepEqual(payload.sessions, []);
    assert.equal(payload.settings.defaultFocusMinutes, 25);
    assert.equal(payload.settings.shortBreakMinutes, 5);
  });
});

test("creates tasks and rejects blank titles", async () => {
  await withServer(async ({ request }) => {
    const invalid = await request("/api/tasks", {
      method: "POST",
      body: JSON.stringify({ title: "   " }),
    });
    assert.equal(invalid.response.status, 400);
    assert.match(invalid.payload.error, /title/i);

    const created = await request("/api/tasks", {
      method: "POST",
      body: JSON.stringify({ title: "Draft launch plan", notes: "Outline the first version" }),
    });

    assert.equal(created.response.status, 201);
    assert.equal(created.payload.task.title, "Draft launch plan");
    assert.equal(created.payload.task.notes, "Outline the first version");
    assert.equal(created.payload.task.status, "active");
    assert.equal(created.payload.state.tasks.length, 1);
  });
});

test("updates, completes, and deletes tasks", async () => {
  await withServer(async ({ request }) => {
    const created = await request("/api/tasks", {
      method: "POST",
      body: JSON.stringify({ title: "Read notes" }),
    });
    const taskId = created.payload.task.id;

    const updated = await request(`/api/tasks/${taskId}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "Read meeting notes", status: "completed" }),
    });
    assert.equal(updated.response.status, 200);
    assert.equal(updated.payload.task.title, "Read meeting notes");
    assert.equal(updated.payload.task.status, "completed");
    assert.ok(updated.payload.task.completedAt);

    const deleted = await request(`/api/tasks/${taskId}`, { method: "DELETE" });
    assert.equal(deleted.response.status, 200);
    assert.equal(deleted.payload.state.tasks.length, 0);
  });
});

test("creates sessions for existing tasks and persists state", async () => {
  await withServer(async ({ request, dataFile }) => {
    const created = await request("/api/tasks", {
      method: "POST",
      body: JSON.stringify({ title: "Implement timer" }),
    });

    const session = await request("/api/sessions", {
      method: "POST",
      body: JSON.stringify({
        taskId: created.payload.task.id,
        durationMinutes: 25,
        startedAt: "2026-06-01T09:00:00.000Z",
        endedAt: "2026-06-01T09:25:00.000Z",
      }),
    });

    assert.equal(session.response.status, 201);
    assert.equal(session.payload.session.durationMinutes, 25);
    assert.equal(session.payload.session.taskId, created.payload.task.id);

    const persisted = await readState(dataFile);
    assert.equal(persisted.tasks.length, 1);
    assert.equal(persisted.sessions.length, 1);
  });
});

test("rejects invalid sessions and updates settings", async () => {
  await withServer(async ({ request }) => {
    const invalidSession = await request("/api/sessions", {
      method: "POST",
      body: JSON.stringify({ durationMinutes: 0 }),
    });
    assert.equal(invalidSession.response.status, 400);
    assert.match(invalidSession.payload.error, /duration/i);

    const settings = await request("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ defaultFocusMinutes: 45, shortBreakMinutes: 10 }),
    });
    assert.equal(settings.response.status, 200);
    assert.equal(settings.payload.settings.defaultFocusMinutes, 45);
    assert.equal(settings.payload.settings.shortBreakMinutes, 10);

    const invalidSettings = await request("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ defaultFocusMinutes: 500 }),
    });
    assert.equal(invalidSettings.response.status, 400);
  });
});

test("requires passcode when configured", async () => {
  await withServer(async ({ request }) => {
    const missing = await request("/api/state");
    assert.equal(missing.response.status, 401);

    const wrong = await request("/api/state", {
      headers: { "X-Focus-Passcode": "wrong" },
    });
    assert.equal(wrong.response.status, 401);

    const state = await request("/api/state", {
      headers: { "X-Focus-Passcode": "secret" },
    });
    assert.equal(state.response.status, 200);

    const created = await request("/api/tasks", {
      method: "POST",
      headers: { "X-Focus-Passcode": "secret" },
      body: JSON.stringify({ title: "Private task" }),
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.payload.task.title, "Private task");
  }, { passcode: "secret" });
});
