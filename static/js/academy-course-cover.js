(function () {
  'use strict';

  // Each list owns its downloads. Reordering the rows reuses the images, changing
  // accounts releases every object URL and starts with an empty cache.
  window.Xped.courseCovers = function (api) {
    const downloads = new Map();
    const observer = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting || !target.isConnected) continue;
        observer.unobserve(target);
        void load(target);
      }
    });

    async function download(path) {
      const session = api.captureSession();
      const response = await api.authFetch(path);
      if (!response.ok) throw new Error('cover');
      const blob = await response.blob();
      session.assertCurrent();
      if (!blob.type.startsWith('image/')) throw new Error('cover');
      return URL.createObjectURL(blob);
    }

    async function load(img) {
      const path = img.dataset.asset;
      if (!downloads.has(path)) downloads.set(path, download(path));
      const request = downloads.get(path);
      try {
        const source = await request;
        if (img.isConnected && downloads.get(path) === request) img.src = source;
      } catch (_) {
        if (downloads.get(path) === request) downloads.delete(path);
      }
    }

    function create(course) {
      const box = document.createElement('span');
      box.className = 'ao-cover';
      const img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      box.append(img);
      if (course.coverMedia?.kind === 'asset' && course.coverMedia.assetId && !course.deletionPending) {
        img.dataset.asset = '/api/elearning/expeditions/' + encodeURIComponent(course.id) + '/assets/' + encodeURIComponent(course.coverMedia.assetId);
        observer.observe(img);
      } else {
        const originals = ['library','detour','choices','finish','steps','rest'];
        const seed = Array.from(course.id).reduce((n,c) => ((n * 31) + c.codePointAt(0)) >>> 0, 0);
        const path = course.coverMedia?.staticPath;
        const illustration = typeof path === 'string' && path.startsWith('/static/images/xped/') ? path : '';
        if (!(illustration && window.XpedElearningModel?.applyXpedImage?.(img, illustration, { width: 36, height: 36 }))) {
          img.src = illustration || '/static/images/xped/academy-' + originals[seed % originals.length] + '.webp';
        }
      }
      return box;
    }

    function reset() {
      observer.disconnect();
      downloads.forEach(pending => pending.then(url => URL.revokeObjectURL(url)).catch(() => {}));
      downloads.clear();
    }
    return { create, disconnect: () => observer.disconnect(), reset };
  };
})();
