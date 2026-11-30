import { BasicUnitInput, SystemdUnitRow, UnitWarning } from './types';

export function isSystemdUnitFile(pathOrName?: string): boolean {
  if (!pathOrName) return false;
  return /\.(service|timer|mount|socket)$/i.test(pathOrName.trim());
}

const CONFIG_TO_SERVICE_MAP: Array<[RegExp, string]> = [
  [/nginx\.conf|sites-available/i, 'nginx.service'],
  [/postgresql\.conf|pg_hba\.conf/i, 'postgresql.service'],
  [/redis\.conf/i, 'redis-server.service'],
  [/traefik\.ya?ml|ser-.*\.ya?ml/i, 'traefik.service'],
  [/glance\.ya?ml/i, 'glance.service'],
  [/caddyfile/i, 'caddy.service'],
  [/docker|daemon\.json/i, 'docker.service']
];

export function detectAssociatedService(pathOrName?: string): string | null {
  if (!pathOrName) return null;
  const base = pathOrName.split(/[\\/]/).pop() || '';
  if (isSystemdUnitFile(base)) return base;
  for (const [rx, svc] of CONFIG_TO_SERVICE_MAP) {
    if (rx.test(pathOrName)) return svc;
  }
  return null;
}

export function parseSystemdOutline(content: string): Array<{ id: string; label: string; type: string; line: number; children?: any[] }> {
  const lines = content.split('\n');
  const sections: any[] = [];
  let current: any = null;
  let idCounter = 0;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;
    const secMatch = trimmed.match(/^\[([A-Za-z]+)\]$/);
    if (secMatch) {
      current = { id: `sd_${idCounter++}`, label: `[${secMatch[1]}]`, type: 'section', line: i + 1, children: [] };
      sections.push(current);
      continue;
    }
    const kvMatch = trimmed.match(/^([A-Za-z0-9_-]+)\s*=\s*(.*)$/);
    if (kvMatch && current) {
      current.children.push({ id: `sd_${idCounter++}`, label: `${kvMatch[1]} = ${kvMatch[2].slice(0, 28)}`, type: 'string', line: i + 1 });
    }
  }
  return sections;
}

export function lintUnitOffline(content: string, filename = 'app.service'): UnitWarning[] {
  const warnings: UnitWarning[] = [];
  const lines = content.split('\n');
  let hasUnit = false;
  let hasService = false;
  let hasTimer = false;
  let hasExecStart = false;
  let hasOnCalendar = false;
  let currentSection = '';

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const lineNum = i + 1;
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;

    const secMatch = trimmed.match(/^\[([A-Za-z]+)\]$/);
    if (secMatch) {
      currentSection = secMatch[1];
      if (currentSection === 'Unit') hasUnit = true;
      if (currentSection === 'Service') hasService = true;
      if (currentSection === 'Timer') hasTimer = true;
      continue;
    }

    if (!currentSection) {
      warnings.push({ line: lineNum, column: 1, message: 'Директива расположена вне секции ([Unit], [Service], [Install], [Timer])' });
    } else if (!trimmed.includes('=')) {
      warnings.push({ line: lineNum, column: 1, message: 'Ожидается формат Ключ=Значение' });
    }

    if (/^ExecStart\s*=.+/i.test(trimmed)) hasExecStart = true;
    if (/^OnCalendar\s*=.+/i.test(trimmed) || /^OnBootSec\s*=/i.test(trimmed)) hasOnCalendar = true;
  }

  if (!hasUnit) warnings.push({ line: 1, column: 1, message: 'Рекомендуется добавить секцию [Unit] с Description=' });
  if (filename.endsWith('.service') && (!hasService || !hasExecStart)) {
    warnings.push({ line: 1, column: 1, message: 'В .service юните должна присутствовать секция [Service] и директива ExecStart=' });
  }
  if (filename.endsWith('.timer') && (!hasTimer || !hasOnCalendar)) {
    warnings.push({ line: 1, column: 1, message: 'В .timer юните нужна секция [Timer] и OnCalendar= / OnBootSec=' });
  }
  return warnings;
}

export function parseSystemdAnalyzeOutput(stderr: string): UnitWarning[] {
  if (!stderr || !stderr.trim()) return [];
  const warnings: UnitWarning[] = [];
  for (const raw of stderr.split('\n')) {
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

export function parseSystemctlList(unitsStdout: string, filesStdout = ''): SystemdUnitRow[] {
  const states = new Map<string, string>();
  for (const raw of filesStdout.split('\n')) {
    const parts = raw.trim().split(/\s+/);
    if (parts.length >= 2 && /\.(service|timer|socket|mount)$/.test(parts[0])) {
      states.set(parts[0], parts[1]);
    }
  }

  const rows: SystemdUnitRow[] = [];
  for (const raw of unitsStdout.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('UNIT ') || line.startsWith('LOAD ') || /^\d+\s+loaded/.test(line)) continue;
    const m = line.match(/^([^\s]+\.(?:service|timer|socket|mount))\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/);
    if (m) {
      rows.push({
        unit: m[1],
        load: m[2],
        active: m[3],
        sub: m[4],
        description: m[5] || '',
        unitFileState: states.get(m[1]) || 'static'
      });
    }
  }
  return rows;
}

export function generateBasicUnit(input: BasicUnitInput): { filename: string; content: string } {
  const cleanName = input.unitName.trim().replace(/\.(service|timer)$/i, '') || 'custom-app';
  if (input.type === 'timer') {
    return {
      filename: `${cleanName}.timer`,
      content: `[Unit]
Description=${input.description || `${cleanName} Timer`}

[Timer]
OnCalendar=${input.onCalendar || 'daily'}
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
${input.user ? `User=${input.user}\n` : ''}ExecStart=${input.execStart || '/usr/bin/env bash -c "echo running"'}
Restart=${input.restart || 'always'}
RestartSec=5s

[Install]
WantedBy=multi-user.target
`
  };
}
