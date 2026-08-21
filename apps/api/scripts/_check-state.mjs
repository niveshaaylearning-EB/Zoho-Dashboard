import { chromium } from "playwright";

const shotDir = "C:\\Users\\Admin\\AppData\\Local\\Temp\\claude\\c--Users-Admin-OneDrive---Niveshaay-Investment-Advisors-New-folder--2--Zoho\\7077ecf7-e52b-4ef2-899a-ce1307b8a264\\scratchpad";

const browser = await chromium.connectOverCDP("http://localhost:9333");
const contexts = browser.contexts();
let page = null;
for (const ctx of contexts) {
  const found = ctx.pages().find((p) => p.url().includes("ma.zoho.in"));
  if (found) {
    page = found;
    break;
  }
}
if (!page) throw new Error("No ma.zoho.in tab found");
console.log("url:", page.url());
await page.screenshot({ path: `${shotDir}/check-now.png`, fullPage: false });
await browser.close();
