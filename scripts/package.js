'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'extension');
const output = path.join(root, 'dist', 'thecalm-skip.zip');
const { discordApplicationId: appId } = require('../extension/sharing');
if (require('./privacy')() !== fs.readFileSync(path.join(source, 'privacy.html'), 'utf8').replaceAll('\r\n', '\n')) {
  throw new Error('The privacy policy has changed. Run node scripts/privacy.js before packaging.');
}
if (typeof appId !== 'string' || !/^[1-9]\d{16,19}$/.test(appId) || BigInt(appId) > 18446744073709551615n) {
  throw new Error('Missing or invalid built-in CalmSkip Discord Application ID.');
}
const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
if (manifest.manifest_version !== 3 || !manifest.version) {
  throw new Error('The extension must contain a valid Manifest V3 manifest.');
}
const helperLink = 'https://github.com/richhiiee/TheCalm/releases/tag/calmskip-v' + manifest.version;
if (!fs.readFileSync(path.join(source, 'popup.html'), 'utf8').includes('href="' + helperLink + '"')) {
  throw new Error('Match the Windows helper download to this extension release.');
}
function assertLocalResource(file) {
  if (typeof file !== 'string' || !file || path.isAbsolute(file) || file.split(/[\\/]/).includes('..')) {
    throw new Error(`Invalid extension resource path: ${String(file)}`);
  }
  const resolved = path.resolve(source, file);
  if (!resolved.startsWith(source + path.sep) || !fs.statSync(resolved).isFile()) {
    throw new Error(`Missing extension resource: ${file}`);
  }
}
const resources = [
  'sharing.js', 'players.js', 'cast.html', 'pcm.js', 'connection.html', 'privacy.html',
  manifest.background?.service_worker,
  manifest.action?.default_popup,
  ...Object.values(manifest.icons || {}),
  ...Object.values(manifest.action?.default_icon || {}),
  ...(manifest.content_scripts || []).flatMap(script => [...(script.js || []), ...(script.css || [])])
].filter(Boolean);
for (const file of resources) assertLocalResource(file);
for (const file of resources.filter(file => file.endsWith('.html'))) {
  const html = fs.readFileSync(path.join(source, file), 'utf8');
  for (const match of html.matchAll(/<(?:script|link|img)\b[^>]*(?:src|href)=["']([^"']+)["']/gi)) {
    if (/^(?:[a-z]+:|#)/i.test(match[1])) continue;
    assertLocalResource(path.posix.join(path.posix.dirname(file), match[1]));
  }
}
fs.mkdirSync(path.dirname(output), { recursive: true });
const script = `
import pathlib, sys, zipfile
source, target = map(pathlib.Path, sys.argv[1:3])
with zipfile.ZipFile(target, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    for file in sorted(source.rglob('*')):
        if file.is_symlink():
            raise RuntimeError('Extension packaging refuses symlinks: ' + str(file))
        if not file.is_file() or file.name == '.DS_Store':
            continue
        entry = zipfile.ZipInfo(file.relative_to(source).as_posix(), (1980, 1, 1, 0, 0, 0))
        entry.compress_type = zipfile.ZIP_DEFLATED
        entry.external_attr = 0o100644 << 16
        content = file.read_bytes()
        # Make the store archive reproducible from both GitHub and Windows checkouts.
        if file.suffix in ('.css', '.html', '.js', '.json'):
            content = content.replace(b'\\r\\n', b'\\n')
        archive.writestr(entry, content, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
`;
const useLauncher = process.platform === 'win32' && spawnSync('py', ['-3', '--version'], { stdio: 'ignore' }).status === 0;
const result = spawnSync(useLauncher ? 'py' : 'python3',
  [...(useLauncher ? ['-3'] : []), '-c', script, source, output], { stdio: 'inherit' });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
console.log(`Packaged ${manifest.name} ${manifest.version}: ${output}`);
if (process.argv.includes('--windows')) {
  const windows = spawnSync(useLauncher ? 'py' : 'python3',
    [...(useLauncher ? ['-3'] : []), path.join(root, 'native', 'package.py')], { stdio: 'inherit' });
  if (windows.error) throw windows.error;
  if (windows.status !== 0) process.exit(windows.status || 1);
}
