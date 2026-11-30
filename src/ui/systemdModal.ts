import { executeOnTarget, listExecTargets } from '../exec';
import {
  detectAssociatedService,
  generateBasicUnit,
  isSystemdUnitFile,
  lintUnitOffline,
  parseSystemctlList,
  parseSystemdAnalyzeOutput
} from '../unitParser';
import { ExecTarget, SystemdUnitRow, UnitWarning } from '../types';

const PLUGIN_ID = 'systemd';
let cachedTarget: ExecTarget | null = null;
let useSudo = false;

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function shellQuote(val: string): string {
  return `'${val.replace(/'/g, "'\\''")}'`;
}

function encodeUtf8Base64(text: string): string {
  if (typeof btoa !== 'function' || typeof TextEncoder === 'undefined') return '';
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export async function runSystemdVerify(showToast = false): Promise<UnitWarning[]> {
  const cs = (typeof window !== 'undefined' ? (window as any).ConfigStudio : undefined) || (globalThis as any).ConfigStudio;
  const editor = cs?.getEditor?.();
  const monaco = cs?.getMonaco?.();
  const model = editor?.getModel?.();
  const file = cs?.getActiveFile?.();
  const filename = file?.path || file?.name || '';
  if (!editor || !monaco || !model || !isSystemdUnitFile(filename)) return [];

  const content = model.getValue();
  const offlineWarnings = lintUnitOffline(content, filename);
  let remoteWarnings: UnitWarning[] = [];

  try {
    const targets = await listExecTargets(PLUGIN_ID);
    const target = cachedTarget || targets[0];
    const b64 = encodeUtf8Base64(content);
    const rawBase = filename.split(/[\\/]/).pop() || 'unit.service';
    const safeBase = rawBase.replace(/[^a-zA-Z0-9_.@-]/g, '_');
    if (b64) {
      const cmd = `TMP=$(mktemp -d) && printf '%s' ${shellQuote(b64)} | base64 -d > "$TMP/${safeBase}" && systemd-analyze verify "$TMP/${safeBase}" 2>&1; RC=$?; rm -rf "$TMP"; exit $RC`;
      const res = await executeOnTarget(PLUGIN_ID, target, cmd);
      if (res.exitCode !== 0 && !/command not found|not found/i.test(res.stdout + res.stderr)) {
        remoteWarnings = parseSystemdAnalyzeOutput(res.stdout + '\n' + res.stderr);
      }
    }
  } catch (_) {}

  const all = [...offlineWarnings, ...remoteWarnings];
  monaco.editor.setModelMarkers(
    model,
    'systemd-unit-linter',
    all.map(w => ({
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
      all.length > 0 ? `Найдено предупреждений Unit (${all.length})` : 'systemd-analyze verify: Unit корректен',
      all.length > 0 ? 'warning' : 'success'
    );
  }
  return all;
}

export function openBasicUnitGeneratorModal(): void {
  const cs = (typeof window !== 'undefined' ? (window as any).ConfigStudio : undefined) || (globalThis as any).ConfigStudio;
  document.getElementById('cs-sysd-gen-modal')?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'cs-sysd-gen-modal';
  overlay.className = 'fixed inset-0 z-[9999] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4';

  const card = document.createElement('div');
  card.className = 'cs-sysd-card max-w-md w-full rounded-2xl shadow-2xl overflow-hidden text-xs';
  card.innerHTML = `
    <div class="px-5 py-3.5 border-b border-base-border flex items-center justify-between bg-base-surface/90">
      <div>
        <h3 class="text-sm font-bold text-base-primary">Базовый конструктор Unit-файла</h3>
        <p class="text-[11px] text-base-muted">Создание .service или .timer в текущем проекте</p>
      </div>
      <button id="sd-gen-close" class="p-1.5 rounded-lg text-base-muted hover:text-base-primary cursor-pointer">✕</button>
    </div>
    <div class="p-5 space-y-3">
      <div class="grid grid-cols-2 gap-2">
        <div>
          <label class="block text-[11px] text-base-muted mb-1">Имя службы</label>
          <input id="sd-gen-name" type="text" value="my-app" class="w-full px-3 py-1.5 rounded-lg bg-base-default border border-base-border text-base-primary outline-none" />
        </div>
        <div>
          <label class="block text-[11px] text-base-muted mb-1">Тип Unit</label>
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
            <label class="block text-[11px] text-base-muted mb-1">User (опционально)</label>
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
        <button id="sd-gen-cancel" class="px-3 py-1.5 rounded-lg bg-base-surface border border-base-border cursor-pointer">Отмена</button>
        <button id="sd-gen-create" class="px-4 py-1.5 rounded-lg bg-accent text-slate-950 font-bold cursor-pointer">Создать файл</button>
      </div>
    </div>
  `;

  overlay.appendChild(card);
  document.body.appendChild(overlay);

  const close = () => overlay.remove();
  card.querySelector('#sd-gen-close')?.addEventListener('click', close);
  card.querySelector('#sd-gen-cancel')?.addEventListener('click', close);
  overlay.onclick = (e) => { if (e.target === overlay) close(); };

  const typeSel = card.querySelector('#sd-gen-type') as HTMLSelectElement;
  const svcFields = card.querySelector('#sd-gen-svc-fields') as HTMLElement;
  const timerFields = card.querySelector('#sd-gen-timer-fields') as HTMLElement;
  typeSel.addEventListener('change', () => {
    const isTimer = typeSel.value === 'timer';
    svcFields.classList.toggle('hidden', isTimer);
    timerFields.classList.toggle('hidden', !isTimer);
  });

  card.querySelector('#sd-gen-create')?.addEventListener('click', async () => {
    const res = generateBasicUnit({
      unitName: (card.querySelector('#sd-gen-name') as HTMLInputElement).value,
      type: typeSel.value as any,
      description: (card.querySelector('#sd-gen-desc') as HTMLInputElement).value,
      execStart: (card.querySelector('#sd-gen-exec') as HTMLInputElement).value,
      user: (card.querySelector('#sd-gen-user') as HTMLInputElement).value,
      restart: (card.querySelector('#sd-gen-restart') as HTMLSelectElement).value,
      onCalendar: (card.querySelector('#sd-gen-cal') as HTMLInputElement).value
    });
    await cs.createFile?.(res.filename, res.content);
    await cs.refreshFiles?.();
    cs.showNotification?.(`Создан Unit-файл ${res.filename}`, 'success');
    close();
  });
}

/**
 * Traefik-style interactive Matrix panel for Systemd services & timers
 */
export async function openSystemdMatrixModal(): Promise<void> {
  const cs = (typeof window !== 'undefined' ? (window as any).ConfigStudio : undefined) || (globalThis as any).ConfigStudio;
  document.getElementById('cs-sysd-matrix-modal')?.remove();

  const targets = await listExecTargets(PLUGIN_ID);
  if (!cachedTarget) cachedTarget = targets[0];

  const activeFile = cs?.getActiveFile?.();
  const associatedUnit = detectAssociatedService(activeFile?.path || activeFile?.name);

  let units: SystemdUnitRow[] = [];
  let searchQuery = '';
  let statusFilter: 'all' | 'active' | 'failed' = 'all';
  let loading = true;
  let errorMsg = '';

  const overlay = document.createElement('div');
  overlay.id = 'cs-sysd-matrix-modal';
  overlay.className = 'fixed inset-0 z-[9999] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4';

  const card = document.createElement('div');
  card.className = 'cs-sysd-card max-w-5xl w-full max-h-[88vh] rounded-2xl shadow-2xl flex flex-col overflow-hidden text-xs';
  overlay.appendChild(card);
  document.body.appendChild(overlay);

  const close = () => {
    window.removeEventListener('keydown', onEsc);
    overlay.remove();
  };
  const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
  window.addEventListener('keydown', onEsc);
  overlay.onclick = (e) => { if (e.target === overlay) close(); };

  const prefixCmd = (cmd: string) => useSudo ? `sudo -n ${cmd}` : cmd;

  const loadUnits = async () => {
    loading = true;
    errorMsg = '';
    paint();
    const res = await executeOnTarget(
      PLUGIN_ID,
      cachedTarget!,
      `systemctl list-units --type=service,timer --all --no-pager --plain --no-legend && echo "===UNIT_FILES===" && systemctl list-unit-files --type=service,timer --no-pager --no-legend`
    );
    loading = false;
    if (res.exitCode !== 0 && !res.stdout) {
      errorMsg = res.stderr || res.error || 'systemctl недоступен на выбранной машине';
      units = [];
    } else {
      const [uOut, fOut = ''] = res.stdout.split('===UNIT_FILES===');
      units = parseSystemctlList(uOut, fOut);
    }
    paint();
  };

  const runUnitAction = async (unitName: string, action: 'start' | 'stop' | 'restart' | 'enable' | 'disable' | 'daemon-reload') => {
    const cmd = action === 'daemon-reload' ? prefixCmd('systemctl daemon-reload') : prefixCmd(`systemctl ${action} ${shellQuote(unitName)}`);
    const res = await executeOnTarget(PLUGIN_ID, cachedTarget!, cmd);
    if (res.exitCode === 0) {
      cs.showNotification?.(`${action} для ${unitName || 'systemd'} выполнен`, 'success');
    } else {
      cs.showNotification?.(`Ошибка ${action}: ${res.stderr || res.error}`, 'error');
    }
    await loadUnits();
  };

  const paint = () => {
    const filtered = units.filter(u => {
      if (statusFilter === 'active' && u.active !== 'active') return false;
      if (statusFilter === 'failed' && u.active !== 'failed') return false;
      if (searchQuery && !u.unit.toLowerCase().includes(searchQuery.toLowerCase()) && !u.description.toLowerCase().includes(searchQuery.toLowerCase())) {
        return false;
      }
      return true;
    });

    card.innerHTML = `
      <div class="px-5 py-3.5 border-b border-base-border flex items-center justify-between bg-base-surface/90 shrink-0">
        <div>
          <h2 class="text-sm font-bold text-base-primary">Матрица служб Systemd</h2>
          <p class="text-[11px] text-base-muted">Управление сервисами и таймерами на Local / SSH / Agent ${associatedUnit ? `• Контекстный юнит: <span class="text-accent font-mono">${escapeHtml(associatedUnit)}</span>` : ''}</p>
        </div>
        <div class="flex items-center gap-2">
          <button id="sd-m-reload-daemon" class="px-2.5 py-1.5 rounded-lg bg-base-surface hover:bg-base-surface-hover border border-base-border cursor-pointer">⚡ daemon-reload</button>
          <button id="sd-m-gen" class="px-2.5 py-1.5 rounded-lg bg-accent text-slate-950 font-bold cursor-pointer">+ Новый Unit</button>
          <button id="sd-m-close" class="p-1.5 rounded-lg text-base-muted hover:text-base-primary cursor-pointer">✕</button>
        </div>
      </div>

      <div class="px-5 py-3 border-b border-base-border flex flex-wrap items-center gap-2 bg-base-default shrink-0">
        <select id="sd-m-target" class="px-2.5 py-1.5 rounded-lg bg-base-surface border border-base-border text-base-primary">
          ${targets.map((t, i) => `<option value="${i}" ${t === cachedTarget ? 'selected' : ''}>${escapeHtml(t.label)}</option>`).join('')}
        </select>
        <label class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-base-surface border border-base-border cursor-pointer">
          <input id="sd-m-sudo" type="checkbox" ${useSudo ? 'checked' : ''} /> sudo
        </label>
        <input id="sd-m-search" type="text" value="${escapeHtml(searchQuery)}" placeholder="Поиск юнита (nginx, docker, glance...)"
          class="flex-1 min-w-[160px] px-3 py-1.5 rounded-lg bg-base-surface border border-base-border text-base-primary outline-none" />
        <div class="flex items-center gap-1">
          <button data-f="all" class="px-2.5 py-1.5 rounded-lg border border-base-border cursor-pointer ${statusFilter === 'all' ? 'bg-accent text-slate-950 font-bold' : 'bg-base-surface'}">Все (${units.length})</button>
          <button data-f="active" class="px-2.5 py-1.5 rounded-lg border border-base-border cursor-pointer ${statusFilter === 'active' ? 'bg-emerald-500/20 text-emerald-300 font-bold' : 'bg-base-surface'}">Active</button>
          <button data-f="failed" class="px-2.5 py-1.5 rounded-lg border border-base-border cursor-pointer ${statusFilter === 'failed' ? 'bg-red-500/20 text-red-300 font-bold' : 'bg-base-surface'}">Failed</button>
        </div>
        <button id="sd-m-refresh" class="px-2.5 py-1.5 rounded-lg bg-base-surface hover:bg-base-surface-hover border border-base-border cursor-pointer">↻</button>
      </div>

      <div class="flex-1 overflow-y-auto p-4">
        ${loading ? `<div class="p-8 text-center text-base-muted">Загрузка списка юнитов...</div>`
        : errorMsg ? `<div class="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300">${escapeHtml(errorMsg)}</div>`
        : filtered.length === 0 ? `<div class="p-8 text-center text-base-muted">Юниты не найдены</div>`
        : `
          <table class="w-full text-left border-collapse">
            <thead>
              <tr class="text-[10px] uppercase tracking-wider text-base-muted border-b border-base-border">
                <th class="py-2 px-3">Unit</th>
                <th class="py-2 px-3">Статус</th>
                <th class="py-2 px-3">Автозапуск</th>
                <th class="py-2 px-3 text-right">Действия</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-base-border/60">
              ${filtered.slice(0, 120).map(u => {
                const isRunning = u.active === 'active';
                const isEnabled = u.unitFileState === 'enabled';
                const badgeCls = isRunning ? 'cs-sysd-badge-active' : u.active === 'failed' ? 'cs-sysd-badge-failed' : 'cs-sysd-badge-inactive';
                const highlight = associatedUnit === u.unit ? 'bg-accent/5' : '';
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
                      <span class="text-[11px] font-mono ${isEnabled ? 'text-emerald-400' : 'text-base-muted'}">${escapeHtml(u.unitFileState || 'static')}</span>
                    </td>
                    <td class="py-2.5 px-3 text-right whitespace-nowrap space-x-1">
                      <button data-act="restart" data-u="${escapeHtml(u.unit)}" class="px-2 py-1 rounded bg-base-surface hover:bg-base-surface-hover border border-base-border cursor-pointer" title="Перезапустить">🔄 Рестарт</button>
                      <button data-act="${isRunning ? 'stop' : 'start'}" data-u="${escapeHtml(u.unit)}" class="px-2 py-1 rounded ${isRunning ? 'bg-red-500/20 text-red-300 border-red-500/30' : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'} border cursor-pointer">
                        ${isRunning ? '⏹ Стоп' : '▶ Старт'}
                      </button>
                      <button data-act="${isEnabled ? 'disable' : 'enable'}" data-u="${escapeHtml(u.unit)}" class="px-2 py-1 rounded bg-base-surface hover:bg-base-surface-hover border border-base-border cursor-pointer">
                        ${isEnabled ? 'Откл. авто' : 'Вкл. авто'}
                      </button>
                      <button data-logs="${escapeHtml(u.unit)}" class="px-2 py-1 rounded bg-base-surface hover:bg-base-surface-hover border border-base-border cursor-pointer" title="Логи journalctl в Bottom Dock">📜</button>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        `}
      </div>
    `;

    card.querySelector('#sd-m-close')?.addEventListener('click', close);
    card.querySelector('#sd-m-gen')?.addEventListener('click', () => openBasicUnitGeneratorModal());
    card.querySelector('#sd-m-reload-daemon')?.addEventListener('click', () => runUnitAction('', 'daemon-reload'));
    card.querySelector('#sd-m-refresh')?.addEventListener('click', () => loadUnits());
    card.querySelector('#sd-m-target')?.addEventListener('change', (e) => {
      cachedTarget = targets[Number((e.target as HTMLSelectElement).value)] || targets[0];
      loadUnits();
    });
    card.querySelector('#sd-m-sudo')?.addEventListener('change', (e) => {
      useSudo = (e.target as HTMLInputElement).checked;
    });
    card.querySelector('#sd-m-search')?.addEventListener('input', (e) => {
      searchQuery = (e.target as HTMLInputElement).value;
      paint();
      const input = card.querySelector('#sd-m-search') as HTMLInputElement | null;
      if (input) {
        input.focus();
        input.setSelectionRange(searchQuery.length, searchQuery.length);
      }
    });
    card.querySelectorAll('[data-f]').forEach(btn => {
      btn.addEventListener('click', () => {
        statusFilter = btn.getAttribute('data-f') as any;
        paint();
      });
    });
    card.querySelectorAll('[data-act]').forEach(btn => {
      btn.addEventListener('click', () => {
        const unit = btn.getAttribute('data-u') || '';
        const act = btn.getAttribute('data-act') as any;
        runUnitAction(unit, act);
      });
    });
    card.querySelectorAll('[data-logs]').forEach(btn => {
      btn.addEventListener('click', () => {
        const unit = btn.getAttribute('data-logs') || '';
        cs.logs?.openStream?.({
          id: `journal-${unit}`,
          title: `journalctl: ${unit}`,
          source: 'journalctl',
          cmd: `journalctl -u ${shellQuote(unit)} -n 50 -f --no-pager`,
          hostId: cachedTarget?.mode !== 'local' ? cachedTarget?.hostId : undefined,
          sudo: useSudo
        });
        close();
      });
    });
  };

  loadUnits();
}
