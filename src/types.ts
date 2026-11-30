export interface ExecTarget {
  mode: 'local' | 'ssh' | 'agent';
  hostId?: string;
  agentUrl?: string;
  label: string;
}

export interface ExecOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
  error?: string;
}

export interface SystemdUnitRow {
  unit: string;
  load: string;
  active: string;
  sub: string;
  description: string;
  unitFileState?: string;
}

export interface UnitWarning {
  line: number;
  column: number;
  message: string;
}

export interface BasicUnitInput {
  unitName: string;
  type: 'service' | 'timer';
  description: string;
  execStart?: string;
  user?: string;
  restart?: string;
  onCalendar?: string;
}
