import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const run = (...args) => execFileSync(process.execPath, args, {
    cwd: root, encoding: 'utf8',
    env: { ...process.env, OPENCLI_CONFIG_DIR: join(root, '.opencli', 'offline') },
});
const cli = (...args) => run('run.mjs', ...args);
const read = path => readFileSync(join(root, path), 'utf8');
const entries = read('SHA256SUMS').trim().split(/\r?\n/);
for (const line of entries) {
    const [hash, name] = line.split('  ');
    assert.equal(createHash('sha256').update(readFileSync(join(root, name))).digest('hex'), hash, name);
}
console.log('Files verified:', entries.length);
assert.equal(cli('--version').trim(), '2.2.0');
const commands = JSON.parse(cli('list', '--site', 'douyin', '-f', 'json')).data.commands;
for (const command of ['feed', 'reply']) {
    assert.ok(commands.some(row => row.command === 'douyin ' + command));
    assert.match(cli('douyin', command, '--help'), /Usage:/);
}
const checks = JSON.parse(cli('adapter', 'check', 'douyin')).data;
assert.ok(checks.ok && checks.commands === commands.length && !checks.errors && !checks.warnings);
console.log('Commands checked:', checks.commands);
const rows = JSON.parse(run('offline.mjs'));
assert.ok(rows.length && rows.every(r => r.pass));
assert.deepEqual(rows, JSON.parse(read('results.json')));
console.log('Offline cases passed:', rows.length);
