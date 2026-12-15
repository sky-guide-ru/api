// Пересчёт контрольных профилей после сборки: отдельный процесс, одни входные данные, итог в историю
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createImpactRunner, impactSummary } from '../src/catalog-impact.js';

const REPORT = { from: 'A', to: 'B', total: 2, problems: 1, cycles: 0, sameInputs: true, profiles: [{ id: 'mid', label: 'Середина', changes: [{}, {}], problems: [{}], unexplained: 1 }] };

function fakeSpawn(calls, { fail = false } = {}) {
  return (bin, args) => {
    calls.push(args);
    const p = new EventEmitter(); p.pid = 0; p.stderr = new EventEmitter();
    const arg = k => args[args.indexOf(`--${k}`) + 1];
    setImmediate(() => {
      if (fail) { p.stderr.emit('data', 'boom\n'); p.emit('exit', 1); return; }
      fs.writeFileSync(arg('out'), '{}');
      if (args.includes('--report')) fs.writeFileSync(arg('report'), JSON.stringify(REPORT));
      p.emit('exit', 0);
    });
    return p;
  };
}

test('обе версии считаются на одних часах, ценах и NEU; итог — в отчёт', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-imp-'));
  for (const f of ['prev.gz', 'next.gz', 'neu.zip']) fs.writeFileSync(path.join(dir, f), f);
  const calls = [];
  const r = createImpactRunner({ dir, script: 'run.js', neuZip: () => path.join(dir, 'neu.zip'), prices: () => ({ bazaar: [['X', { buy: 1 }]] }), clock: () => 42, spawn: fakeSpawn(calls), log: () => {} });
  const rep = await new Promise(res => r.run({ prevFile: path.join(dir, 'prev.gz'), nextFile: path.join(dir, 'next.gz'), from: 'A', to: 'B', done: res }));
  assert.equal(rep.total, 2);
  assert.equal(calls.length, 2);
  const val = (args, k) => args[args.indexOf(`--${k}`) + 1];
  for (const k of ['now', 'prices', 'neu']) assert.equal(val(calls[0], k), val(calls[1], k), `одинаковый --${k}`);
  assert.equal(val(calls[0], 'now'), '42');
  assert.ok(calls[1].includes('--report'));
  assert.equal(r.latest().to, 'B');
  assert.equal(r.report('B').total, 2);
  assert.deepEqual(impactSummary(rep), { total: 2, problems: 1, cycles: 0, sameInputs: true, codeChanged: false, unexplained: 1, profiles: { mid: { changes: 2, problems: 1 } } });
});

test('сбой процесса не роняет сайт: ошибка в статусе', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-imp-'));
  for (const f of ['prev.gz', 'next.gz']) fs.writeFileSync(path.join(dir, f), f);
  const r = createImpactRunner({ dir, script: 'run.js', neuZip: () => null, prices: () => ({}), spawn: fakeSpawn([], { fail: true }), log: () => {} });
  const rep = await r.run({ prevFile: path.join(dir, 'prev.gz'), nextFile: path.join(dir, 'next.gz'), from: 'A', to: 'B' });
  assert.equal(rep, null);
  assert.match(r.status().error, /кодом 1: boom/);
});

test('зависший процесс останавливается по времени, очередь не встаёт', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-imp-'));
  for (const f of ['prev.gz', 'next.gz']) fs.writeFileSync(path.join(dir, f), f);
  let killed = false;
  const spawn = () => { const p = new EventEmitter(); p.pid = 0; p.stderr = new EventEmitter(); p.kill = () => { killed = true; setImmediate(() => p.emit('exit', null)); }; return p; };
  const r = createImpactRunner({ dir, script: 'run.js', neuZip: () => null, prices: () => ({}), spawn, limitMs: 20, log: () => {} });
  const rep = await r.run({ prevFile: path.join(dir, 'prev.gz'), nextFile: path.join(dir, 'next.gz'), from: 'A', to: 'B' });
  assert.equal(rep, null);
  assert.ok(killed);
  assert.match(r.status().error, /превышено время/);
  assert.equal(r.status().running, false);
});
