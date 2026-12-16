(() => {
  const $ = (id) => document.getElementById(id);
  const state = { baseUrl: "", token: "", connected: false, tasks: [], refreshing: false };
  const badge = $("connectionBadge");
  const message = $("connectionMessage");
  const setConnected = (yes, text) => {
    state.connected = yes;
    badge.textContent = yes ? "CONNECTED" : "OFFLINE";
    badge.className = "badge " + (yes ? "online" : "offline");
    message.textContent = text;
    ["taskInput","runBtn","stopBtn","refreshBtn","disconnectBtn"].forEach(id => $(id).disabled = !yes);
    $("connectBtn").disabled = false;
  };
  const api = async (path, options = {}) => {
    const response = await fetch(state.baseUrl + path, {
      ...options,
      headers: { "Authorization": "Bearer " + state.token, "Content-Type": "application/json", ...(options.headers || {}) },
      cache: "no-store"
    });
    if (!response.ok) throw new Error("Gateway returned HTTP " + response.status);
    return response.status === 204 ? null : response.json();
  };
  const refreshTasks = async () => {\n    if (!state.connected || state.refreshing) return;\n    state.refreshing = true;\n    try { const data = await api("/api/v1/tasks"); renderTasks(data.tasks); }\n    catch (error) { state.token = ""; state.baseUrl = ""; $("accessToken").value = ""; setConnected(false, error.message + " Token cleared."); }\n    finally { state.refreshing = false; }\n  };\n  const renderTasks = (items) => {
    const root = $("activityList");
    root.replaceChildren();
    if (!Array.isArray(items) || !items.length) {
      const p = document.createElement("p"); p.className = "empty"; p.textContent = "No tasks returned by the gateway."; root.append(p); return;
    }
    items.forEach(item => {
      const row = document.createElement("article"); row.className = "task";
      const title = document.createElement("strong"); title.textContent = item.title || item.text || ("Task " + (item.id ?? ""));
      const meta = document.createElement("small"); meta.textContent = [item.status || "unknown", item.updated_at || ""].filter(Boolean).join(" · ");
      row.append(title, meta);
      if (item.summary) { const p = document.createElement("p"); p.textContent = item.summary; row.append(p); }
      root.append(row);
    });
  };
  $("connectBtn").addEventListener("click", async () => {
    const url = $("serverUrl").value.trim().replace(/\/$/, "");
    const token = $("accessToken").value.trim();
    if (!/^https:\/\//i.test(url) || !token) { setConnected(false, "Enter an HTTPS gateway URL and access token."); return; }
    state.baseUrl = url; state.token = token;
    $("connectBtn").disabled = true; message.textContent = "Checking secure gateway…";
    try {
      const health = await api("/api/v1/health");
      if (!health || health.status !== "ok") throw new Error("Gateway health check was not successful.");
      const data = await api("/api/v1/tasks");
      setConnected(true, "Secure gateway verified. Live data loaded.");
      renderTasks(data.tasks);
    } catch (error) {
      state.token = ""; state.baseUrl = "";
      $("accessToken").value = "";
      setConnected(false, error.message + " Token cleared. Check the gateway setup.");
    }
  });
  $("disconnectBtn").addEventListener("click", () => {
    state.token = ""; state.baseUrl = ""; $("accessToken").value = "";
    renderTasks([]); setConnected(false, "Disconnected. Access token cleared from memory.");
  });
  $("refreshBtn").addEventListener("click", async () => {
    try { const data = await api("/api/v1/tasks"); renderTasks(data.tasks); }
    catch (error) { setConnected(false, error.message); state.token = ""; }
  });
  $("runBtn").addEventListener("click", async () => {
    const text = $("taskInput").value.trim();
    if (!text) { message.textContent = "Enter a task first."; return; }
    $("runBtn").disabled = true;
    try {
      const result = await api("/api/v1/tasks", { method: "POST", body: JSON.stringify({ text, mode: "dry-run" }) });
      if (!result || !result.task_id) throw new Error("Gateway did not return a task_id.");
      $("taskInput").value = "";
      message.textContent = "Task submitted. Refresh activity to check its status.";
      const data = await api("/api/v1/tasks"); renderTasks(data.tasks);
    } catch (error) { message.textContent = error.message; }
    finally { $("runBtn").disabled = !state.connected; }
  });
  $("stopBtn").addEventListener("click", async () => {
    if (!state.connected || !window.confirm("Stop the active OMNEX task?")) return;
    $("stopBtn").disabled = true;
    try { await api("/api/v1/stop", { method: "POST", body: "{}" }); message.textContent = "Stop request accepted by gateway."; }
    catch (error) { message.textContent = error.message; }
    finally { $("stopBtn").disabled = false; }
  });
  if ("serviceWorker" in navigator) window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
  setConnected(false, "No gateway configured. Nothing is being sent.");
})();