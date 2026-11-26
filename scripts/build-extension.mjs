/**
 * @created 2026-11-10
 * @description 构建扩展并复用桌面应用图标及网页适配器
 * @author yunhungo
 */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { compile } from 'sass';
const extensionRoot = new URL('../extension/', import.meta.url);
const output = new URL('../extension/dist/', import.meta.url);
await mkdir(new URL('icons/', output), { recursive: true });
// Remove the retired debugger module from this fixed build output.
await rm(new URL('accessibility.js', output), { force: true });
for (const file of [
  'manifest.json',
  'bootstrap.js',
  'worker.js',
  'page-selection.js',
  'provider-sessions.js',
  'settings.js',
  'switcher.js',
  'plugin-notice.js',
  'panel.html',
  'panel.js',
  'upload.js',
  'controls.html',
  'controls.js',
  'icons.svg',
  'appearance.js',
  'panel-opening.js',
  'login-scope.js',
  'auth-client.js',
  'auth-session.js',
  'auth-contract.js',
]) {
  await cp(
    new URL(`../extension/${file}`, import.meta.url),
    new URL(file, output),
  );
}
for (const file of ['provider-routes.js', 'provider-ui.js']) {
  await cp(new URL(`../shared/${file}`, import.meta.url), new URL(file, output));
}
const catalog = await readFile(new URL('../shared/providers.json', import.meta.url), 'utf8');
const manifest = JSON.parse(await readFile(new URL('manifest.json', output), 'utf8'));
await writeFile(new URL('provider-catalog.js', output), `export const providers = ${catalog.trim()};
export const extensionVersion = ${JSON.stringify(manifest.version)};
`);
await writeFile(new URL('settings.css', output),
  compile(new URL('../shared/provider-ui.scss', import.meta.url).pathname).css);
const settings = await readFile(new URL('../index.html', import.meta.url), 'utf8');
await writeFile(new URL('settings.html', output), settings
  .replace('/shared/provider-ui.scss', 'settings.css')
  .replace('/src/main.ts', 'settings.js'));
await writeFile(new URL('switcher.html', output), settings
  .replace('/shared/provider-ui.scss', 'settings.css')
  .replace('/src/main.ts', 'switcher.js'));
const switcherSource = await readFile(new URL('../extension/switcher-source.js', import.meta.url), 'utf8');
const sourceScript = await readFile(
  new URL('../extension/source.js', import.meta.url),
  'utf8',
);
const sourceStyles = compile(
  new URL('../extension/source.scss', import.meta.url).pathname,
).css;
await writeFile(
  new URL('source.js', output),
  `${switcherSource}\n${sourceScript.replace(
    "'__DSQUICK_SOURCE_STYLE__'",
    JSON.stringify(sourceStyles),
  )}`,
);
for (const surface of ['panel', 'controls']) {
  await writeFile(
    new URL(`${surface}.css`, output),
    compile(new URL(`${surface}.scss`, extensionRoot).pathname).css,
  );
}
await cp(
  new URL('../src-tauri/scripts/glass.js', import.meta.url),
  new URL('glass.js', output),
);
for (const size of [32, 128]) {
  await cp(
    new URL(`../src-tauri/icons/${size}x${size}.png`, import.meta.url),
    new URL(`icons/${size}.png`, output),
  );
}
await mkdir(new URL('service-icons/', output), { recursive: true });
for (const icon of new Set(JSON.parse(catalog).map(({ icon }) => icon))) {
  await cp(new URL(`../public/service-icons/${icon}.png`, import.meta.url),
    new URL(`service-icons/${icon}.png`, output));
}
await Promise.all(['qwen', 'google-ai', 'chatgpt'].map((icon) =>
  rm(new URL(`service-icons/${icon}.png`, output), { force: true })));
console.log('Chrome extension: extension/dist');
