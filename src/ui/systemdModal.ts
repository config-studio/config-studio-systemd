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
  let unitType: 'service' | 'timer' = 'service';
  let restartPolicy = 'always';
  const controllers: Array<{ destroy?: () => void }> = [];

  const cleanup = () => {
    while (controllers.length > 0) {
      controllers.pop()?.destroy?.();
    }
  };

  const modal = cs.ui.renderModal({
    id: 'cs-sysd-gen-modal',
    title: 'Базовый конструктор Unit-файла',
    subtitle: 'Создание .service или .timer в текущем проекте',
    size: 'md',
    showFooter: true,
    footerJustify: 'end',
    onClose: cleanup
  });

  modal.bodyEl.className = 'p-5 space-y-3 text-xs';
  modal.bodyEl.innerHTML = `
    <div class="grid grid-cols-2 gap-2.5">
      <div>
        <label class="block text-[11px] cs-sysd-muted mb-1">Имя службы</label>
        <input id="sd-gen-name" type="text" value="my-app" class="w-full px-3 py-1.5 rounded-lg cs-sysd-input outline-none" />
      </div>
      <div>
        <label class="block text-[11px] cs-sysd-muted mb-1">Тип Unit</label>
        <div id="sd-gen-type-host"></div>
      </div>
    </div>
    <div>
      <label class="block text-[11px] cs-sysd-muted mb-1">Description</label>
      <input id="sd-gen-desc" type="text" placeholder="My Application Service" class="w-full px-3 py-1.5 rounded-lg cs-sysd-input outline-none" />
    </div>
    <div id="sd-gen-svc-fields" class="space-y-2.5">
      <div>
        <label class="block text-[11px] cs-sysd-muted mb-1">ExecStart</label>
        <input id="sd-gen-exec" type="text" placeholder="/usr/local/bin/my-app --port 8080" class="w-full px-3 py-1.5 rounded-lg cs-sysd-input outline-none font-mono" />
      </div>
      <div class="grid grid-cols-2 gap-2.5">
        <div>
          <label class="block text-[11px] cs-sysd-muted mb-1">User (опционально)</label>
          <input id="sd-gen-user" type="text" placeholder="www-data" class="w-full px-3 py-1.5 rounded-lg cs-sysd-input outline-none" />
        </div>
        <div>
          <label class="block text-[11px] cs-sysd-muted mb-1">Restart</label>
          <div id="sd-gen-restart-host"></div>
        </div>
      </div>
    </div>
    <div id="sd-gen-timer-fields" class="hidden">
      <label class="block text-[11px] cs-sysd-muted mb-1">OnCalendar</label>
      <input id="sd-gen-cal" type="text" value="*-*-* 03:00:00" class="w-full px-3 py-1.5 rounded-lg cs-sysd-input outline-none font-mono" />
    </div>
  `;

  modal.footerEl.innerHTML = `
    <div class="flex justify-end gap-2 w-full">
      <button id="sd-gen-cancel" class="px-3 py-1.5 rounded-lg cs-sysd-btn cursor-pointer text-xs">Отмена</button>
      <button id="sd-gen-create" class="px-4 py-1.5 rounded-lg bg-accent text-slate-950 font-bold cursor-pointer text-xs">Создать файл</button>
    </div>
  `;

  const svcFields = modal.bodyEl.querySelector('#sd-gen-svc-fields') as HTMLElement;
  const timerFields = modal.bodyEl.querySelector('#sd-gen-timer-fields') as HTMLElement;

  const typeHost = modal.bodyEl.querySelector('#sd-gen-type-host') as HTMLElement;
  controllers.push(
    cs.ui.renderDropdown(typeHost, {
      size: 'sm',
      value: unitType,
      options: [
        { value: 'service', label: '.service', badge: 'SVC', badgeColor: 'blue' },
        { value: 'timer', label: '.timer', badge: 'TMR', badgeColor: 'purple' }
      ],
      onChange: (val: string) => {
        unitType = val === 'timer' ? 'timer' : 'service';
        svcFields.classList.toggle('hidden', unitType === 'timer');
        timerFields.classList.toggle('hidden', unitType !== 'timer');
      }
    })
  );

  const restartHost = modal.bodyEl.querySelector('#sd-gen-restart-host') as HTMLElement;
  controllers.push(
    cs.ui.renderDropdown(restartHost, {
      size: 'sm',
      value: restartPolicy,
      options: [
        { value: 'always', label: 'always' },
        { value: 'on-failure', label: 'on-failure' },
        { value: 'no', label: 'no' }
      ],
      onChange: (val: string) => {
        restartPolicy = val || 'always';
      }
    })
  );

  modal.footerEl.querySelector('#sd-gen-cancel')?.addEventListener('click', () => modal.close());
  modal.footerEl.querySelector('#sd-gen-create')?.addEventListener('click', async () => {
    const res = generateBasicUnit({
      unitName: (modal.bodyEl.querySelector('#sd-gen-name') as HTMLInputElement).value,
      type: unitType,
      description: (modal.bodyEl.querySelector('#sd-gen-desc') as HTMLInputElement).value,
      execStart: (modal.bodyEl.querySelector('#sd-gen-exec') as HTMLInputElement).value,
      user: (modal.bodyEl.querySelector('#sd-gen-user') as HTMLInputElement).value,
      restart: restartPolicy,
      onCalendar: (modal.bodyEl.querySelector('#sd-gen-cal') as HTMLInputElement).value
    });
    await cs.createFile?.(res.filename, res.content);
    await cs.refreshFiles?.();
    cs.showNotification?.(`Создан Unit-файл ${res.filename}`, 'success');
    modal.close();
  });
}

/**
 * Traefik-style interactive Matrix panel for Systemd services & timers
 */
export async function openSystemdMatrixModal(): Promise<void> {
  const cs = (typeof window !== 'undefined' ? (window as any).ConfigStudio : undefined) || (globalThis as any).ConfigStudio;
  const targets = await listExecTargets(PLUGIN_ID);
  if (!cachedTarget) cachedTarget = targets[0];

  const activeFile = cs?.getActiveFile?.();
  const associatedUnit = detectAssociatedService(activeFile?.path || activeFile?.name);

  let units: SystemdUnitRow[] = [];
  let searchQuery = '';
  let statusFilter: 'all' | 'active' | 'failed' = 'all';
  let loading = true;
  let errorMsg = '';
  const controllers: Array<{ destroy?: () => void }> = [];

  const cleanup = () => {
    while (controllers.length > 0) {
      controllers.pop()?.destroy?.();
    }
  };

  const modal = cs.ui.renderModal({
    id: 'cs-sysd-matrix-modal',
    title: 'Матрица служб Systemd',
    subtitle: `Управление сервисами и таймерами на Local / SSH / Agent${associatedUnit ? ` • Контекст: ${associatedUnit}` : ''}`,
    size: 'xxl',
    height: 'full',
    allowMaximize: true,
    orientation: 'both',
    onClose: cleanup
  });

  modal.headerActionsEl.innerHTML = `
    <button id="sd-m-reload-daemon" class="px-2.5 py-1.5 rounded-lg cs-sysd-btn text-xs cursor-pointer whitespace-nowrap">⚡ daemon-reload</button>
    <button id="sd-m-gen" class="px-2.5 py-1.5 rounded-lg bg-accent text-slate-950 font-bold text-xs cursor-pointer whitespace-nowrap">+ Новый Unit</button>
  `;

  modal.subHeaderEl.className = 'cs-sysd-toolbar px-4 sm:px-6 py-3 flex flex-wrap items-center gap-2.5 text-xs';
  modal.subHeaderEl.innerHTML = `
    <div id="sd-m-target-host" style="min-width: 200px;"></div>
    <div id="sd-m-sudo-host" class="px-2.5 py-1 rounded-lg border border-base-border bg-base-surface"></div>
    <input id="sd-m-search" type="text" value="" placeholder="Поиск юнита (nginx, docker, glance...)"
      style="min-width: 180px;"
      class="flex-1 px-3 py-1.5 rounded-lg cs-sysd-input outline-none text-xs" />
    <div class="flex items-center gap-1">
      <button data-f="all" class="px-2.5 py-1.5 rounded-lg cursor-pointer bg-accent text-slate-950 font-bold">Все (0)</button>
      <button data-f="active" class="px-2.5 py-1.5 rounded-lg cursor-pointer cs-sysd-btn">Active</button>
      <button data-f="failed" class="px-2.5 py-1.5 rounded-lg cursor-pointer cs-sysd-btn">Failed</button>
    </div>
    <button id="sd-m-refresh" class="px-2.5 py-1.5 rounded-lg cs-sysd-btn cursor-pointer" title="Обновить список">↻</button>
  `;

  const targetDropdown = cs.ui.renderDropdown(
    modal.subHeaderEl.querySelector('#sd-m-target-host') as HTMLElement,
    {
      size: 'sm',
      searchable: targets.length > 5,
      value: targets.indexOf(cachedTarget) >= 0 ? String(targets.indexOf(cachedTarget)) : '0',
      options: targets.map((t, i) => ({
        value: String(i),
        label: t.label,
        badge: t.mode.toUpperCase(),
        badgeColor: t.mode === 'local' ? 'blue' : t.mode === 'ssh' ? 'purple' : 'green'
      })),
      onChange: (val: string) => {
        cachedTarget = targets[Number(val)] || targets[0];
        loadUnits();
      }
    }
  );
  controllers.push(targetDropdown);

  const sudoToggle = cs.ui.renderToggle(
    modal.subHeaderEl.querySelector('#sd-m-sudo-host') as HTMLElement,
    {
      size: 'sm',
      checked: useSudo,
      label: 'sudo',
      onChange: (checked: boolean) => {
        useSudo = checked;
      }
    }
  );
  controllers.push(sudoToggle);

  const prefixCmd = (cmd: string) => (useSudo ? `sudo -n ${cmd}` : cmd);

  const syncFilterButtons = () => {
    const allBtn = modal.subHeaderEl.querySelector('[data-f="all"]');
    if (allBtn) allBtn.textContent = `Все (${units.length})`;
    (modal.subHeaderEl as HTMLElement).querySelectorAll('[data-f]').forEach((btn: Element) => {
      const f = btn.getAttribute('data-f');
      btn.className =
        f === statusFilter
          ? f === 'active'
            ? 'px-2.5 py-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/20 text-emerald-300 font-bold cursor-pointer'
            : f === 'failed'
              ? 'px-2.5 py-1.5 rounded-lg border border-red-500/30 bg-red-500/20 text-red-300 font-bold cursor-pointer'
              : 'px-2.5 py-1.5 rounded-lg bg-accent text-slate-950 font-bold cursor-pointer'
          : 'px-2.5 py-1.5 rounded-lg cs-sysd-btn cursor-pointer';
    });
  };

  const paintTable = () => {
    syncFilterButtons();

    const filtered = units.filter(u => {
      if (statusFilter === 'active' && u.active !== 'active') return false;
      if (statusFilter === 'failed' && u.active !== 'failed') return false;
      if (
        searchQuery &&
        !u.unit.toLowerCase().includes(searchQuery.toLowerCase()) &&
        !u.description.toLowerCase().includes(searchQuery.toLowerCase())
      ) {
        return false;
      }
      return true;
    });

    modal.bodyEl.className = 'p-4 text-xs';
    modal.bodyEl.innerHTML = loading
      ? `<div class="p-8 text-center cs-sysd-muted">Загрузка списка юнитов...</div>`
      : errorMsg
        ? `<div class="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300">${escapeHtml(errorMsg)}</div>`
        : filtered.length === 0
          ? `<div class="p-8 text-center cs-sysd-muted">Юниты не найдены</div>`
          : `
            <table class="cs-sysd-table w-full text-left border-collapse">
              <thead>
                <tr class="text-[10px] uppercase tracking-wider border-b border-base-border">
                  <th class="py-2 px-3">Unit</th>
                  <th class="py-2 px-3">Статус</th>
                  <th class="py-2 px-3">Автозапуск</th>
                  <th class="py-2 px-3 text-right">Действия</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-base-border/50">
                ${filtered.slice(0, 120).map(u => {
                  const isRunning = u.active === 'active';
                  const isEnabled = u.unitFileState === 'enabled';
                  const badgeCls = isRunning
                    ? 'cs-sysd-badge-active'
                    : u.active === 'failed'
                      ? 'cs-sysd-badge-failed'
                      : 'cs-sysd-badge-inactive';
                  const highlight = associatedUnit === u.unit ? 'bg-accent/5' : '';
                  return `
                    <tr class="hover:bg-base-surface-hover/80 ${highlight}">
                      <td class="py-2.5 px-3">
                        <div class="font-mono font-semibold cs-sysd-primary">${escapeHtml(u.unit)}</div>
                        <div class="text-[11px] cs-sysd-muted truncate max-w-xs">${escapeHtml(u.description)}</div>
                      </td>
                      <td class="py-2.5 px-3 whitespace-nowrap">
                        <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold ${badgeCls}">${escapeHtml(u.active)} (${escapeHtml(u.sub)})</span>
                      </td>
                      <td class="py-2.5 px-3 whitespace-nowrap">
                        <span class="text-[11px] font-mono ${isEnabled ? 'text-emerald-400' : 'cs-sysd-muted'}">${escapeHtml(u.unitFileState || 'static')}</span>
                      </td>
                      <td class="py-2.5 px-3 text-right whitespace-nowrap space-x-1">
                        <button data-act="restart" data-u="${escapeHtml(u.unit)}" class="px-2 py-1 rounded cs-sysd-btn cursor-pointer" title="Перезапустить">🔄 Рестарт</button>
                        <button data-act="${isRunning ? 'stop' : 'start'}" data-u="${escapeHtml(u.unit)}" class="px-2 py-1 rounded ${isRunning ? 'bg-red-500/20 text-red-300 border-red-500/30' : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'} border cursor-pointer">
                          ${isRunning ? '⏹ Стоп' : '▶ Старт'}
                        </button>
                        <button data-act="${isEnabled ? 'disable' : 'enable'}" data-u="${escapeHtml(u.unit)}" class="px-2 py-1 rounded cs-sysd-btn cursor-pointer">
                          ${isEnabled ? 'Откл. авто' : 'Вкл. авто'}
                        </button>
                        <button data-logs="${escapeHtml(u.unit)}" class="px-2 py-1 rounded cs-sysd-btn cursor-pointer" title="Логи journalctl в Bottom Dock">📜</button>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          `;

    (modal.bodyEl as HTMLElement).querySelectorAll('[data-act]').forEach((btn: Element) => {
      btn.addEventListener('click', () => {
        const unit = btn.getAttribute('data-u') || '';
        const act = btn.getAttribute('data-act') as any;
        runUnitAction(unit, act);
      });
    });

    (modal.bodyEl as HTMLElement).querySelectorAll('[data-logs]').forEach((btn: Element) => {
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
        modal.close();
      });
    });
  };

  const loadUnits = async () => {
    loading = true;
    errorMsg = '';
    paintTable();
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
    paintTable();
  };

  const runUnitAction = async (unitName: string, action: 'start' | 'stop' | 'restart' | 'enable' | 'disable' | 'daemon-reload') => {
    const cmd =
      action === 'daemon-reload'
        ? prefixCmd('systemctl daemon-reload')
        : prefixCmd(`systemctl ${action} ${shellQuote(unitName)}`);
    const res = await executeOnTarget(PLUGIN_ID, cachedTarget!, cmd);
    if (res.exitCode === 0) {
      cs.showNotification?.(`${action} для ${unitName || 'systemd'} выполнен`, 'success');
    } else {
      cs.showNotification?.(`Ошибка ${action}: ${res.stderr || res.error}`, 'error');
    }
    await loadUnits();
  };

  modal.headerActionsEl.querySelector('#sd-m-gen')?.addEventListener('click', () => openBasicUnitGeneratorModal());
  modal.headerActionsEl.querySelector('#sd-m-reload-daemon')?.addEventListener('click', () => runUnitAction('', 'daemon-reload'));
  modal.subHeaderEl.querySelector('#sd-m-refresh')?.addEventListener('click', () => loadUnits());
  modal.subHeaderEl.querySelector('#sd-m-search')?.addEventListener('input', (e: Event) => {
    searchQuery = (e.target as HTMLInputElement).value;
    paintTable();
  });
  (modal.subHeaderEl as HTMLElement).querySelectorAll('[data-f]').forEach((btn: Element) => {
    btn.addEventListener('click', () => {
      statusFilter = btn.getAttribute('data-f') as any;
      paintTable();
    });
  });

  loadUnits();
}
