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
      <div id="sd-gen-name-host"></div>
      <div>
        <label class="block text-[11px] cs-sysd-muted mb-1">Тип Unit</label>
        <div id="sd-gen-type-host"></div>
      </div>
    </div>
    <div id="sd-gen-desc-host"></div>
    <div id="sd-gen-svc-fields" class="space-y-2.5">
      <div id="sd-gen-exec-host"></div>
      <div class="grid grid-cols-2 gap-2.5">
        <div id="sd-gen-user-host"></div>
        <div>
          <label class="block text-[11px] cs-sysd-muted mb-1">Restart</label>
          <div id="sd-gen-restart-host"></div>
        </div>
      </div>
    </div>
    <div id="sd-gen-timer-fields" class="hidden">
      <div id="sd-gen-cal-host"></div>
    </div>
  `;

  modal.footerEl.innerHTML = `
    <div class="flex justify-end gap-2 w-full">
      <div id="sd-gen-cancel-host"></div>
      <div id="sd-gen-create-host"></div>
    </div>
  `;

  const svcFields = modal.bodyEl.querySelector('#sd-gen-svc-fields') as HTMLElement;
  const timerFields = modal.bodyEl.querySelector('#sd-gen-timer-fields') as HTMLElement;

  const nameCtrl = cs.ui.renderInput(modal.bodyEl.querySelector('#sd-gen-name-host') as HTMLElement, {
    label: 'Имя службы',
    value: 'my-app',
  });
  const descCtrl = cs.ui.renderInput(modal.bodyEl.querySelector('#sd-gen-desc-host') as HTMLElement, {
    label: 'Description',
    placeholder: 'My Application Service',
  });
  const execCtrl = cs.ui.renderInput(modal.bodyEl.querySelector('#sd-gen-exec-host') as HTMLElement, {
    label: 'ExecStart',
    placeholder: '/usr/local/bin/my-app --port 8080',
    className: 'font-mono',
  });
  const userCtrl = cs.ui.renderInput(modal.bodyEl.querySelector('#sd-gen-user-host') as HTMLElement, {
    label: 'User (опционально)',
    placeholder: 'www-data',
  });
  const calCtrl = cs.ui.renderInput(modal.bodyEl.querySelector('#sd-gen-cal-host') as HTMLElement, {
    label: 'OnCalendar',
    value: '*-*-* 03:00:00',
    className: 'font-mono',
  });
  controllers.push(nameCtrl, descCtrl, execCtrl, userCtrl, calCtrl);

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

  controllers.push(
    cs.ui.renderButton(modal.footerEl.querySelector('#sd-gen-cancel-host') as HTMLElement, {
      label: 'Отмена',
      variant: 'secondary',
      size: 'sm',
      onClick: () => modal.close()
    }),
    cs.ui.renderButton(modal.footerEl.querySelector('#sd-gen-create-host') as HTMLElement, {
      label: 'Создать файл',
      variant: 'primary',
      size: 'sm',
      onClick: async () => {
        const res = generateBasicUnit({
          unitName: nameCtrl.getValue(),
          type: unitType,
          description: descCtrl.getValue(),
          execStart: execCtrl.getValue(),
          user: userCtrl.getValue(),
          restart: restartPolicy,
          onCalendar: calCtrl.getValue()
        });
        await cs.createFile?.(res.filename, res.content);
        await cs.refreshFiles?.();
        cs.showNotification?.(`Создан Unit-файл ${res.filename}`, 'success');
        modal.close();
      }
    })
  );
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
  let errorCallout: { destroy?: () => void } | null = null;
  const controllers: Array<{ destroy?: () => void }> = [];

  const cleanup = () => {
    errorCallout?.destroy?.();
    errorCallout = null;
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
    scrollable: false,
    onClose: cleanup
  });

  modal.headerActionsEl.innerHTML = `
    <div id="sd-m-reload-daemon-host"></div>
    <div id="sd-m-gen-host"></div>
  `;

  modal.subHeaderEl.className = 'cs-sysd-toolbar px-4 sm:px-6 py-3 flex flex-wrap items-center gap-2.5 text-xs';
  modal.subHeaderEl.innerHTML = `
    <div id="sd-m-target-host" style="min-width: 200px;"></div>
    <div id="sd-m-sudo-host" class="px-2.5 py-1 rounded-lg border border-base-border bg-base-surface"></div>
    <div id="sd-m-filter-host" class="flex-1 min-w-[260px]"></div>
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

  const buildFilterTabs = () => {
    const activeCount = units.filter(u => u.active === 'active').length;
    const failedCount = units.filter(u => u.active === 'failed').length;
    return [
      { id: 'all', label: 'Все', badge: units.length },
      { id: 'active', label: 'Active', badge: activeCount, badgeColor: 'emerald' as const },
      { id: 'failed', label: 'Failed', badge: failedCount, badgeColor: 'red' as const }
    ];
  };

  modal.bodyEl.className = 'p-4 text-xs flex-1 flex flex-col min-h-0 gap-3';
  modal.bodyEl.innerHTML = `
    <div id="sd-m-error" class="hidden shrink-0"></div>
    <div id="sd-m-table-host" class="flex-1 min-h-0"></div>
  `;

  const errorEl = modal.bodyEl.querySelector('#sd-m-error') as HTMLElement;
  const tableHost = modal.bodyEl.querySelector('#sd-m-table-host') as HTMLElement;

  const tableCtrl = cs.ui.renderTable(tableHost, {
    rowKey: 'unit',
    dense: true,
    fillHeight: true,
    loading: true,
    loadingText: 'Загрузка списка юнитов...',
    emptyTitle: 'Юниты не найдены',
    highlightRow: (u: SystemdUnitRow) => Boolean(associatedUnit && associatedUnit === u.unit),
    columns: [
      {
        key: 'unit',
        label: 'Unit',
        sortable: true,
        sortValue: (u: SystemdUnitRow) => u.unit,
        render: (u: SystemdUnitRow) => ({
          html: `<div class="font-mono font-semibold cs-sysd-primary">${escapeHtml(u.unit)}</div>` +
            (u.description ? `<div class="text-[11px] cs-sysd-muted truncate max-w-xs">${escapeHtml(u.description)}</div>` : '')
        })
      },
      {
        key: 'active',
        label: 'Статус',
        sortable: true,
        sortValue: (u: SystemdUnitRow) => `${u.active}:${u.sub}`,
        render: (u: SystemdUnitRow) => ({
          badge: {
            text: `${u.active} (${u.sub})`,
            variant: u.active === 'active' ? 'success' : u.active === 'failed' ? 'error' : 'neutral'
          }
        })
      },
      {
        key: 'unitFileState',
        label: 'Автозапуск',
        hideBelow: 'sm',
        sortable: true,
        sortValue: (u: SystemdUnitRow) => u.unitFileState || 'static',
        render: (u: SystemdUnitRow) => ({
          badge: {
            text: u.unitFileState || 'static',
            variant: u.unitFileState === 'enabled' ? 'info' : 'neutral'
          }
        })
      },
      {
        key: 'actions',
        label: 'Действия',
        align: 'right',
        render: (u: SystemdUnitRow) => {
          const isRunning = u.active === 'active';
          const isEnabled = u.unitFileState === 'enabled';
          return {
            actions: [
              {
                label: '🔄 Рестарт',
                title: 'Перезапустить',
                variant: 'secondary',
                size: 'xs',
                onClick: () => runUnitAction(u.unit, 'restart')
              },
              {
                label: isRunning ? '⏹ Стоп' : '▶ Старт',
                variant: isRunning ? 'danger' : 'primary',
                size: 'xs',
                onClick: () => runUnitAction(u.unit, isRunning ? 'stop' : 'start')
              },
              {
                label: isEnabled ? 'Откл. авто' : 'Вкл. авто',
                variant: 'outline',
                size: 'xs',
                onClick: () => runUnitAction(u.unit, isEnabled ? 'disable' : 'enable')
              },
              {
                label: '📜',
                title: 'Логи journalctl в Bottom Dock',
                variant: 'ghost',
                size: 'xs',
                onClick: () => {
                  cs.logs?.openStream?.({
                    id: `journal-${u.unit}`,
                    title: `journalctl: ${u.unit}`,
                    source: 'journalctl',
                    cmd: `journalctl -u ${shellQuote(u.unit)} -n 50 -f --no-pager`,
                    hostId: cachedTarget?.mode !== 'local' ? cachedTarget?.hostId : undefined,
                    sudo: useSudo
                  });
                  modal.close();
                }
              }
            ]
          };
        }
      }
    ],
    data: []
  });
  controllers.push(tableCtrl);

  const paintTable = () => {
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

    if (errorMsg) {
      errorCallout?.destroy?.();
      errorCallout = cs.ui.renderCallout(errorEl, {
        variant: 'error',
        title: 'Ошибка Systemd',
        message: errorMsg
      });
      errorEl.classList.remove('hidden');
      tableHost.classList.add('hidden');
    } else {
      errorCallout?.destroy?.();
      errorCallout = null;
      errorEl.classList.add('hidden');
      tableHost.classList.remove('hidden');
      tableCtrl.update({
        loading,
        data: filtered.slice(0, 120)
      });
    }
  };

  const filterBarCtrl = cs.ui.renderFilterBar(
    modal.subHeaderEl.querySelector('#sd-m-filter-host') as HTMLElement,
    {
      searchValue: searchQuery,
      searchPlaceholder: 'Поиск юнита (nginx, docker, glance...)',
      onSearchChange: (val: string) => {
        searchQuery = val;
        paintTable();
      },
      tabs: buildFilterTabs(),
      activeTabId: statusFilter,
      onTabChange: (id: string) => {
        statusFilter = (id as 'all' | 'active' | 'failed') || 'all';
        filterBarCtrl.setActiveTabId(statusFilter);
        paintTable();
      },
      actions: [
        {
          label: '↻',
          title: 'Обновить список',
          variant: 'secondary',
          size: 'sm',
          onClick: () => loadUnits()
        }
      ]
    }
  );
  controllers.push(filterBarCtrl);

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
    filterBarCtrl.update({ tabs: buildFilterTabs(), activeTabId: statusFilter });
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

  controllers.push(
    cs.ui.renderButton(modal.headerActionsEl.querySelector('#sd-m-reload-daemon-host') as HTMLElement, {
      label: '⚡ daemon-reload',
      variant: 'secondary',
      size: 'xs',
      onClick: () => runUnitAction('', 'daemon-reload')
    }),
    cs.ui.renderButton(modal.headerActionsEl.querySelector('#sd-m-gen-host') as HTMLElement, {
      label: '+ Новый Unit',
      variant: 'primary',
      size: 'xs',
      onClick: () => openBasicUnitGeneratorModal()
    })
  );

  loadUnits();
}
