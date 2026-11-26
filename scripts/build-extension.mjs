/**
 * @created 2026-11-10
 * @description 构建扩展并复用桌面应用图标及网页适配器
 * @author yunhungo
 */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { compile } from 'sass';
import { build } from 'vite';
const extensionRoot = new URL('../extension/', import.meta.url);
const output = new URL('../extension/dist/', import.meta.url);
await mkdir(new URL('icons/', output), { recursive: true });
// Remove the retired debugger module from this fixed build output.
await Promise.all(['accessibility.js', 'api-key-settings.js'].map((file) =>
  rm(new URL(file, output), { force: true })));
for (const file of [
  'manifest.json',
  'bootstrap.js',
  'worker.js',
  'page-selection.js',
  'provider-sessions.js',
  'settings.js',
  'workspace-service.js',
  'workspace-settings.js',
  'api-keys.js',
  'model-catalog.js',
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
const chatSettings = await readFile(new URL('chat-settings.html', extensionRoot), 'utf8');
await writeFile(new URL('settings.html', output), settings
  .replace('class="settings-page"', 'class="settings-page extension-settings"')
  .replace('<h2 id="settings-title">默认服务</h2>', `<div class="settings-heading">
        <h2 id="settings-title">聊天入口</h2>
        <button id="add-chat" class="settings-text-button" type="button" aria-haspopup="dialog">＋ 添加聊天</button>
      </div>`)
  .replace('aria-labelledby="settings-title"></div>', 'aria-label="默认服务"></div>')
  .replace('/shared/provider-ui.scss', 'settings.css')
  .replace('/src/main.ts', 'settings.js')
  .replace('</body>', `${chatSettings}\n  </body>`));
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
await build({
  root: fileURLToPath(extensionRoot),
  configFile: false,
  publicDir: false,
  base: './',
  build: {
    outDir: fileURLToPath(output),
    emptyOutDir: false,
    target: 'chrome116',
    rolldownOptions: {
      input: fileURLToPath(new URL('workspace.html', extensionRoot)),
      output: {
        entryFileNames: 'workspace-assets/[name].js',
        chunkFileNames: 'workspace-assets/[name].js',
        assetFileNames: 'workspace-assets/[name][extname]',
      },
    },
  },
});
console.log('Chrome extension: extension/dist');
