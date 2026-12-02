import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const Model = require('../static/js/elearning-model.js');
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const served = url => existsSync(path.join(projectRoot, url));

test('stored PNG illustrations are drawn from their same-size WebP twin', () => {
  const hero = { kind: 'xped', assetId: '', staticPath: '/static/images/xped/xped-wandelaar-met-kaart.png' };
  assert.equal(Model.resolveMediaUrl(hero, {}, 'nl'), '/static/images/xped/xped-wandelaar-met-kaart.webp');
  assert.equal(Model.optimizedXpedPath('/static/images/xped/gesprek-aan-tafel-met-flipover.png'), '/static/images/xped/gesprek-aan-tafel-met-flipover.webp');
  // Artwork that is already WebP, other files and uploads keep their address.
  for (const other of ['/static/images/xped/academy-rest.webp', '/static/images/xped/logo_nl.svg',
    '/static/images/xped/unknown.png', '/api/elearning/expeditions/x/assets/y']) {
    assert.equal(Model.optimizedXpedPath(other), other);
  }
  const upload = { kind: 'asset', assetId: 'photo', staticPath: '' };
  assert.equal(Model.resolveMediaUrl(upload, {}, 'nl', id => '/api/assets/' + id), '/api/assets/photo');
});

test('a contained box gets responsive sources that suit its drawn size', () => {
  const portrait = Model.xpedImageSources('/static/images/xped/xped-wandelaar-met-kaart.png', { width: 480, height: 275 });
  assert.equal(portrait.width, 1024);
  assert.equal(portrait.height, 1536);
  assert.equal(portrait.sizes, '184px');
  assert.equal(portrait.src, '/static/images/xped/xped-wandelaar-met-kaart-600.webp');
  assert.deepEqual(portrait.srcset.split(', ').map(entry => entry.split(' ')[1]), ['96w', '192w', '600w', '1024w']);

  const thumb = Model.xpedImageSources('/static/images/xped/xped-jan.png', { width: 28, height: 32 });
  assert.equal(thumb.src, '/static/images/xped/xped-jan-96.webp');

  const single = Model.xpedImageSources('/static/images/xped/academy-rest.webp', { width: 140, height: 86 });
  assert.equal(single.src, '/static/images/xped/academy-rest.webp');
  assert.equal(single.srcset, '');
  assert.equal(Model.xpedImageSources('/static/images/xped/logo_nl.svg', { width: 40, height: 40 }), null);
});

test('every emitted illustration source exists and catalogue entries know their size', () => {
  const stored = new Set(Model.XPED_ASSETS.map(asset => asset.path));
  for (const asset of Model.XPED_ASSETS) {
    const sources = Model.xpedImageSources(asset.path, { width: 140, height: 86 });
    if (!sources) continue;
    assert.equal(asset.width, sources.width);
    assert.equal(asset.height, sources.height);
    for (const url of [sources.src, ...sources.srcset.split(', ').filter(Boolean).map(entry => entry.split(' ')[0])]) {
      assert.ok(served(url), url);
    }
    assert.ok(served(Model.optimizedXpedPath(asset.path)), asset.path);
  }
  assert.ok(stored.has('/static/images/xped/xped-wandelaar-met-kaart.png'), 'stored courses keep the PNG catalogue paths');
});

test('applying sources to an image sets intrinsic size, async decoding and the srcset', () => {
  const attributes = {};
  const img = { removeAttribute: name => { delete attributes[name]; } };
  assert.equal(Model.applyXpedImage(img, '/static/images/xped/xped-brein-mascotte-met-gloeilamp.png', { width: 300, height: 300 }), true);
  assert.equal(img.width, 1254);
  assert.equal(img.height, 1254);
  assert.equal(img.decoding, 'async');
  assert.equal(img.sizes, '300px');
  assert.match(img.srcset, /brein-mascotte-met-gloeilamp-600\.webp 600w/);
  assert.equal(img.src, '/static/images/xped/xped-brein-mascotte-met-gloeilamp-600.webp');
  const untouched = {};
  assert.equal(Model.applyXpedImage(untouched, '/api/elearning/expeditions/x/assets/y', { width: 10, height: 10 }), false);
  assert.deepEqual(untouched, {});
});
