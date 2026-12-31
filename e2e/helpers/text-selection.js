// Selects text with the mouse, as a reader does.

// Boxes of the first and the last character of a word, after the page has scrolled to it.
async function wordEdges(container, word) {
  return container.evaluate((root, text) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.nodeValue.indexOf(text);
      if (at < 0) continue;
      node.parentElement.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      const box = index => {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        const { left, right, top, height } = range.getBoundingClientRect();
        return { left, right, middle: top + height / 2 };
      };
      return { first: box(at), last: box(at + text.length - 1) };
    }
    throw new Error(`"${text}" is not in the text`);
  }, word);
}

async function doubleClickWord(page, container, word) {
  const { first, last } = await wordEdges(container, word);
  await page.mouse.dblclick((first.left + last.right) / 2, first.middle);
}

// Drags from the start of one word to the end of another.
async function dragSelect(page, container, from, to) {
  const start = (await wordEdges(container, from)).first;
  const end = (await wordEdges(container, to)).last;
  await page.mouse.move(start.left + 1, start.middle);
  await page.mouse.down();
  await page.mouse.move((start.left + end.right) / 2, (start.middle + end.middle) / 2, { steps: 4 });
  await page.mouse.move(end.right - 1, end.middle, { steps: 4 });
  await page.mouse.up();
}

module.exports = { doubleClickWord, dragSelect };
