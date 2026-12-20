/* Offsets use the browser's UTF-16 selection units. Keep the text itself suitable for
   screen readers, search, translation and plain-text exports. */
(function (root) {
  'use strict';
  function runs(map, lang, fallback) {
    if (!map?._format) return [];
    const key = [lang, fallback, 'nl', 'en', 'de'].find(code => map[code]?.trim());
    return map._format[key] || [];
  }

  function draw(node, text, spans) {
    const doc = node.ownerDocument;
    const fragment = doc.createDocumentFragment();
    let at = 0;
    for (const {start, end, style} of spans) {
      if (start < at || end <= start || end > text.length) continue;
      if (at < start) fragment.append(text.slice(at, start));
      let part = fragment;
      for (const [bit, tag] of [[1, 'strong'], [2, 'em'], [4, 'u']]) {
        if (style & bit) {
          part = part.appendChild(doc.createElement(tag));
          if (bit === 1) part.className = 'ac-emphasis';
        }
      }
      part.append(text.slice(start, end));
      at = end;
    }
    if (at < text.length) fragment.append(text.slice(at));
    node.replaceChildren(fragment);
    return node;
  }

  function paint(node, map, lang, fallback) {
    if (map?._format && !node.childElementCount) {
      const text = node.textContent;
      const shown = [lang, fallback, 'nl', 'en', 'de'].find(code =>
        map[code] && (map[code] === text || text.endsWith(' · ' + map[code]) || text.endsWith(' = ' + map[code])));
      const spans = map._format[shown];
      if (spans?.length) {
        const prefix = text.length - map[shown].length;
        draw(node, text, prefix ? spans.map(({start, end, style}) =>
          ({start:start + prefix, end:end + prefix, style})) : spans);
      }
    }
    return node;
  }

  // Clip spans to the visible words in a shortened heading, a phone summary or one side of the join address.
  function excerpt(node, source, spans, at = source.indexOf(node.textContent)) {
    const text = node.textContent;
    if (!text || !spans?.length || node.childElementCount || at < 0 || !source.startsWith(text, at)) return node;
    const end = at + text.length;
    return draw(node, text, spans.filter(run => run.end > at && run.start < end).map(run => ({
      start: Math.max(run.start, at) - at, end: Math.min(run.end, end) - at, style: run.style,
    })));
  }

  function shared(node, owner, key) {
    const spans = owner?._format?.[key];
    return spans?.length ? draw(node, node.textContent, spans) : node;
  }

  root.XpedInline = { runs, draw, paint, excerpt, shared };
})(window);
