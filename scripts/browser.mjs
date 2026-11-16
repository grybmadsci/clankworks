// Shared browser launch for the test scripts.
//
// Under WSL, Linux Chromium only gets the SwiftShader (CPU) WebGPU adapter and can't present WebGPU
// canvases headless. scripts/win.mjs reruns a script with Windows Node so Playwright drives the
// Windows install of Chrome on the real GPU; that path runs headless by default.
import { chromium } from 'playwright';

export const onWindows = process.platform === 'win32';
export const baseUrl = process.env.BASE_URL;

export function launchBrowser() {
  const headless = process.env.HEADLESS ? process.env.HEADLESS === '1' : onWindows;
  const args = ['--enable-unsafe-webgpu', ...(process.env.CHROME_ARGS ?? '').split(' ').filter(Boolean)];
  return chromium.launch({ headless, channel: onWindows ? 'chrome' : 'chromium', args });
}

export async function newPage(browser) {
  const [width, height] = (process.env.VIEWPORT ?? '1280x800').split('x').map(Number);
  return browser.newPage({ viewport: { width, height } });
}

/** page.goto that rides out the moment before WSL starts forwarding a freshly opened port. */
export async function gotoApp(page, url) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await page.goto(url);
    } catch (e) {
      if (attempt >= 20 || !/ERR_CONNECTION_REFUSED/.test(e.message)) throw e;
      await page.waitForTimeout(500);
    }
  }
}

/**
 * Run `fn(arg)` in the game worker, where the game and camera live (window.__game, window.__view;
 * `window` there stands for the worker's globals). Like page.evaluate, `fn` can't close over
 * anything, and its result comes back as plain data.
 */
export function inSim(page, fn, arg) {
  return page.evaluate(([src, a]) => window.__sim(src, a), [fn.toString(), arg]);
}

/** Like page.waitForFunction, for a condition on the game in its worker. */
export async function waitForSim(page, fn, arg, { timeout = 30000, interval = 100 } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    if (await inSim(page, fn, arg)) return;
    if (Date.now() > end) throw new Error(`waitForSim timed out: ${fn.toString().slice(0, 120)}`);
    await new Promise((r) => setTimeout(r, interval));
  }
}
