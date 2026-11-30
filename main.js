"use strict";
var ConfigStudioCustomPlugin = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // src/index.ts
  var index_exports = {};
  __export(index_exports, {
    initializePlugin: () => initializePlugin
  });

  // src/exec.ts
  async function listExecTargets(pluginId) {
    const targets = [{ mode: "local", label: "\u041B\u043E\u043A\u0430\u043B\u044C\u043D\u0430\u044F \u043C\u0430\u0448\u0438\u043D\u0430 (Local)" }];
    const cs = (typeof window !== "undefined" ? window.ConfigStudio : void 0) || globalThis.ConfigStudio;
    if (!cs) return targets;
    try {
      const fleet = cs.services?.getOptional ? await cs.services.getOptional("fleet-manager", pluginId) : null;
      if (fleet && typeof fleet.getServers === "function") {
        for (const srv of fleet.getServers() || []) {
          if (srv.id === "localhost") continue;
          if (srv.connection?.agent?.enabled && srv.connection.agent.url) {
            targets.push({ mode: "agent", hostId: srv.id, agentUrl: srv.connection.agent.url, label: `\u26A1 Agent: ${srv.name || srv.id}` });
          } else if (srv.connection?.ssh?.enabled) {
            targets.push({ mode: "ssh", hostId: srv.id, label: `\u{1F511} SSH: ${srv.name || srv.id}` });
          }
        }
      }
    } catch (_) {
    }
    try {
      for (const h of cs.ssh?.list ? cs.ssh.list() : []) {
        if (!targets.some((t) => t.hostId === h.id)) {
          targets.push({ mode: "ssh", hostId: h.id, label: `\u{1F511} SSH: ${h.name || h.host}` });
        }
      }
    } catch (_) {
    }
    return targets;
  }
  async function executeOnTarget(pluginId, target, shellCmd) {
    const cs = (typeof window !== "undefined" ? window.ConfigStudio : void 0) || globalThis.ConfigStudio;
    if (!cs) return { exitCode: 1, stdout: "", stderr: "ConfigStudio API \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D" };
    if (target.mode === "local") {
      const res2 = await cs.exec({ pluginId, command: "sh", args: ["-c", shellCmd] });
      return { exitCode: res2.exitCode ?? 0, stdout: res2.stdout || "", stderr: res2.stderr || "", error: res2.error };
    }
    if (target.mode === "agent" && target.agentUrl) {
      const res2 = await fetch("/api/remote-proxy/api/plugins/exec", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-ConfigStudio-Web": "1", "X-Remote-Target": target.agentUrl },
        body: JSON.stringify({ pluginId, command: "sh", args: ["-c", shellCmd], confirmed: true })
      });
      const data2 = await res2.json();
      return { exitCode: data2.exitCode ?? (res2.ok ? 0 : 1), stdout: data2.stdout || "", stderr: data2.stderr || data2.error || "", error: data2.error };
    }
    const res = await fetch("/api/ssh/exec", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-ConfigStudio-Web": "1" },
      body: JSON.stringify({ hostId: target.hostId, cmd: shellCmd, timeoutSec: 30 })
    });
    const data = await res.json();
    return { exitCode: data.exitCode ?? (res.ok ? 0 : 1), stdout: data.stdout || "", stderr: data.stderr || data.error || "", error: data.error };
  }

  // src/unitParser.ts
  function isSystemdUnitFile(pathOrName) {
    if (!pathOrName) return false;
    return /\.(service|timer|mount|socket)$/i.test(pathOrName.trim());
  }
  var CONFIG_TO_SERVICE_MAP = [
    [/nginx\.conf|sites-available/i, "nginx.service"],
    [/postgresql\.conf|pg_hba\.conf/i, "postgresql.service"],
    [/redis\.conf/i, "redis-server.service"],
    [/traefik\.ya?ml|ser-.*\.ya?ml/i, "traefik.service"],
    [/glance\.ya?ml/i, "glance.service"],
    [/caddyfile/i, "caddy.service"],
    [/docker|daemon\.json/i, "docker.service"]
  ];
  function detectAssociatedService(pathOrName) {
    if (!pathOrName) return null;
    const base = pathOrName.split(/[\\/]/).pop() || "";
    if (isSystemdUnitFile(base)) return base;
    for (const [rx, svc] of CONFIG_TO_SERVICE_MAP) {
      if (rx.test(pathOrName)) return svc;
    }
    return null;
  }
  function parseSystemdOutline(content) {
    const lines = content.split("\n");
    const sections = [];
    let current = null;
    let idCounter = 0;
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) continue;
      const secMatch = trimmed.match(/^\[([A-Za-z]+)\]$/);
      if (secMatch) {
        current = { id: `sd_${idCounter++}`, label: `[${secMatch[1]}]`, type: "section", line: i + 1, children: [] };
        sections.push(current);
        continue;
      }
      const kvMatch = trimmed.match(/^([A-Za-z0-9_-]+)\s*=\s*(.*)$/);
      if (kvMatch && current) {
        current.children.push({ id: `sd_${idCounter++}`, label: `${kvMatch[1]} = ${kvMatch[2].slice(0, 28)}`, type: "string", line: i + 1 });
      }
    }
    return sections;
  }
  function lintUnitOffline(content, filename = "app.service") {
    const warnings = [];
    const lines = content.split("\n");
    let hasUnit = false;
    let hasService = false;
    let hasTimer = false;
    let hasExecStart = false;
    let hasOnCalendar = false;
    let currentSection = "";
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      const lineNum = i + 1;
      if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) continue;
      const secMatch = trimmed.match(/^\[([A-Za-z]+)\]$/);
      if (secMatch) {
        currentSection = secMatch[1];
        if (currentSection === "Unit") hasUnit = true;
        if (currentSection === "Service") hasService = true;
        if (currentSection === "Timer") hasTimer = true;
        continue;
      }
      if (!currentSection) {
        warnings.push({ line: lineNum, column: 1, message: "\u0414\u0438\u0440\u0435\u043A\u0442\u0438\u0432\u0430 \u0440\u0430\u0441\u043F\u043E\u043B\u043E\u0436\u0435\u043D\u0430 \u0432\u043D\u0435 \u0441\u0435\u043A\u0446\u0438\u0438 ([Unit], [Service], [Install], [Timer])" });
      } else if (!trimmed.includes("=")) {
        warnings.push({ line: lineNum, column: 1, message: "\u041E\u0436\u0438\u0434\u0430\u0435\u0442\u0441\u044F \u0444\u043E\u0440\u043C\u0430\u0442 \u041A\u043B\u044E\u0447=\u0417\u043D\u0430\u0447\u0435\u043D\u0438\u0435" });
      }
      if (/^ExecStart\s*=.+/i.test(trimmed)) hasExecStart = true;
      if (/^OnCalendar\s*=.+/i.test(trimmed) || /^OnBootSec\s*=/i.test(trimmed)) hasOnCalendar = true;
    }
    if (!hasUnit) warnings.push({ line: 1, column: 1, message: "\u0420\u0435\u043A\u043E\u043C\u0435\u043D\u0434\u0443\u0435\u0442\u0441\u044F \u0434\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u0441\u0435\u043A\u0446\u0438\u044E [Unit] \u0441 Description=" });
    if (filename.endsWith(".service") && (!hasService || !hasExecStart)) {
      warnings.push({ line: 1, column: 1, message: "\u0412 .service \u044E\u043D\u0438\u0442\u0435 \u0434\u043E\u043B\u0436\u043D\u0430 \u043F\u0440\u0438\u0441\u0443\u0442\u0441\u0442\u0432\u043E\u0432\u0430\u0442\u044C \u0441\u0435\u043A\u0446\u0438\u044F [Service] \u0438 \u0434\u0438\u0440\u0435\u043A\u0442\u0438\u0432\u0430 ExecStart=" });
    }
    if (filename.endsWith(".timer") && (!hasTimer || !hasOnCalendar)) {
      warnings.push({ line: 1, column: 1, message: "\u0412 .timer \u044E\u043D\u0438\u0442\u0435 \u043D\u0443\u0436\u043D\u0430 \u0441\u0435\u043A\u0446\u0438\u044F [Timer] \u0438 OnCalendar= / OnBootSec=" });
    }
    return warnings;
  }
  function parseSystemdAnalyzeOutput(stderr) {
    if (!stderr || !stderr.trim()) return [];
    const warnings = [];
    for (const raw of stderr.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      const match = line.match(/:(\d+):/);
      warnings.push({
        line: match ? Math.max(1, Number(match[1])) : 1,
        column: 1,
        message: `systemd-analyze: ${line}`
      });
    }
    return warnings;
  }
  function parseSystemctlList(unitsStdout, filesStdout = "") {
    const states = /* @__PURE__ */ new Map();
    for (const raw of filesStdout.split("\n")) {
      const parts = raw.trim().split(/\s+/);
      if (parts.length >= 2 && /\.(service|timer|socket|mount)$/.test(parts[0])) {
        states.set(parts[0], parts[1]);
      }
    }
    const rows = [];
    for (const raw of unitsStdout.split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith("UNIT ") || line.startsWith("LOAD ") || /^\d+\s+loaded/.test(line)) continue;
      const m = line.match(/^([^\s]+\.(?:service|timer|socket|mount))\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/);
      if (m) {
        rows.push({
          unit: m[1],
          load: m[2],
          active: m[3],
          sub: m[4],
          description: m[5] || "",
          unitFileState: states.get(m[1]) || "static"
        });
      }
    }
    return rows;
  }
  function generateBasicUnit(input) {
    const cleanName = input.unitName.trim().replace(/\.(service|timer)$/i, "") || "custom-app";
    if (input.type === "timer") {
      return {
        filename: `${cleanName}.timer`,
        content: `[Unit]
Description=${input.description || `${cleanName} Timer`}

[Timer]
OnCalendar=${input.onCalendar || "daily"}
Persistent=true

[Install]
WantedBy=timers.target
`
      };
    }
    return {
      filename: `${cleanName}.service`,
      content: `[Unit]
Description=${input.description || `${cleanName} Service`}
After=network.target

[Service]
Type=simple
${input.user ? `User=${input.user}
` : ""}ExecStart=${input.execStart || '/usr/bin/env bash -c "echo running"'}
Restart=${input.restart || "always"}
RestartSec=5s

[Install]
WantedBy=multi-user.target
`
    };
  }

  // src/ui/systemdModal.ts
  var PLUGIN_ID = "systemd";
  var cachedTarget = null;
  var useSudo = false;
  function escapeHtml(text) {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function shellQuote(val) {
    return `'${val.replace(/'/g, "'\\''")}'`;
  }
  function encodeUtf8Base64(text) {
    if (typeof btoa !== "function" || typeof TextEncoder === "undefined") return "";
    const bytes = new TextEncoder().encode(text);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }
  async function runSystemdVerify(showToast = false) {
    const cs = (typeof window !== "undefined" ? window.ConfigStudio : void 0) || globalThis.ConfigStudio;
    const editor = cs?.getEditor?.();
    const monaco = cs?.getMonaco?.();
    const model = editor?.getModel?.();
    const file = cs?.getActiveFile?.();
    const filename = file?.path || file?.name || "";
    if (!editor || !monaco || !model || !isSystemdUnitFile(filename)) return [];
    const content = model.getValue();
    const offlineWarnings = lintUnitOffline(content, filename);
    let remoteWarnings = [];
    try {
      const targets = await listExecTargets(PLUGIN_ID);
      const target = cachedTarget || targets[0];
      const b64 = encodeUtf8Base64(content);
      const rawBase = filename.split(/[\\/]/).pop() || "unit.service";
      const safeBase = rawBase.replace(/[^a-zA-Z0-9_.@-]/g, "_");
      if (b64) {
        const cmd = `TMP=$(mktemp -d) && printf '%s' ${shellQuote(b64)} | base64 -d > "$TMP/${safeBase}" && systemd-analyze verify "$TMP/${safeBase}" 2>&1; RC=$?; rm -rf "$TMP"; exit $RC`;
        const res = await executeOnTarget(PLUGIN_ID, target, cmd);
        if (res.exitCode !== 0 && !/command not found|not found/i.test(res.stdout + res.stderr)) {
          remoteWarnings = parseSystemdAnalyzeOutput(res.stdout + "\n" + res.stderr);
        }
      }
    } catch (_) {
    }
    const all = [...offlineWarnings, ...remoteWarnings];
    monaco.editor.setModelMarkers(
      model,
      "systemd-unit-linter",
      all.map((w) => ({
        startLineNumber: w.line,
        startColumn: w.column,
        endLineNumber: w.line,
        endColumn: 200,
        message: w.message,
        severity: monaco.MarkerSeverity ? monaco.MarkerSeverity.Warning : 4
      }))
    );
    if (showToast) {
      cs.showNotification?.(
        all.length > 0 ? `\u041D\u0430\u0439\u0434\u0435\u043D\u043E \u043F\u0440\u0435\u0434\u0443\u043F\u0440\u0435\u0436\u0434\u0435\u043D\u0438\u0439 Unit (${all.length})` : "systemd-analyze verify: Unit \u043A\u043E\u0440\u0440\u0435\u043A\u0442\u0435\u043D",
        all.length > 0 ? "warning" : "success"
      );
    }
    return all;
  }
  function openBasicUnitGeneratorModal() {
    const cs = (typeof window !== "undefined" ? window.ConfigStudio : void 0) || globalThis.ConfigStudio;
    document.getElementById("cs-sysd-gen-modal")?.remove();
    const overlay = document.createElement("div");
    overlay.id = "cs-sysd-gen-modal";
    overlay.className = "fixed inset-0 z-[9999] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4";
    const card = document.createElement("div");
    card.className = "cs-sysd-card max-w-md w-full rounded-2xl shadow-2xl overflow-hidden text-xs";
    card.innerHTML = `
    <div class="px-5 py-3.5 border-b border-base-border flex items-center justify-between bg-base-surface/90">
      <div>
        <h3 class="text-sm font-bold text-base-primary">\u0411\u0430\u0437\u043E\u0432\u044B\u0439 \u043A\u043E\u043D\u0441\u0442\u0440\u0443\u043A\u0442\u043E\u0440 Unit-\u0444\u0430\u0439\u043B\u0430</h3>
        <p class="text-[11px] text-base-muted">\u0421\u043E\u0437\u0434\u0430\u043D\u0438\u0435 .service \u0438\u043B\u0438 .timer \u0432 \u0442\u0435\u043A\u0443\u0449\u0435\u043C \u043F\u0440\u043E\u0435\u043A\u0442\u0435</p>
      </div>
      <button id="sd-gen-close" class="p-1.5 rounded-lg text-base-muted hover:text-base-primary cursor-pointer">\u2715</button>
    </div>
    <div class="p-5 space-y-3">
      <div class="grid grid-cols-2 gap-2">
        <div>
          <label class="block text-[11px] text-base-muted mb-1">\u0418\u043C\u044F \u0441\u043B\u0443\u0436\u0431\u044B</label>
          <input id="sd-gen-name" type="text" value="my-app" class="w-full px-3 py-1.5 rounded-lg bg-base-default border border-base-border text-base-primary outline-none" />
        </div>
        <div>
          <label class="block text-[11px] text-base-muted mb-1">\u0422\u0438\u043F Unit</label>
          <select id="sd-gen-type" class="w-full px-3 py-1.5 rounded-lg bg-base-default border border-base-border text-base-primary outline-none">
            <option value="service">.service</option>
            <option value="timer">.timer</option>
          </select>
        </div>
      </div>
      <div>
        <label class="block text-[11px] text-base-muted mb-1">Description</label>
        <input id="sd-gen-desc" type="text" placeholder="My Application Service" class="w-full px-3 py-1.5 rounded-lg bg-base-default border border-base-border text-base-primary outline-none" />
      </div>
      <div id="sd-gen-svc-fields" class="space-y-2.5">
        <div>
          <label class="block text-[11px] text-base-muted mb-1">ExecStart</label>
          <input id="sd-gen-exec" type="text" placeholder="/usr/local/bin/my-app --port 8080" class="w-full px-3 py-1.5 rounded-lg bg-base-default border border-base-border text-base-primary outline-none font-mono" />
        </div>
        <div class="grid grid-cols-2 gap-2">
          <div>
            <label class="block text-[11px] text-base-muted mb-1">User (\u043E\u043F\u0446\u0438\u043E\u043D\u0430\u043B\u044C\u043D\u043E)</label>
            <input id="sd-gen-user" type="text" placeholder="www-data" class="w-full px-3 py-1.5 rounded-lg bg-base-default border border-base-border text-base-primary outline-none" />
          </div>
          <div>
            <label class="block text-[11px] text-base-muted mb-1">Restart</label>
            <select id="sd-gen-restart" class="w-full px-3 py-1.5 rounded-lg bg-base-default border border-base-border text-base-primary outline-none">
              <option value="always">always</option>
              <option value="on-failure">on-failure</option>
              <option value="no">no</option>
            </select>
          </div>
        </div>
      </div>
      <div id="sd-gen-timer-fields" class="hidden">
        <label class="block text-[11px] text-base-muted mb-1">OnCalendar</label>
        <input id="sd-gen-cal" type="text" value="*-*-* 03:00:00" class="w-full px-3 py-1.5 rounded-lg bg-base-default border border-base-border text-base-primary outline-none font-mono" />
      </div>
      <div class="flex justify-end gap-2 pt-2">
        <button id="sd-gen-cancel" class="px-3 py-1.5 rounded-lg bg-base-surface border border-base-border cursor-pointer">\u041E\u0442\u043C\u0435\u043D\u0430</button>
        <button id="sd-gen-create" class="px-4 py-1.5 rounded-lg bg-accent text-slate-950 font-bold cursor-pointer">\u0421\u043E\u0437\u0434\u0430\u0442\u044C \u0444\u0430\u0439\u043B</button>
      </div>
    </div>
  `;
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    card.querySelector("#sd-gen-close")?.addEventListener("click", close);
    card.querySelector("#sd-gen-cancel")?.addEventListener("click", close);
    overlay.onclick = (e) => {
      if (e.target === overlay) close();
    };
    const typeSel = card.querySelector("#sd-gen-type");
    const svcFields = card.querySelector("#sd-gen-svc-fields");
    const timerFields = card.querySelector("#sd-gen-timer-fields");
    typeSel.addEventListener("change", () => {
      const isTimer = typeSel.value === "timer";
      svcFields.classList.toggle("hidden", isTimer);
      timerFields.classList.toggle("hidden", !isTimer);
    });
    card.querySelector("#sd-gen-create")?.addEventListener("click", async () => {
      const res = generateBasicUnit({
        unitName: card.querySelector("#sd-gen-name").value,
        type: typeSel.value,
        description: card.querySelector("#sd-gen-desc").value,
        execStart: card.querySelector("#sd-gen-exec").value,
        user: card.querySelector("#sd-gen-user").value,
        restart: card.querySelector("#sd-gen-restart").value,
        onCalendar: card.querySelector("#sd-gen-cal").value
      });
      await cs.createFile?.(res.filename, res.content);
      await cs.refreshFiles?.();
      cs.showNotification?.(`\u0421\u043E\u0437\u0434\u0430\u043D Unit-\u0444\u0430\u0439\u043B ${res.filename}`, "success");
      close();
    });
  }
  async function openSystemdMatrixModal() {
    const cs = (typeof window !== "undefined" ? window.ConfigStudio : void 0) || globalThis.ConfigStudio;
    document.getElementById("cs-sysd-matrix-modal")?.remove();
    const targets = await listExecTargets(PLUGIN_ID);
    if (!cachedTarget) cachedTarget = targets[0];
    const activeFile = cs?.getActiveFile?.();
    const associatedUnit = detectAssociatedService(activeFile?.path || activeFile?.name);
    let units = [];
    let searchQuery = "";
    let statusFilter = "all";
    let loading = true;
    let errorMsg = "";
    const overlay = document.createElement("div");
    overlay.id = "cs-sysd-matrix-modal";
    overlay.className = "fixed inset-0 z-[9999] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4";
    const card = document.createElement("div");
    card.className = "cs-sysd-card max-w-5xl w-full max-h-[88vh] rounded-2xl shadow-2xl flex flex-col overflow-hidden text-xs";
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    const close = () => {
      window.removeEventListener("keydown", onEsc);
      overlay.remove();
    };
    const onEsc = (e) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onEsc);
    overlay.onclick = (e) => {
      if (e.target === overlay) close();
    };
    const prefixCmd = (cmd) => useSudo ? `sudo -n ${cmd}` : cmd;
    const loadUnits = async () => {
      loading = true;
      errorMsg = "";
      paint();
      const res = await executeOnTarget(
        PLUGIN_ID,
        cachedTarget,
        `systemctl list-units --type=service,timer --all --no-pager --plain --no-legend && echo "===UNIT_FILES===" && systemctl list-unit-files --type=service,timer --no-pager --no-legend`
      );
      loading = false;
      if (res.exitCode !== 0 && !res.stdout) {
        errorMsg = res.stderr || res.error || "systemctl \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D \u043D\u0430 \u0432\u044B\u0431\u0440\u0430\u043D\u043D\u043E\u0439 \u043C\u0430\u0448\u0438\u043D\u0435";
        units = [];
      } else {
        const [uOut, fOut = ""] = res.stdout.split("===UNIT_FILES===");
        units = parseSystemctlList(uOut, fOut);
      }
      paint();
    };
    const runUnitAction = async (unitName, action) => {
      const cmd = action === "daemon-reload" ? prefixCmd("systemctl daemon-reload") : prefixCmd(`systemctl ${action} ${shellQuote(unitName)}`);
      const res = await executeOnTarget(PLUGIN_ID, cachedTarget, cmd);
      if (res.exitCode === 0) {
        cs.showNotification?.(`${action} \u0434\u043B\u044F ${unitName || "systemd"} \u0432\u044B\u043F\u043E\u043B\u043D\u0435\u043D`, "success");
      } else {
        cs.showNotification?.(`\u041E\u0448\u0438\u0431\u043A\u0430 ${action}: ${res.stderr || res.error}`, "error");
      }
      await loadUnits();
    };
    const paint = () => {
      const filtered = units.filter((u) => {
        if (statusFilter === "active" && u.active !== "active") return false;
        if (statusFilter === "failed" && u.active !== "failed") return false;
        if (searchQuery && !u.unit.toLowerCase().includes(searchQuery.toLowerCase()) && !u.description.toLowerCase().includes(searchQuery.toLowerCase())) {
          return false;
        }
        return true;
      });
      card.innerHTML = `
      <div class="px-5 py-3.5 border-b border-base-border flex items-center justify-between bg-base-surface/90 shrink-0">
        <div>
          <h2 class="text-sm font-bold text-base-primary">\u041C\u0430\u0442\u0440\u0438\u0446\u0430 \u0441\u043B\u0443\u0436\u0431 Systemd</h2>
          <p class="text-[11px] text-base-muted">\u0423\u043F\u0440\u0430\u0432\u043B\u0435\u043D\u0438\u0435 \u0441\u0435\u0440\u0432\u0438\u0441\u0430\u043C\u0438 \u0438 \u0442\u0430\u0439\u043C\u0435\u0440\u0430\u043C\u0438 \u043D\u0430 Local / SSH / Agent ${associatedUnit ? `\u2022 \u041A\u043E\u043D\u0442\u0435\u043A\u0441\u0442\u043D\u044B\u0439 \u044E\u043D\u0438\u0442: <span class="text-accent font-mono">${escapeHtml(associatedUnit)}</span>` : ""}</p>
        </div>
        <div class="flex items-center gap-2">
          <button id="sd-m-reload-daemon" class="px-2.5 py-1.5 rounded-lg bg-base-surface hover:bg-base-surface-hover border border-base-border cursor-pointer">\u26A1 daemon-reload</button>
          <button id="sd-m-gen" class="px-2.5 py-1.5 rounded-lg bg-accent text-slate-950 font-bold cursor-pointer">+ \u041D\u043E\u0432\u044B\u0439 Unit</button>
          <button id="sd-m-close" class="p-1.5 rounded-lg text-base-muted hover:text-base-primary cursor-pointer">\u2715</button>
        </div>
      </div>

      <div class="px-5 py-3 border-b border-base-border flex flex-wrap items-center gap-2 bg-base-default shrink-0">
        <select id="sd-m-target" class="px-2.5 py-1.5 rounded-lg bg-base-surface border border-base-border text-base-primary">
          ${targets.map((t, i) => `<option value="${i}" ${t === cachedTarget ? "selected" : ""}>${escapeHtml(t.label)}</option>`).join("")}
        </select>
        <label class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-base-surface border border-base-border cursor-pointer">
          <input id="sd-m-sudo" type="checkbox" ${useSudo ? "checked" : ""} /> sudo
        </label>
        <input id="sd-m-search" type="text" value="${escapeHtml(searchQuery)}" placeholder="\u041F\u043E\u0438\u0441\u043A \u044E\u043D\u0438\u0442\u0430 (nginx, docker, glance...)"
          class="flex-1 min-w-[160px] px-3 py-1.5 rounded-lg bg-base-surface border border-base-border text-base-primary outline-none" />
        <div class="flex items-center gap-1">
          <button data-f="all" class="px-2.5 py-1.5 rounded-lg border border-base-border cursor-pointer ${statusFilter === "all" ? "bg-accent text-slate-950 font-bold" : "bg-base-surface"}">\u0412\u0441\u0435 (${units.length})</button>
          <button data-f="active" class="px-2.5 py-1.5 rounded-lg border border-base-border cursor-pointer ${statusFilter === "active" ? "bg-emerald-500/20 text-emerald-300 font-bold" : "bg-base-surface"}">Active</button>
          <button data-f="failed" class="px-2.5 py-1.5 rounded-lg border border-base-border cursor-pointer ${statusFilter === "failed" ? "bg-red-500/20 text-red-300 font-bold" : "bg-base-surface"}">Failed</button>
        </div>
        <button id="sd-m-refresh" class="px-2.5 py-1.5 rounded-lg bg-base-surface hover:bg-base-surface-hover border border-base-border cursor-pointer">\u21BB</button>
      </div>

      <div class="flex-1 overflow-y-auto p-4">
        ${loading ? `<div class="p-8 text-center text-base-muted">\u0417\u0430\u0433\u0440\u0443\u0437\u043A\u0430 \u0441\u043F\u0438\u0441\u043A\u0430 \u044E\u043D\u0438\u0442\u043E\u0432...</div>` : errorMsg ? `<div class="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300">${escapeHtml(errorMsg)}</div>` : filtered.length === 0 ? `<div class="p-8 text-center text-base-muted">\u042E\u043D\u0438\u0442\u044B \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D\u044B</div>` : `
          <table class="w-full text-left border-collapse">
            <thead>
              <tr class="text-[10px] uppercase tracking-wider text-base-muted border-b border-base-border">
                <th class="py-2 px-3">Unit</th>
                <th class="py-2 px-3">\u0421\u0442\u0430\u0442\u0443\u0441</th>
                <th class="py-2 px-3">\u0410\u0432\u0442\u043E\u0437\u0430\u043F\u0443\u0441\u043A</th>
                <th class="py-2 px-3 text-right">\u0414\u0435\u0439\u0441\u0442\u0432\u0438\u044F</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-base-border/60">
              ${filtered.slice(0, 120).map((u) => {
        const isRunning = u.active === "active";
        const isEnabled = u.unitFileState === "enabled";
        const badgeCls = isRunning ? "cs-sysd-badge-active" : u.active === "failed" ? "cs-sysd-badge-failed" : "cs-sysd-badge-inactive";
        const highlight = associatedUnit === u.unit ? "bg-accent/5" : "";
        return `
                  <tr class="hover:bg-base-surface-hover/50 ${highlight}">
                    <td class="py-2.5 px-3">
                      <div class="font-mono font-semibold text-base-primary">${escapeHtml(u.unit)}</div>
                      <div class="text-[11px] text-base-muted truncate max-w-xs">${escapeHtml(u.description)}</div>
                    </td>
                    <td class="py-2.5 px-3">
                      <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold ${badgeCls}">${escapeHtml(u.active)} (${escapeHtml(u.sub)})</span>
                    </td>
                    <td class="py-2.5 px-3">
                      <span class="text-[11px] font-mono ${isEnabled ? "text-emerald-400" : "text-base-muted"}">${escapeHtml(u.unitFileState || "static")}</span>
                    </td>
                    <td class="py-2.5 px-3 text-right whitespace-nowrap space-x-1">
                      <button data-act="restart" data-u="${escapeHtml(u.unit)}" class="px-2 py-1 rounded bg-base-surface hover:bg-base-surface-hover border border-base-border cursor-pointer" title="\u041F\u0435\u0440\u0435\u0437\u0430\u043F\u0443\u0441\u0442\u0438\u0442\u044C">\u{1F504} \u0420\u0435\u0441\u0442\u0430\u0440\u0442</button>
                      <button data-act="${isRunning ? "stop" : "start"}" data-u="${escapeHtml(u.unit)}" class="px-2 py-1 rounded ${isRunning ? "bg-red-500/20 text-red-300 border-red-500/30" : "bg-emerald-500/20 text-emerald-300 border-emerald-500/30"} border cursor-pointer">
                        ${isRunning ? "\u23F9 \u0421\u0442\u043E\u043F" : "\u25B6 \u0421\u0442\u0430\u0440\u0442"}
                      </button>
                      <button data-act="${isEnabled ? "disable" : "enable"}" data-u="${escapeHtml(u.unit)}" class="px-2 py-1 rounded bg-base-surface hover:bg-base-surface-hover border border-base-border cursor-pointer">
                        ${isEnabled ? "\u041E\u0442\u043A\u043B. \u0430\u0432\u0442\u043E" : "\u0412\u043A\u043B. \u0430\u0432\u0442\u043E"}
                      </button>
                      <button data-logs="${escapeHtml(u.unit)}" class="px-2 py-1 rounded bg-base-surface hover:bg-base-surface-hover border border-base-border cursor-pointer" title="\u041B\u043E\u0433\u0438 journalctl \u0432 Bottom Dock">\u{1F4DC}</button>
                    </td>
                  </tr>
                `;
      }).join("")}
            </tbody>
          </table>
        `}
      </div>
    `;
      card.querySelector("#sd-m-close")?.addEventListener("click", close);
      card.querySelector("#sd-m-gen")?.addEventListener("click", () => openBasicUnitGeneratorModal());
      card.querySelector("#sd-m-reload-daemon")?.addEventListener("click", () => runUnitAction("", "daemon-reload"));
      card.querySelector("#sd-m-refresh")?.addEventListener("click", () => loadUnits());
      card.querySelector("#sd-m-target")?.addEventListener("change", (e) => {
        cachedTarget = targets[Number(e.target.value)] || targets[0];
        loadUnits();
      });
      card.querySelector("#sd-m-sudo")?.addEventListener("change", (e) => {
        useSudo = e.target.checked;
      });
      card.querySelector("#sd-m-search")?.addEventListener("input", (e) => {
        searchQuery = e.target.value;
        paint();
        const input = card.querySelector("#sd-m-search");
        if (input) {
          input.focus();
          input.setSelectionRange(searchQuery.length, searchQuery.length);
        }
      });
      card.querySelectorAll("[data-f]").forEach((btn) => {
        btn.addEventListener("click", () => {
          statusFilter = btn.getAttribute("data-f");
          paint();
        });
      });
      card.querySelectorAll("[data-act]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const unit = btn.getAttribute("data-u") || "";
          const act = btn.getAttribute("data-act");
          runUnitAction(unit, act);
        });
      });
      card.querySelectorAll("[data-logs]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const unit = btn.getAttribute("data-logs") || "";
          cs.logs?.openStream?.({
            id: `journal-${unit}`,
            title: `journalctl: ${unit}`,
            source: "journalctl",
            cmd: `journalctl -u ${shellQuote(unit)} -n 50 -f --no-pager`,
            hostId: cachedTarget?.mode !== "local" ? cachedTarget?.hostId : void 0,
            sudo: useSudo
          });
          close();
        });
      });
    };
    loadUnits();
  }

  // src/index.ts
  var PLUGIN_ID2 = "systemd";
  function initializePlugin(manifest) {
    const cs = (typeof window !== "undefined" ? window.ConfigStudio : void 0) || globalThis.ConfigStudio;
    if (!cs) {
      console.warn("[Systemd Studio] ConfigStudio API not found.");
      return;
    }
    if (typeof cs.registerOutlineProvider === "function") {
      for (const lang of ["ini", "systemd", "service", "timer", "conf", "plaintext"]) {
        cs.registerOutlineProvider({
          language: lang,
          parse: (content, filename) => isSystemdUnitFile(filename) ? parseSystemdOutline(content) : []
        });
      }
    }
    cs.registerToolbarButton?.({
      id: `${manifest?.id || PLUGIN_ID2}-action`,
      pluginId: manifest?.id || PLUGIN_ID2,
      label: "Systemd \u0421\u043B\u0443\u0436\u0431\u044B",
      title: "Systemd Studio \u2014 \u041F\u0430\u043D\u0435\u043B\u044C \u0441\u043B\u0443\u0436\u0431, \u043A\u043E\u043D\u0441\u0442\u0440\u0443\u043A\u0442\u043E\u0440 Unit \u0438 journalctl",
      icon: "cpu",
      options: [
        { id: "panel", label: "\u041E\u0442\u043A\u0440\u044B\u0442\u044C \u043F\u0430\u043D\u0435\u043B\u044C \u0441\u043B\u0443\u0436\u0431 Systemd", isDefault: true, onClick: () => openSystemdMatrixModal() },
        { id: "verify", label: "\u041F\u0440\u043E\u0432\u0435\u0440\u0438\u0442\u044C Unit (systemd-analyze)", onClick: () => runSystemdVerify(true) },
        { id: "generator", label: "\u0421\u043E\u0437\u0434\u0430\u0442\u044C Unit (.service / .timer)", onClick: () => openBasicUnitGeneratorModal() }
      ],
      onClick: () => openSystemdMatrixModal()
    });
    cs.registerContextMenu?.({
      id: "systemd-open-matrix-ctx",
      pluginId: PLUGIN_ID2,
      label: "\u2699\uFE0F \u0423\u043F\u0440\u0430\u0432\u043B\u0435\u043D\u0438\u0435 \u0441\u043B\u0443\u0436\u0431\u0430\u043C\u0438 Systemd",
      group: "tools",
      onClick: () => openSystemdMatrixModal()
    });
    cs.registerContextMenu?.({
      id: "systemd-journal-ctx",
      pluginId: PLUGIN_ID2,
      label: "\u{1F4DC} \u041B\u043E\u0433\u0438 \u0441\u0432\u044F\u0437\u0430\u043D\u043D\u043E\u0439 \u0441\u043B\u0443\u0436\u0431\u044B (journalctl)",
      group: "tools",
      isVisible: (target) => Boolean(detectAssociatedService(target?.path || target?.name)),
      onClick: (target) => {
        const unit = detectAssociatedService(target?.path || target?.name);
        if (unit) {
          cs.logs?.openStream?.({
            id: `journal-${unit}`,
            title: `journalctl: ${unit}`,
            source: "journalctl",
            cmd: `journalctl -u ${unit} -n 50 -f --no-pager`
          });
        }
      }
    });
    cs.onFileSave?.((file) => {
      if (isSystemdUnitFile(file?.path || file?.name)) {
        runSystemdVerify(false);
      }
    });
    cs.onFileOpen?.((file) => {
      if (isSystemdUnitFile(file?.path || file?.name)) {
        setTimeout(() => runSystemdVerify(false), 180);
      }
    });
    console.log("[Systemd Studio v1.0.0] Loaded.");
  }
  if (typeof window !== "undefined") {
    initializePlugin();
  }
  return __toCommonJS(index_exports);
})();
