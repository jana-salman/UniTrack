import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, rmdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { archivePath, encryptedExport, transfer } from './hosted-recovery.mjs';

const run = (code) => [process.execPath, '-e', code];
const emit = run("process.stdout.write('synthetic bytes')");
const echo = run('process.stdin.pipe(process.stdout)');
const fail = run('process.exitCode = 3');
const wait = run('setInterval(() => {}, 1000)');

test('rejects unsafe archive destinations', async () => {
  await assert.rejects(archivePath('relative.dump.cms'), /absolute/);
  await assert.rejects(archivePath(path.resolve('archive.dump.cms')), /outside Git/);
});

test('never replaces existing archives and removes partials after stream failures', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'unitrack-recovery-test-'));
  const archive = path.join(directory, 'fixture.dump.cms');
  try {
    await assert.rejects(encryptedExport(fail, echo, archive));
    await assert.rejects(encryptedExport(emit, fail, archive));
    assert.deepEqual(await readdir(directory), []);
    await encryptedExport(emit, echo, archive);
    await assert.rejects(encryptedExport(run("process.stdout.write('other')"), echo, archive));
    assert.equal(await readFile(archive, 'utf8'), 'synthetic bytes');
    assert.deepEqual(await readdir(directory), ['fixture.dump.cms']);
  } finally {
    // Only the unique test files can be removed.
    await rm(archive, { force: true });
    await rmdir(directory);
  }
});

test('interrupting a stream terminates both processes', async () => {
  await assert.rejects(transfer(wait, wait, null, AbortSignal.timeout(100)));
});
