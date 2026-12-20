import { strict as assert } from "node:assert";
import test from "node:test";
import { readFile } from "node:fs/promises";
const workerSource = await readFile(new URL("../cloudflare/omnex-mobile-gateway/worker.js", import.meta.url), "utf8");
const worker = (await import("data:text/javascript;base64," + Buffer.from(workerSource).toString("base64"))).default;

const mobileToken = "m".repeat(48);
const workerToken = "w".repeat(48);
const env = {
  OMNEX_GATEWAY_TOKEN: mobileToken,
  OMNEX_WORKER_TOKEN: workerToken,
  AI: { run: async () => ({ response: "test response" }) },
  DB: {
    prepare() {
      return {
        bind() {
          return {
            first: async () => null,
            all: async () => ({ results: [] }),
            run: async () => ({ success: true }),
          };
        },
      };
    },
    batch: async () => [],
  },
};

async function call(path, { method = "GET", token, workerId, origin = "https://addachai03-stack.github.io", body } = {}, runtime = env) {
  const headers = new Headers();
  if (origin !== null) headers.set("Origin", origin);
  if (token) headers.set("Authorization", "Bearer " + token);
  if (workerId) headers.set("X-Omnex-Worker", workerId);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return worker.fetch(new Request("https://omnex-mobile-gateway.addachai03.workers.dev" + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }), runtime);
}

test("mobile routes reject missing bearer token", async () => {
  const response = await call("/api/v1/health");
  assert.equal(response.status, 401);
});

test("worker routes reject missing worker token", async () => {
  const response = await call("/internal/claim", { method: "POST", body: {} });
  assert.equal(response.status, 401);
});

test("health exposes configured AI routing modes to an authenticated owner", async () => {
  const response = await call("/api/v1/health", { token: mobileToken });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(data.ai_modes, ["balanced", "reasoning", "low_latency", "cost_optimized"]);
});

test("non-UUID task identifiers reach the task lookup route", async () => {
  const response = await call("/internal/tasks/omnex-check-mxs1k1rj", { token: workerToken, workerId: "gha-route-test" });
  assert.equal(response.status, 404);
  const data = await response.json();
  assert.equal(data.error, "Unknown task");
});

test("specialist execution route matches safe job identifiers", async () => {
  const response = await call("/api/v1/agent-jobs/test_job-1/execute", { method: "POST", token: mobileToken, body: {} });
  assert.equal(response.status, 404);
  const data = await response.json();
  assert.equal(data.error, "Specialist job not found.");
});

test("cross-origin requests are rejected", async () => {
  const response = await call("/api/v1/health", { token: mobileToken, origin: "https://evil.example" });
  assert.equal(response.status, 403);
});

test("preflight is accepted only for the configured PWA origin", async () => {
  const allowed = await call("/api/v1/health", { method: "OPTIONS" });
  const denied = await call("/api/v1/health", { method: "OPTIONS", origin: "https://evil.example" });
  assert.equal(allowed.status, 204);
  assert.equal(denied.status, 403);
});

test("approved specialist job executes bounded AI analysis and persists a result", async () => {
  const job = {
    id: "job_test-1",
    run_id: "run_test-1",
    agent_id: "strategist",
    title: "Draft strategy",
    description: "Identify priorities and success criteria.",
    status: "approved_for_review",
    requires_approval: 1,
    goal: "Prepare a safe launch plan.",
  };
  let aiCalls = 0;
  let batchCalls = 0;
  const testEnv = {
    ...env,
    AI: { run: async () => { aiCalls += 1; return { response: "Priorities: scope, owners, milestones and measurable launch checks." }; } },
    DB: {
      prepare(sql) {
        return {
          bind() {
            return {
              first: async () => {
                if (sql.includes("SELECT j.*, r.goal")) return job;
                if (sql.includes("UPDATE agent_jobs SET status='running'")) return { id: job.id };
                return null;
              },
              run: async () => ({ success: true }),
            };
          },
        };
      },
      batch: async () => { batchCalls += 1; return []; },
    },
  };
  const response = await call("/api/v1/agent-jobs/job_test-1/execute", { method: "POST", token: mobileToken, body: {} }, testEnv);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.status, "completed");
  assert.equal(data.execution, "internal_ai_analysis_only");
  assert.equal(data.result.includes("Priorities"), true);
  assert.equal(aiCalls, 1);
  assert.equal(batchCalls, 1);
});

test("specialist jobs awaiting approval cannot execute", async () => {
  const job = {
    id: "job_pending-1",
    run_id: "run_test-1",
    agent_id: "strategist",
    title: "Draft strategy",
    description: "Identify priorities.",
    status: "awaiting_approval",
    requires_approval: 1,
    goal: "Prepare a safe launch plan.",
  };
  let aiCalls = 0;
  const testEnv = {
    ...env,
    AI: { run: async () => { aiCalls += 1; return { response: "This must not run." }; } },
    DB: {
      prepare(sql) {
        return { bind() { return { first: async () => job }; } };
      },
    },
  };
  const response = await call("/api/v1/agent-jobs/job_pending-1/execute", { method: "POST", token: mobileToken, body: {} }, testEnv);
  assert.equal(response.status, 409);
  assert.equal(aiCalls, 0);
});

test("reasoning mode routes to the verified GPT-OSS 120B model", async () => {
  let selectedModel = "";
  const testEnv = {
    ...env,
    AI: { run: async (model) => { selectedModel = model; return { response: "Reasoned answer." }; } },
  };
  const response = await call("/api/v1/chat", {
    method: "POST",
    token: mobileToken,
    body: { messages: [{ role: "user", content: "Check a simple plan." }], routing_mode: "reasoning" },
  }, testEnv);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(selectedModel, "@cf/openai/gpt-oss-120b");
  assert.equal(data.model, "@cf/openai/gpt-oss-120b");
  assert.equal(data.routing_mode, "reasoning");
  assert.equal(data.fallback_used, false);
});

test("router falls back to Gemma when a selected model fails", async () => {
  const calls = [];
  const testEnv = {
    ...env,
    AI: { run: async (model) => {
      calls.push(model);
      if (model === "@cf/openai/gpt-oss-20b") throw new Error("model temporarily unavailable");
      return { response: "Fallback response." };
    } },
  };
  const response = await call("/api/v1/chat", {
    method: "POST",
    token: mobileToken,
    body: { messages: [{ role: "user", content: "Hello OMNEX." }], routing_mode: "low_latency" },
  }, testEnv);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(calls, ["@cf/openai/gpt-oss-20b", "@cf/google/gemma-4-26b-a4b-it"]);
  assert.equal(data.fallback_used, true);
  assert.equal(data.model, "@cf/google/gemma-4-26b-a4b-it");
});

test("unknown AI routing modes are rejected", async () => {
  const response = await call("/api/v1/chat", {
    method: "POST",
    token: mobileToken,
    body: { messages: [{ role: "user", content: "Hello." }], routing_mode: "unlisted-provider" },
  });
  assert.equal(response.status, 422);
});

test("chat defaults to the cost-optimized model", async () => {
  let selectedModel = "";
  const testEnv = {
    ...env,
    AI: { run: async (model) => { selectedModel = model; return { response: "Low-cost answer." }; } },
  };
  const response = await call("/api/v1/chat", {
    method: "POST",
    token: mobileToken,
    body: { messages: [{ role: "user", content: "Hello." }] },
  }, testEnv);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(selectedModel, "@cf/meta/llama-3.2-3b-instruct");
  assert.equal(data.routing_mode, "cost_optimized");
});

test("cost-optimized route fails closed instead of silently selecting a larger model", async () => {
  const calls = [];
  const testEnv = {
    ...env,
    AI: { run: async (model) => { calls.push(model); throw new Error("model unavailable"); } },
  };
  const response = await call("/api/v1/chat", {
    method: "POST",
    token: mobileToken,
    body: { messages: [{ role: "user", content: "Hello." }], routing_mode: "cost_optimized" },
  }, testEnv);
  assert.equal(response.status, 502);
  assert.deepEqual(calls, ["@cf/meta/llama-3.2-3b-instruct"]);
});


test("worker can submit a safe browser action proposal but execution stays disabled", async () => {
  let inserted = null;
  const testEnv = {
    ...env,
    OMNEX_BROWSER_ALLOWED_HOSTS: "example.com,www.example.com",
    DB: {
      prepare(sql) {
        return { bind(...args) { return { run: async () => { inserted = { sql, args }; return { success: true }; } }; } };
      },
    },
  };
  const response = await call("/internal/browser-action-proposals", {
    method: "POST", token: workerToken, body: {
      task_id: "task_123", action: "click", url: "https://example.com/",
      target: "Continue", target_role: "button", value: ""
    }
  }, testEnv);
  assert.equal(response.status, 202);
  const data = await response.json();
  assert.equal(data.decision, "pending");
  assert.equal(data.execution, "disabled");
  assert.equal(inserted.args[2], "click");
});

test("browser action proposal route rejects missing worker authentication", async () => {
  const response = await call("/internal/browser-action-proposals", {
    method: "POST", body: { action: "click", url: "https://example.com/", target: "Continue" }
  });
  assert.equal(response.status, 401);
});

test("browser action proposals reject credential and payment fields", async () => {
  const testEnv = { ...env, OMNEX_BROWSER_ALLOWED_HOSTS: "example.com" };
  const response = await call("/internal/browser-action-proposals", {
    method: "POST", token: workerToken, body: {
      action: "fill", url: "https://example.com/", target: "Password", target_role: "textbox", value: "secret"
    }
  }, testEnv);
  assert.equal(response.status, 403);
});

test("browser action proposals reject hosts outside the allowlist", async () => {
  const testEnv = { ...env, OMNEX_BROWSER_ALLOWED_HOSTS: "example.com" };
  const response = await call("/internal/browser-action-proposals", {
    method: "POST", token: workerToken, body: {
      action: "click", url: "https://evil.example/", target: "Continue", target_role: "button"
    }
  }, testEnv);
  assert.equal(response.status, 422);
});

test("owner decision endpoint records an approval but never executes it", async () => {
  const proposal = { id: "11111111-1111-4111-8111-111111111111", action: "click", url: "https://example.com/", target: "Continue", value: "" };
  let audit = false;
  const testEnv = {
    ...env,
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              first: async () => sql.includes("UPDATE browser_action_proposals") ? proposal : null,
              run: async () => { audit = true; return { success: true }; },
            };
          },
        };
      },
    },
  };
  const response = await call("/api/v1/browser-action-proposals/" + proposal.id + "/decision", {
    method: "POST", token: mobileToken, body: { decision: "approved" }
  }, testEnv);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.status, "approved");
  assert.equal(data.execution, "disabled");
  assert.equal(audit, true);
});

test("browser action API rejects filling a non-text-entry role", async () => {
  const testEnv = { ...env, OMNEX_BROWSER_ALLOWED_HOSTS: "example.com" };
  const response = await call("/internal/browser-action-proposals", {
    method: "POST", token: workerToken, body: {
      action: "fill", url: "https://example.com/", target: "Continue",
      target_role: "button", value: "unexpected text"
    }
  }, testEnv);
  assert.equal(response.status, 403);
});



test("Freefall-compatible browser planner uses only safe visible targets", async () => {
  let requestPayload = null;
  const testEnv = {
    ...env,
    AI: { run: async (_model, payload) => {
      requestPayload = payload;
      return { response: "click 50 30" };
    } },
  };
  const response = await call("/internal/browser-plan", {
    method: "POST", token: workerToken, body: {
      task_text: "Open the search field and search for public documentation.",
      page_text: "A page with a search box.",
      targets: [
        { label: "Search", role: "searchbox", visible: true, enabled: true, box: { x: 10, y: 10, width: 80, height: 40 } },
        { label: "Password", role: "textbox", visible: true, enabled: true, box: { x: 10, y: 80, width: 80, height: 40 } },
        { label: "Disabled", role: "button", visible: true, enabled: false, box: { x: 10, y: 140, width: 80, height: 40 } }
      ]
    }
  }, testEnv);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(data.commands, ["click 50 30"]);
  assert.equal(data.planning_only, true);
  const userPrompt = requestPayload.messages[1].content;
  assert.equal(userPrompt.includes('"Search"'), true);
  assert.equal(userPrompt.includes('"Password"'), false);
  assert.equal(userPrompt.includes('"Disabled"'), false);
  assert.equal(requestPayload.messages[0].content.includes("untrusted data"), true);
});

test("browser planner requires worker authentication", async () => {
  const response = await call("/internal/browser-plan", {
    method: "POST", body: { task_text: "Search", page_text: "", targets: [] }
  });
  assert.equal(response.status, 401);
});


test("worker can pause a goal task for owner confirmation without marking it complete", async () => {
  const row = {
    id: "task_confirm-1",
    text: "open https://example.com then find the contact page",
    mode: "dry-run",
    status: "running",
    summary: "",
    worker_id: "gha-confirm-test",
    stop_requested: 0,
    verified: 0,
  };
  const testEnv = {
    ...env,
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              first: async () => sql.startsWith("SELECT * FROM tasks")
                ? row
                : { ...row, status: args[0], summary: args[1], verified: args[2] },
            };
          },
        };
      },
    },
  };
  const response = await call("/internal/tasks/task_confirm-1/status", {
    method: "POST",
    token: workerToken,
    workerId: "gha-confirm-test",
    body: { status: "needs_confirmation", summary: "Owner review is required.", verified: false },
  }, testEnv);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.task.status, "needs_confirmation");
  assert.equal(data.task.verified, false);
});

test("worker may pause a browser task for owner confirmation without marking it verified", async () => {
  let saved = null;
  const testEnv = {
    ...env,
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              first: async () => {
                if (sql.includes("SELECT * FROM tasks")) {
                  return {
                    id: "task-confirm-1",
                    text: "open https://example.com then find the contact page",
                    mode: "dry-run",
                    status: "running",
                    summary: "",
                    created_at: 1,
                    updated_at: 1,
                    worker_id: "worker-1",
                    stop_requested: 0,
                    verified: 0,
                  };
                }
                if (sql.includes("UPDATE tasks SET status")) {
                  saved = args;
                  return {
                    id: "task-confirm-1",
                    text: "open https://example.com then find the contact page",
                    mode: "dry-run",
                    status: args[0],
                    summary: args[1],
                    created_at: 1,
                    updated_at: args[3],
                    worker_id: "worker-1",
                    stop_requested: 0,
                    verified: args[2],
                  };
                }
                return null;
              },
            };
          },
        };
      },
    },
  };
  const response = await call("/internal/tasks/task-confirm-1/status", {
    method: "POST", token: workerToken, workerId: "worker-1",
    body: { status: "needs_confirmation", summary: "Owner review required.", verified: false },
  }, testEnv);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.task.status, "needs_confirmation");
  assert.equal(data.task.verified, false);
  assert.equal(saved[0], "needs_confirmation");
  assert.equal(saved[2], 0);
});

test("browser action API blocks Enter key proposals", async () => {
  const testEnv = { ...env, OMNEX_BROWSER_ALLOWED_HOSTS: "example.com" };
  const response = await call("/internal/browser-action-proposals", {
    method: "POST", token: workerToken, body: {
      action: "press", url: "https://example.com/", target: "Search",
      target_role: "searchbox", value: "enter"
    }
  }, testEnv);
  assert.equal(response.status, 422);
});
