import { getCS } from '@config-studio/plugin-sdk';
import { openBasicUnitGeneratorModal, openSystemdMatrixModal, runSystemdVerify } from './ui/systemdModal';
import { detectAssociatedService, isSystemdUnitFile, parseSystemdOutline } from './unitParser';

const PLUGIN_ID = 'systemd';

export function initializePlugin(manifest?: { id?: string; name?: string; version?: string }): void {
  const cs = getCS();
  if (!cs) {
    console.warn('[Systemd Studio] ConfigStudio API not found.');
    return;
  }

  // 1. Outline Provider for systemd unit syntax
  if (typeof cs.registerOutlineProvider === 'function') {
    for (const lang of ['ini', 'systemd', 'service', 'timer', 'conf', 'plaintext']) {
      cs.registerOutlineProvider({
        language: lang,
        parse: (content: string, filename: string) => (isSystemdUnitFile(filename) ? parseSystemdOutline(content) : []),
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
      { id: 'generator', label: 'Создать Unit', onClick: () => openBasicUnitGeneratorModal() },
    ],
    onClick: (optionId?: string) => {
      if (optionId === 'verify') {
        void runSystemdVerify(true);
        return;
      }
      if (optionId === 'generator') {
        openBasicUnitGeneratorModal();
        return;
      }
      void openSystemdMatrixModal();
    },
  });

  // 3. Context Menu with auto-detected associated unit
  cs.registerContextMenu?.({
    id: 'systemd-open-matrix-ctx',
    pluginId: PLUGIN_ID,
    label: '⚙️ Управление службами Systemd',
    group: 'tools',
    onClick: () => openSystemdMatrixModal(),
  });

  cs.registerContextMenu?.({
    id: 'systemd-journal-ctx',
    pluginId: PLUGIN_ID,
    label: '📜 Логи связанной службы (journalctl)',
    group: 'tools',
    isVisible: (target) => {
      const ref = typeof target === 'string' ? target : target?.path || target?.name;
      return Boolean(detectAssociatedService(ref));
    },
    onClick: (target) => {
      const ref = typeof target === 'string' ? target : target?.path || target?.name;
      const unit = detectAssociatedService(ref);
      if (unit) {
        cs.logs?.openStream?.({
          id: `journal-${unit}`,
          title: `journalctl: ${unit}`,
          source: 'journalctl',
          cmd: `journalctl -u ${unit} -n 50 -f --no-pager`,
        });
      }
    },
  });

  // 4. Automatic Verify on Save & Open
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

  console.log('[Systemd Studio v1.0.5] Loaded.');
}

if (typeof window !== 'undefined') {
  initializePlugin();
}
