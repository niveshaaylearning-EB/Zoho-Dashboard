export async function findRects(target, selector, exactText) {
  return target.evaluate(
    ({ selector, exactText }) => {
      const norm = (s) => (s || "").replace(/\s+/g, " ").trim();
      const els = [...document.querySelectorAll(selector)];
      return els
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { text: norm(el.textContent), rect: { x: r.x, y: r.y, w: r.width, h: r.height } };
        })
        .filter((e) => (exactText ? e.text === exactText : true) && e.rect.w > 0);
    },
    { selector, exactText },
  );
}

// The reliable pattern: among all non-zero-size matches, the SMALLEST (deepest/leaf) element is
// almost always the actual clickable target — larger matches are usually outer wrapper containers.
export async function clickSmallestMatch(page, selector, exactText) {
  const rects = await findRects(page, selector, exactText);
  if (rects.length === 0) throw new Error(`no visible match for "${exactText}"`);
  rects.sort((a, b) => a.rect.w - b.rect.w);
  const target = rects[0];
  await page.mouse.click(target.rect.x + target.rect.w / 2, target.rect.y + target.rect.h / 2);
  return target;
}

export async function clickCenter(page, rect) {
  await page.mouse.click(rect.x + rect.w / 2, rect.y + rect.h / 2);
}

export async function findRowIcons(page, headerExactText) {
  return page.evaluate((headerExactText) => {
    const norm = (s) => (s || "").replace(/\s+/g, " ").trim();
    const all = [...document.querySelectorAll("*")];
    const cands = all.filter((el) => norm(el.textContent).toUpperCase() === headerExactText.toUpperCase());
    cands.sort((a, b) => a.children.length - b.children.length);
    const headerEl = cands[0];
    const hr = headerEl.getBoundingClientRect();
    const rowIcons = [...document.querySelectorAll("svg, i, button")]
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && Math.abs(r.y - hr.y) < 15 && r.x > hr.right)
      .map(({ r }) => ({ x: r.x, y: r.y, w: r.width, h: r.height }));
    return rowIcons;
  }, headerExactText);
}

export async function findLastModalSave(page) {
  const cands = await findRects(page, "button", "Save");
  const narrow = cands.filter((c) => c.rect.w < 150);
  narrow.sort((a, b) => b.rect.y - a.rect.y);
  return narrow[0];
}

export async function dragTileToCanvas(page, tileExactText, dropPoint) {
  const rects = await findRects(page, "*", tileExactText);
  const tile = rects.filter((r) => r.rect.w > 60 && r.rect.w < 160)[0];
  if (!tile) throw new Error(`tile not found for "${tileExactText}"`);
  await page.mouse.move(tile.rect.x + tile.rect.w / 2, tile.rect.y + tile.rect.h / 2);
  await page.mouse.down();
  await page.waitForTimeout(200);
  await page.mouse.move(tile.rect.x + 100, tile.rect.y + 50, { steps: 5 });
  await page.waitForTimeout(150);
  await page.mouse.move(dropPoint.x, dropPoint.y, { steps: 12 });
  await page.waitForTimeout(300);
  await page.mouse.up();
  await page.waitForTimeout(1200);
}
