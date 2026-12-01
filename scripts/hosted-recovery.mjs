import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { link, open, readFile, realpath, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const pgEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG/i.test(key)));

export async function transfer(producer, consumer, output, signal) {
  const children = [];
  function launch([program, ...args], stdin) {
    const child = spawn(program, args, { env: pgEnv, stdio: [stdin, 'pipe', 'ignore'] });
    children.push(child);
    const done = new Promise((resolve, reject) => {
      child.once('error', () => reject(new Error('Recovery tool could not start.')));
      child.once('close', (code) => code === 0 ? resolve() : reject(new Error('Recovery tool failed. Output is suppressed.')));
    });
    return { child, done };
  }
  signal?.throwIfAborted();
  const stop = () => { for (const child of children) child.kill(); };
  signal?.addEventListener('abort', stop, { once: true });
  const source = launch(producer, 'inherit');
  const sink = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  if (!consumer) {
    try {
      await Promise.all([source.done, pipeline(source.child.stdout, output ?? sink)]);
    } catch (error) {
      source.child.kill();
      await Promise.allSettled([source.done]);
      throw error;
    } finally {
      signal?.removeEventListener('abort', stop);
    }
    return;
  }
  const target = launch(consumer, 'pipe');
  try {
    await Promise.all([
      source.done,
      target.done,
      pipeline(source.child.stdout, target.child.stdin),
      pipeline(target.child.stdout, output ?? sink),
    ]);
  } catch (error) {
    for (const child of children) child.kill();
    await Promise.allSettled([source.done, target.done]);
    throw error;
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

export async function encryptedExport(producer, encryption, destination, signal) {
  const partial = path.join(path.dirname(destination), `.unitrack-${randomUUID()}.part`);
  const file = await open(partial, 'wx', 0o600);
  try {
    await transfer(producer, encryption, file.createWriteStream(), signal);
    signal?.throwIfAborted();
    // Hard linking publishes the finished archive without replacing an existing file.
    await link(partial, destination);
  } finally {
    await file.close();
    await rm(partial, { force: true });
  }
}

export async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function inside(candidate, parent) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

export async function archivePath(value) {
  if (!value || !path.isAbsolute(value) || !/^[a-z0-9][a-z0-9_-]*\.dump\.cms$/i.test(path.basename(value))) {
    throw new Error('Supply an absolute path with a simple .dump.cms filename.');
  }
  const directory = await realpath(path.dirname(value));
  if (directory.startsWith('\\\\') || /(^|[\\/])(?:onedrive[^\\/]*|dropbox[^\\/]*|sharepoint[^\\/]*|google drive)([\\/]|$)/i.test(directory) ||
      inside(directory, await realpath(root)) || Object.entries(process.env).some(([key, folder]) =>
        /^OneDrive/i.test(key) && folder && path.isAbsolute(folder) && inside(directory, folder))) {
    throw new Error('The archive directory must be local, outside Git and outside cloud sync.');
  }
  return path.join(directory, path.basename(value));
}

function approvedProject() {
  const example = execFileSync('git', ['-C', root, 'show', '51e31b04d36a4e39a9de9befbbb863f875596af4:apps/web/.env.example'], { encoding: 'utf8' });
  const match = /^NEXT_PUBLIC_SUPABASE_URL=https:\/\/([a-z0-9]{20})\.supabase\.co\/?\r?$/m.exec(example);
  if (!match) throw new Error('Approved project could not be resolved.');
  return match[1];
}

async function main(signal) {
  const [operation, filename, openssl, ...args] = process.argv.slice(2);
  const archive = await archivePath(filename);
  if (!openssl || !path.isAbsolute(openssl)) throw new Error('Supply an absolute path to the approved OpenSSL executable.');
  if (operation === 'backup') {
    const [target, pooler, user, ca, certificate, fingerprint, approval] = args;
    const project = approvedProject();
    if (target !== project || !/^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(pooler ?? '') ||
        !/^[a-z_][a-z0-9_]*$/.test(user ?? '') || !/^[a-f0-9]{64}$/.test(fingerprint ?? '') ||
        approval !== 'EXPORT-APPROVED' || !ca || !path.isAbsolute(ca) || !(await stat(ca)).isFile()) {
      throw new Error('Backup requires the approved project, session pooler, export login, CA, recipient fingerprint and explicit approval.');
    }
    if (!certificate || !path.isAbsolute(certificate)) throw new Error('Supply the approved recipient certificate.');
    const recipient = new X509Certificate(await readFile(certificate));
    if (recipient.fingerprint256.replaceAll(':', '').toLowerCase() !== fingerprint) {
      throw new Error('The recipient certificate does not match the owner-approved SHA-256 fingerprint.');
    }
    const version = execFileSync('pg_dump', ['--version'], { env: pgEnv, encoding: 'utf8' });
    if (!/\b17\.\d+\b/.test(version)) throw new Error('Use PostgreSQL 17 pg_dump.');
    const connection = `host=${pooler} port=5432 dbname=postgres user=${user}.${project} sslmode=verify-full connect_timeout=10`;
    // CA is a public local file. Quote it for libpq keyword/value syntax.
    const quotedCa = ca.replace(/[\\']/g, '\\$&');
    process.stderr.write('Enter the approved database password at the pg_dump prompt.\n');
    await encryptedExport(
      ['pg_dump', '-W', '--format=custom', '--lock-wait-timeout=5s', '--dbname', `${connection} sslrootcert='${quotedCa}'`],
      [openssl, 'cms', '-encrypt', '-binary', '-aes-256-gcm', '-stream', '-outform', 'DER', certificate],
      archive, signal,
    );
    process.stdout.write(`Encrypted backup SHA-256 ${await digest(archive)}\n`);
    return;
  }
  const [expected, cert, key, restoreApproval] = args;
  if (!/^[a-f0-9]{64}$/.test(expected ?? '') || await digest(archive) !== expected) {
    throw new Error('Encrypted archive hash differs from the approved manifest.');
  }
  if (!cert || !key || !path.isAbsolute(cert) || !path.isAbsolute(key)) {
    throw new Error('Supply the approved recipient certificate and private key paths.');
  }
  process.stderr.write('If prompted, enter the approved recovery key passphrase locally.\n');
  const decrypt = [openssl, 'cms', '-decrypt', '-binary', '-inform', 'DER', '-in', archive, '-recip', cert, '-inkey', key];
  if (operation === 'verify') {
    await transfer(decrypt, null, null, signal);
    process.stdout.write('Encrypted archive hash and authenticated AES-GCM decryption passed.\n');
    return;
  }
  if (operation !== 'rehearse' || restoreApproval !== 'ISOLATED-RESTORE-APPROVED') {
    throw new Error('Unknown operation or missing isolated restore authorization.');
  }
  await transfer(decrypt, null, null, signal);
  const docker = (...argv) => execFileSync('docker', ['--context', 'desktop-linux', ...argv], { stdio: ['ignore', 'pipe', 'ignore'] });
  const endpoint = docker('context', 'inspect', 'desktop-linux', '--format', '{{.Endpoints.docker.Host}}').toString().trim();
  if (!/^(?:npipe|unix):\/\//.test(endpoint)) throw new Error('The rehearsal requires a local Docker endpoint.');
  signal.throwIfAborted();
  const id = docker('run', '--detach', '--pull=never', '--network=none', '--env', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:17').toString().trim();
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Unexpected disposable container identity.');
  try {
    for (let count = 0; ; count++) {
      try {
        docker('exec', id, 'psql', '-XAt', '-h', '/var/run/postgresql', '-U', 'postgres', '-d', 'postgres', '-c', 'SELECT 1');
        break;
      } catch {
        if (count >= 29) throw new Error('Disposable PostgreSQL did not start.');
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    // Policies can name these roles even when ACL restoration is skipped.
    const placeholderRoles = ['anon', 'authenticated', 'service_role',
      'unitrack_users_service', 'unitrack_equipment_service', 'unitrack_loans_service'];
    docker('exec', id, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-h', '/var/run/postgresql', '-U', 'postgres',
      '-d', 'postgres', '-c', placeholderRoles.map((role) => `CREATE ROLE "${role}" NOLOGIN;`).join(' '));
    // The target uses only the container's Unix socket and receives no mounts or remote endpoints.
    await transfer(decrypt, ['docker', '--context', 'desktop-linux', 'exec', '-i', id, 'pg_restore',
      '--exit-on-error', '--single-transaction', '--no-owner', '--no-privileges',
      '-h', '/var/run/postgresql', '-U', 'postgres', '-d', 'postgres'], null, signal);
    const inventory = docker('exec', id, 'psql', '-XAt', '-h', '/var/run/postgresql', '-U', 'postgres', '-d', 'postgres',
      '-c', "SELECT count(*) FROM pg_tables WHERE schemaname IN ('public','auth');").toString().trim();
    const required = docker('exec', id, 'psql', '-XAt', '-h', '/var/run/postgresql', '-U', 'postgres', '-d', 'postgres',
      '-c', "SELECT count(*) FROM unnest(ARRAY['auth.users','auth.identities','public.profiles','public.labs','public.equipment_categories','public.equipment_items','public.kits','public.kit_components','public.reservations','public.loans','public.condition_records','public.equipment_status_history']) AS required(name) WHERE to_regclass(name) IS NOT NULL;").toString().trim();
    if (required !== '12') throw new Error('Restored database is missing required application or Auth tables.');
    process.stdout.write(`Disposable PostgreSQL restore passed. Application/Auth tables: ${inventory}.\n`);
  } finally {
    docker('rm', '--force', '--volumes', id);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const abort = new AbortController();
  process.once('SIGINT', () => abort.abort());
  process.once('SIGTERM', () => abort.abort());
  main(abort.signal).catch((error) => {
    // Native error details may contain project metadata or record values.
    process.stderr.write(error.code || error.status !== undefined ? 'Recovery operation failed. Native details are suppressed.\n' : `${error.message}\n`);
    process.exitCode = 1;
  });
}
