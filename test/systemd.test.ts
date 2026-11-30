import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectAssociatedService,
  generateBasicUnit,
  isSystemdUnitFile,
  lintUnitOffline,
  parseSystemctlList,
  parseSystemdAnalyzeOutput,
  parseSystemdOutline
} from '../src/unitParser';

test('Systemd: detects unit files and maps config files to services', () => {
  assert.equal(isSystemdUnitFile('glance.service'), true);
  assert.equal(isSystemdUnitFile('backup.timer'), true);
  assert.equal(detectAssociatedService('/etc/nginx/nginx.conf'), 'nginx.service');
  assert.equal(detectAssociatedService('/etc/traefik/traefik.yml'), 'traefik.service');
});

test('Systemd: parses outline sections and directives', () => {
  const unit = `[Unit]\nDescription=Glance\n[Service]\nExecStart=/opt/glance/glance\n`;
  const outline = parseSystemdOutline(unit);
  assert.equal(outline.length, 2);
  assert.equal(outline[0].label, '[Unit]');
  assert.equal(outline[1].children?.length, 1);
});

test('Systemd: offline linter checks required sections and keys', () => {
  const bad = `[Service]\nRestart=always\n`;
  const warnings = lintUnitOffline(bad, 'app.service');
  assert.ok(warnings.some(w => w.message.includes('[Unit]')));
  assert.ok(warnings.some(w => w.message.includes('ExecStart=')));
});

test('Systemd: parses systemd-analyze verify errors with line numbers', () => {
  const err = `/tmp/test.service:8: Unknown lvalue 'Foo' in section 'Service'`;
  const list = parseSystemdAnalyzeOutput(err);
  assert.equal(list.length, 1);
  assert.equal(list[0].line, 8);
});

test('Systemd: parses systemctl list-units and unit-files', () => {
  const uOut = `nginx.service   loaded active running A high performance web server\nglance.service loaded failed failed Glance Dashboard`;
  const fOut = `nginx.service enabled\nglance.service disabled`;
  const rows = parseSystemctlList(uOut, fOut);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].active, 'active');
  assert.equal(rows[0].unitFileState, 'enabled');
  assert.equal(rows[1].unitFileState, 'disabled');
});

test('Systemd: generates basic service and timer unit files', () => {
  const svc = generateBasicUnit({ unitName: 'worker', type: 'service', description: 'Worker', execStart: '/usr/bin/worker' });
  assert.equal(svc.filename, 'worker.service');
  assert.ok(svc.content.includes('ExecStart=/usr/bin/worker'));
  const tmr = generateBasicUnit({ unitName: 'worker', type: 'timer', description: 'Daily timer', onCalendar: 'daily' });
  assert.equal(tmr.filename, 'worker.timer');
  assert.ok(tmr.content.includes('OnCalendar=daily'));
});
