import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const host = join(root, 'node_modules', '@jackwener', 'opencli');
const manifest = JSON.parse(readFileSync(join(host, 'package.json'), 'utf8'));
if (manifest.version !== '2.2.0') throw new Error('请在 fusion 目录安装 OpenCLI 2.2.0。');

// Keep the user's global adapters untouched. Resolve the source in place so
// an update cannot leave an older copy behind.
const config = join(root, '.opencli');
const clis = join(config, 'clis');
const dest = join(clis, 'douyin');
const source = join(root, 'adapters', 'douyin');
mkdirSync(clis, { recursive: true });
try {
    symlinkSync(source, dest, process.platform === 'win32' ? 'junction' : 'dir');
} catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (realpathSync(dest) !== realpathSync(source)) {
        throw new Error('项目 .opencli/clis/douyin 指向其他位置，未覆盖。请检查链接或使用全新目录。');
    }
}
const result = spawnSync(process.execPath, [join(host, manifest.bin.opencli), ...process.argv.slice(2)], {
    cwd: root, env: { ...process.env, OPENCLI_CONFIG_DIR: config }, stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
