import { openBasicUnitGeneratorModal, openSystemdMatrixModal, runSystemdVerify } from './ui/systemdModal';
import { detectAssociatedService, isSystemdUnitFile, parseSystemdOutline } from './unitParser';

const PLUGIN_ID = 'systemd';

export function initializePlugin(manifest?: { id?: string; name?: string; version?: string }): void {
  const cs = (typeof window !== 'undefined' ? (window as any).ConfigStudio : undefined) || (globalThis as any).ConfigStudio;
  if (!cs) {
    console.warn('[Systemd Studio] ConfigStudio API not found.');
    return;
  }

  // 1. Outline Provider for systemd unit syntax
  if (typeof cs.registerOutlineProvider === 'function') {
    for (const lang of ['ini', 'systemd', 'service', 'timer', 'conf', 'plaintext']) {
      cs.registerOutlineProvider({
        language: lang,
        parse: (content: string, filename: string) => isSystemdUnitFile(filename) ? parseSystemdOutline(content) : []
      });
    }
  }

  // 2. Toolbar Split Action Button
  cs.registerToolbarButton?.({
    id: `${manifest?.id || PLUGIN_ID}-action`,
    pluginId: manifest?.id || PLUGIN_ID,
    label: 'Systemd:',
    title: 'Systemd Studio — Панель служб, конструктор Unit и journalctl',
    icon: 'cpu',
    options: [
      { id: 'panel', label: 'Панель служб', isDefault: true, onClick: () => openSystemdMatrixModal() },
      { id: 'verify', label: 'Проверить Unit (analyze)', onClick: () => runSystemdVerify(true) },
      { id: 'generator', label: 'Создать Unit', onClick: () => openBasicUnitGeneratorModal() }
    ],
    onClick: (optionId?: string) => {
      if (optionId === 'verify') return runSystemdVerify(true);
      if (optionId === 'generator') return openBasicUnitGeneratorModal();
      return openSystemdMatrixModal();
    }
  });

  // 3. Context Menu with auto-detected associated unit
  cs.registerContextMenu?.({
    id: 'systemd-open-matrix-ctx',
    pluginId: PLUGIN_ID,
    label: '⚙️ Управление службами Systemd',
    group: 'tools',
    onClick: () => openSystemdMatrixModal()
  });

  cs.registerContextMenu?.({
    id: 'systemd-journal-ctx',
    pluginId: PLUGIN_ID,
    label: '📜 Логи связанной службы (journalctl)',
    group: 'tools',
    isVisible: (target: any) => Boolean(detectAssociatedService(target?.path || target?.name)),
    onClick: (target: any) => {
      const unit = detectAssociatedService(target?.path || target?.name);
      if (unit) {
        cs.logs?.openStream?.({
          id: `journal-${unit}`,
          title: `journalctl: ${unit}`,
          source: 'journalctl',
          cmd: `journalctl -u ${unit} -n 50 -f --no-pager`
        });
      }
    }
  });

  // 4. Automatic Verify on Save & Open
  cs.onFileSave?.((file: any) => {
    if (isSystemdUnitFile(file?.path || file?.name)) {
      runSystemdVerify(false);
    }
  });
  cs.onFileOpen?.((file: any) => {
    if (isSystemdUnitFile(file?.path || file?.name)) {
      setTimeout(() => runSystemdVerify(false), 180);
    }
  });

  console.log('[Systemd Studio v1.0.0] Loaded.');
}

if (typeof window !== 'undefined') {
  initializePlugin();
}
