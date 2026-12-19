'use strict';
/* 视频剪影解说-App 离线校验：不装 uni-app 全家桶，只守住源码底线。
 * 其中一条专门锁住「原剧输出也要按节出片」这个曾经出过 bug 的行为。 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

function checkJs(rel) {
  const abs = path.join(ROOT, rel);
  assert.ok(fs.existsSync(abs), 'missing ' + rel);
  const src = fs.readFileSync(abs, 'utf8');
  if (/^\s*(import|export)\s/m.test(src)) {
    // ESM 源码在 CJS 包里直接 --check 会误报，复制成 .mjs 再检查。
    const tmp = path.join(os.tmpdir(), `vsx-${Date.now()}-${path.basename(rel, '.js')}.mjs`);
    fs.writeFileSync(tmp, src);
    try { execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' }); }
    finally { fs.unlinkSync(tmp); }
  } else {
    execFileSync(process.execPath, ['--check', abs], { stdio: 'pipe' });
  }
}

test('app config files are valid JSON', () => {
  for (const f of ['package.json', 'pages.json', 'manifest.json']) {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    assert.ok(j && typeof j === 'object', f + ' must be an object');
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'vsx-app');
  assert.ok(pkg.scripts['build:h5'], 'missing H5 build script');
  const pages = JSON.parse(fs.readFileSync(path.join(ROOT, 'pages.json'), 'utf8'));
  assert.ok(pages.pages.some((p) => p.path === 'pages/work/work'), 'work page must be registered');
});

test('app entry points parse', () => {
  checkJs('main.js');
  checkJs('vite.config.js');
});

test('raw output keeps per-part clip and file name (regression)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'pages', 'work', 'work.vue'), 'utf8');
  assert.match(src, /async function selectPart\(i\)/, 'per-part selection must exist');
  assert.match(src, /clip:\s*S\.partIndex\s*&&\s*p\s*\?/, 'per-part clip must be passed to compose');
  assert.match(src, /outName:\s*raw\s*\?/, 'raw output name must be branch-specific');
  assert.match(src, /_第['"`]/, 'raw output name must carry the part index');
  assert.match(src, /window\.__vsx\s*=\s*h/, 'automation hook must be exposed');
});
