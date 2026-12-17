const ORIGIN = "https://addachai03-stack.github.io";
const MAX_TASK_CHARS = 2000;
const STATES = new Set(["running", "completed", "failed", "stopped"]);

function json(data, status = 200, origin = ORIGIN) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": origin,
      "vary": "Origin",
    },
  });
}
function cors(origin) {
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "Authorization, Content-Type, X-Omnex-Worker",
    "access-control-max-age": "300",
    "vary": "Origin",
  };
}
function task(row) {
  return {
    id: row.id, task_id: row.id, text: row.text, title: row.text.slice(0, 100),
    mode: row.mode, status: row.status, summary: row.summary || "",
    created_at: row.created_at, updated_at: row.updated_at,
    stop_requested: Boolean(row.stop_requested), verified: Boolean(row.verified),
  };
}
function auth(request, secret) {
  const supplied = request.headers.get("authorization") || "";
  if (!secret || supplied.length !== secret.length + 7) return false;
  let diff = 0;
  const expected = "Bearer " + secret;
  for (let i = 0; i < expected.length; i++) diff |= supplied.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
async function body(request, limit = 8192) {
  const raw = await request.text();
  if (raw.length > limit) throw new Error("Request body too large");
  const value = raw ? JSON.parse(raw) : {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object");
  return value;
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    if (request.method === "OPTIONS") {
      if (origin !== ORIGIN) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: cors(origin) });
    }
    if (origin && origin !== ORIGIN) return json({ error: "Origin not allowed" }, 403, ORIGIN);
    const path = url.pathname;
    const mobile = () => auth(request, env.OMNEX_GATEWAY_TOKEN);
    const worker = () => auth(request, env.OMNEX_WORKER_TOKEN);
    if (path === "/api/v1/health" && request.method === "GET") {
      if (!mobile()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      return json({ status: "ok", service: "omnex-mobile-gateway", executor: "scheduled_read_only", executor_mode: "github_actions", task_limit_per_run: 1, schedule_minutes: 5, brain: env.FREEMODEL_API_KEY ? "ready" : "needs_api_key" });
    }
    if (path === "/api/v1/chat" && request.method === "POST") {
      if (!mobile()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      if (!env.FREEMODEL_API_KEY) return json({ error: "AI Brain is not configured. Add FREEMODEL_API_KEY as a Cloudflare Worker secret." }, 503);
      let data;
      try { data = await body(request, 20000); } catch (e) { return json({ error: "Invalid JSON request" }, 400); }
      const messages = data.messages;
      if (!Array.isArray(messages) || messages.length < 1 || messages.length > 12) {
        return json({ error: "messages must contain between 1 and 12 entries" }, 422);
      }
      let totalChars = 0;
      const cleanMessages = [];
      for (const item of messages) {
        if (!item || !["user", "assistant"].includes(item.role) || typeof item.content !== "string" || !item.content.trim() || item.content.length > 4000) {
          return json({ error: "Each message must have a user/assistant role and 1–4000 characters" }, 422);
        }
        totalChars += item.content.length;
        cleanMessages.push({ role: item.role, content: item.content.trim() });
      }
      if (totalChars > 12000 || cleanMessages[cleanMessages.length - 1].role !== "user") {
        return json({ error: "Conversation is too long or does not end with a user message" }, 422);
      }
      try {
        const upstream = await fetch("https://freemodel.in/v1/chat/completions", {
          method: "POST",
          headers: {
            "authorization": "Bearer " + env.FREEMODEL_API_KEY,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: "deepseek-v4.1-flash-1017",
            messages: [
              { role: "system", content: "You are OMNEX, a concise and careful personal AI assistant. Reply in the user's language, including Hindi or Hinglish when appropriate. Help with reasoning, planning, explanations and drafting. You cannot access websites, control the browser, execute commands, or change accounts from this chat. Never claim an external action was completed. If a task needs the remote browser, explain that the current browser worker only supports read-only page inspection using an approved HTTPS URL." },
              ...cleanMessages,
            ],
            max_tokens: 600,
            temperature: 0.4,
          }),
          signal: AbortSignal.timeout(45000),
        });
        let result;
        try { result = await upstream.json(); } catch (e) { return json({ error: "AI provider returned an unreadable response" }, 502); }
        if (!upstream.ok) {
          const status = upstream.status === 429 ? 429 : (upstream.status === 402 ? 402 : 502);
          return json({ error: upstream.status === 429 ? "AI provider rate limit reached. Please wait and retry." : (upstream.status === 402 ? "FreeModel token allowance is exhausted." : "AI provider request failed.") }, status);
        }
        const reply = result?.choices?.[0]?.message?.content;
        if (typeof reply !== "string" || !reply.trim()) return json({ error: "AI provider returned no text reply" }, 502);
        return json({ reply: reply.trim(), model: "deepseek-v4.1-flash-1017", usage: result.usage || null });
      } catch (e) {
        return json({ error: "AI provider could not be reached. Please retry shortly." }, 502);
      }
    }
    if (path === "/api/v1/tasks" && request.method === "GET") {
      if (!mobile()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      const result = await env.DB.prepare("SELECT * FROM tasks ORDER BY created_at DESC LIMIT 100").all();
      return json({ tasks: (result.results || []).map(task) });
    }
    if (path === "/api/v1/tasks" && request.method === "POST") {
      if (!mobile()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      let data;
      try { data = await body(request); } catch (e) { return json({ error: "Invalid JSON request" }, 400); }
      const text = data.text;
      if (typeof text !== "string" || !text.trim() || text.length > MAX_TASK_CHARS) {
        return json({ error: "text must contain 1–2000 characters" }, 422);
      }
      if ((data.mode || "dry-run") !== "dry-run") return json({ error: "Only dry-run mode is enabled" }, 403);
      const id = crypto.randomUUID();
      const now = Math.floor(Date.now() / 1000);
      await env.DB.prepare("INSERT INTO tasks(id,text,mode,status,created_at,updated_at) VALUES(?,?,'dry-run','queued',?,?)")
        .bind(id, text.trim(), now, now).run();
      return json({ task_id: id, status: "queued" }, 202);
    }
    if (path === "/api/v1/stop" && request.method === "POST") {
      if (!mobile()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      const now = Math.floor(Date.now() / 1000);
      await env.DB.prepare("UPDATE tasks SET stop_requested=1,status=CASE WHEN status='queued' THEN 'stopped' ELSE status END,updated_at=? WHERE status IN ('queued','running','needs_confirmation')")
        .bind(now).run();
      return new Response(null, { status: 204, headers: cors(ORIGIN) });
    }
    if (path === "/internal/claim" && request.method === "POST") {
      if (!worker()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      const workerId = (request.headers.get("x-omnex-worker") || "worker").slice(0, 80);
      const now = Math.floor(Date.now() / 1000);
      const staleBefore = now - 900;
      await env.DB.prepare("UPDATE tasks SET status='stopped',summary='Worker lease expired after stop request',updated_at=? WHERE status='running' AND stop_requested=1 AND updated_at<?")
        .bind(now, staleBefore).run();
      await env.DB.prepare("UPDATE tasks SET status='queued',worker_id=NULL,summary='Worker lease expired; requeued for retry',updated_at=? WHERE status='running' AND stop_requested=0 AND updated_at<?")
        .bind(now, staleBefore).run();
      const row = await env.DB.prepare("UPDATE tasks SET status='running',worker_id=?,updated_at=? WHERE id=(SELECT id FROM tasks WHERE status='queued' ORDER BY created_at ASC LIMIT 1) AND status='queued' RETURNING *")
        .bind(workerId, now).first();
      return json({ task: row ? task(row) : null });
    }
    const pollMatch = path.match(/^\/internal\/tasks\/([a-f0-9-]+)$/i);
    const statusMatch = path.match(/^\/internal\/tasks\/([a-f0-9-]+)\/status$/i);
    if (pollMatch && request.method === "GET") {
      if (!worker()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      const workerId = (request.headers.get("x-omnex-worker") || "").slice(0, 80);
      const row = await env.DB.prepare("SELECT * FROM tasks WHERE id=?").bind(pollMatch[1]).first();
      if (!row) return json({ error: "Unknown task" }, 404);
      if (!workerId || row.worker_id !== workerId) return new Response(null, { status: 403, headers: cors(ORIGIN) });
      return json({ task: task(row) });
    }
    if (statusMatch && request.method === "POST") {
      if (!worker()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      let data;
      try { data = await body(request); } catch (e) { return json({ error: "Invalid JSON request" }, 400); }
      const workerId = (request.headers.get("x-omnex-worker") || "").slice(0, 80);
      const status = data.status;
      const summary = data.summary ?? "";
      const verified = data.verified ?? false;
      if (typeof status !== "string" || !STATES.has(status) || typeof summary !== "string" || summary.length > 1000 || typeof verified !== "boolean") {
        return json({ error: "Invalid status, summary or verified flag" }, 422);
      }
      if (status === "completed" && verified !== true) return json({ error: "A completed task requires verified=true" }, 409);
      if (verified && status !== "completed") return json({ error: "Only completed tasks may be verified" }, 422);
      const row = await env.DB.prepare("SELECT * FROM tasks WHERE id=?").bind(statusMatch[1]).first();
      if (!row) return json({ error: "Unknown task" }, 404);
      if (!workerId || row.worker_id !== workerId) return new Response(null, { status: 403, headers: cors(ORIGIN) });
      if (row.status !== "running") return json({ error: "Only a running task may be updated by its worker" }, 409);
      if (row.stop_requested && !["stopped", "failed"].includes(status)) return json({ error: "Stop was requested; worker must stop this task" }, 409);
      const now = Math.floor(Date.now() / 1000);
      const updated = await env.DB.prepare("UPDATE tasks SET status=?,summary=?,verified=?,updated_at=? WHERE id=? AND worker_id=? AND status='running' AND (stop_requested=0 OR ? IN ('stopped','failed')) RETURNING *")
        .bind(status, summary, verified ? 1 : 0, now, statusMatch[1], workerId, status).first();
      if (!updated) return json({ error: "Task state changed before the update; refresh and stop if requested" }, 409);
      return json({ task: task(updated) });
    }
    return json({ error: "Not found" }, 404);
  },
};