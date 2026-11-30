import { chromium } from 'playwright';

const url = 'https://localhost:8443/?fast=1&think=500';

const browser = await chromium.launch();
try {
  // A new context per load starts with an empty cache. ignoreHTTPSErrors lets
  // Chromium accept Caddy's local certificate even if it isn't trusted.
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();

  await page.goto(url, { waitUntil: 'load' });

  // Early Hints only work over h2/h3, so check the protocol first.
  const protocol = await page.evaluate(
    () => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).nextHopProtocol,
  );
  console.log(`loaded ${url} title="${await page.title()}" protocol=${protocol}`);

  await context.close();
} finally {
  // Close the browser even if the load fails, so no Chromium process is left running.
  await browser.close();
}
