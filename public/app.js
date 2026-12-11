const state = {
  token: sessionStorage.getItem("ggs-token") ?? "",
  timer: null,
};

const $ = (id) => document.getElementById(id);

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${state.token}`,
      ...(options.headers ?? {}),
    },
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = { error: `HTTP ${response.status}` };
  }
  if (!response.ok) {
    const error = new Error(body?.error ?? `HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return body;
}

function setToken(token) {
  state.token = token;
  sessionStorage.setItem("ggs-token", token);
}

function connectView(connected) {
  $("login").hidden = connected;
  $("dashboard").hidden = !connected;
  $("disconnect").hidden = !connected;
  $("connect").hidden = connected;
  $("token").hidden = connected;
}

function renderHealth(snapshot) {
  const health = $("health");
  health.textContent = snapshot.health.status;
  health.className = `badge ${snapshot.health.status}`;
  const reasons = $("health-reasons");
  reasons.replaceChildren();
  for (const reason of snapshot.health.reasons) reasons.append(el("li", reason));
  if (snapshot.health.reasons.length === 0) reasons.append(el("li", "No issues detected."));
}

function renderProject(snapshot) {
  const list = $("project");
  list.replaceChildren();
  const rows = [
    ["Name", snapshot.project.name],
    ["Root", snapshot.project.root],
    ["Technologies", snapshot.project.technologies.join(", ") || "unknown"],
    ["Inspected", snapshot.project.inspectedAt ?? "not yet"],
  ];
  for (const [key, value] of rows) {
    list.append(el("dt", key), el("dd", value));
  }
}

function renderCounts(snapshot) {
  const list = $("counts");
  list.replaceChildren();
  const entries = Object.entries(snapshot.counts).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) list.append(el("dd", "No tasks yet."));
  for (const [key, value] of entries) list.append(el("dt", key), el("dd", String(value)));
}

function renderApprovals(approvals) {
  const list = $("approvals");
  list.replaceChildren();
  const pending = approvals.filter((approval) => approval.status === "pending");
  if (pending.length === 0) {
    list.append(el("li", "No pending approvals."));
    return;
  }
  for (const approval of pending) {
    const item = el("li");
    item.append(el("div", `${approval.action} — ${approval.description}`));
    item.append(el("div", `requested by ${approval.requestedBy} · workflow ${approval.workflowId ?? "none"}`, "tag"));
    const actions = el("div", undefined, "approval-actions");
    const name = el("input");
    name.placeholder = "Your name (Director)";
    name.value = "director";
    const approve = el("button", "Approve");
    const reject = el("button", "Reject", "danger");
    approve.addEventListener("click", () => decide(approval.id, "approved", name.value));
    reject.addEventListener("click", () => decide(approval.id, "rejected", name.value));
    actions.append(name, approve, reject);
    item.append(actions);
    list.append(item);
  }
}

async function decide(id, decision, decidedBy) {
  try {
    await api(`/api/approvals/${encodeURIComponent(id)}/decision`, {
      method: "POST",
      body: JSON.stringify({ decision, decidedBy, reason: "" }),
    });
    await refresh();
  } catch (error) {
    alert(`Decision failed: ${error.message}`);
  }
}

function renderWorkflows(workflows) {
  const list = $("workflows");
  list.replaceChildren();
  if (workflows.length === 0) {
    list.append(el("li", "No workflows yet."));
    return;
  }
  for (const workflow of workflows.slice().reverse().slice(0, 12)) {
    const item = el("li");
    item.append(el("div", `${workflow.status} — ${workflow.request}`));
    const stages = el("div", undefined, "tag");
    for (const stage of workflow.stages) {
      stages.append(el("span", `${stage.stage} ${stage.status}  `, `stage-${stage.status.toLowerCase()}`));
    }
    item.append(stages);
    list.append(item);
  }
}

function renderAgents(agents) {
  const list = $("agents");
  list.replaceChildren();
  for (const agent of agents) {
    const item = el("li");
    item.append(el("div", `${agent.name} (${agent.id})`));
    item.append(el("div", `tools: ${agent.tools.join(", ")}`, "tag"));
    item.append(el("div", `permissions: ${agent.permissions.join(", ")}`, "tag"));
    list.append(item);
  }
}

function renderSecurity(events) {
  const list = $("security");
  list.replaceChildren();
  for (const event of events.slice(0, 15)) {
    const item = el("li");
    item.append(el("div", `${event.outcome.toUpperCase()} · ${event.type} · ${event.actor}`));
    if (event.detail) item.append(el("div", event.detail.slice(0, 240), "tag"));
    list.append(item);
  }
}

async function refresh() {
  try {
    const snapshot = await api("/api/snapshot");
    renderHealth(snapshot);
    renderProject(snapshot);
    renderCounts(snapshot);
    renderApprovals(snapshot.approvals);
    renderWorkflows(snapshot.workflows);
    renderAgents(snapshot.agents);
    renderSecurity(snapshot.securityEvents);
    connectView(true);
  } catch (error) {
    if (error.status === 401) {
      connectView(false);
      throw error;
    }
    $("run-status").textContent = `Refresh failed: ${error.message}`;
  }
}

async function start() {
  const token = $("token").value.trim();
  if (token.length === 0) {
    alert("Enter the dashboard token printed by ggs serve.");
    return;
  }
  setToken(token);
  try {
    await refresh();
    if (state.timer) clearInterval(state.timer);
    state.timer = setInterval(() => {
      refresh().catch(() => undefined);
    }, 4000);
  } catch (error) {
    alert(`Connection failed: ${error.message}`);
  }
}

function disconnect() {
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
  sessionStorage.removeItem("ggs-token");
  state.token = "";
  connectView(false);
}

$("connect").addEventListener("click", start);
$("token").addEventListener("keydown", (event) => {
  if (event.key === "Enter") start();
});
$("disconnect").addEventListener("click", disconnect);
$("run-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const request = $("request").value.trim();
  if (!request) return;
  $("run-status").textContent = "Workflow queued...";
  try {
    const result = await api("/api/workflows", { method: "POST", body: JSON.stringify({ request }) });
    $("run-status").textContent = `Workflow ${result.workflow.id} started.`;
    $("request").value = "";
    await refresh();
  } catch (error) {
    $("run-status").textContent = `Could not start workflow: ${error.message}`;
  }
});

if (state.token) {
  $("token").value = state.token;
  refresh()
    .then(() => {
      state.timer = setInterval(() => {
        refresh().catch(() => undefined);
      }, 4000);
    })
    .catch(() => undefined);
}
