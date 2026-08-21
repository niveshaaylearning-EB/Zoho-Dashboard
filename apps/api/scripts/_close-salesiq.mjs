import { chromium } from "playwright";

const shotDir = "C:\\Users\\Admin\\AppData\\Local\\Temp\\claude\\c--Users-Admin-OneDrive---Niveshaay-Investment-Advisors-New-folder--2--Zoho\\7077ecf7-e52b-4ef2-899a-ce1307b8a264\\scratchpad";

const browser = await chromium.connectOverCDP("http://localhost:9333");
const contexts = browser.contexts();
let page = null;
for (const ctx of contexts) {
  const found = ctx.pages().find((p) => p.url().includes("ma.zoho.in"));
  if (found) { page = found; break; }
}
if (!page) throw new Error("No Zoho tab found");
page.on("dialog", async (d) => { await d.dismiss().catch(() => {}); });

// Try clicking the widget's own close (X) button first.
const closeRect = await page.evaluate(() => {
  const widget = document.querySelector('[data-id="zsalesiq"]');
  if (!widget) return null;
  const closeBtns = [...widget.querySelectorAll("button, svg, i, [class*=close]")]
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.width < 60);
  closeBtns.sort((a, b) => b.y - a.y);
  const r = closeBtns[0];
  return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
});
console.log("close btn rect:", closeRect);
if (closeRect) {
  await page.mouse.click(closeRect.x + closeRect.w / 2, closeRect.y + closeRect.h / 2);
  await page.waitForTimeout(1000);
}

// Force-hide the whole widget via injected CSS as a hard guarantee, regardless of the above.
await page.addStyleTag({ content: '[data-id="zsalesiq"] { display: none !important; visibility: hidden !important; pointer-events: none !important; }' });
await page.waitForTimeout(500);
await page.screenshot({ path: `${shotDir}/after-close-salesiq.png`, fullPage: false });

const stillPresent = await page.evaluate(() => {
  const widget = document.querySelector('[data-id="zsalesiq"]');
  if (!widget) return false;
  const r = widget.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
});
console.log("widget still visible:", stillPresent);

await browser.close();
