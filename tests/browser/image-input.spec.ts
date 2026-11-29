import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';

const image = resolve('tests', 'fixtures', 'vision-fixture.jpg');

test('pagehide during image preparation prevents a later planning request', async ({ page }) => {
  let requests = 0;
  await page.route('**/api/status', route => route.fulfill({ json: {
    sessionKey: 'fixture', compatiblePlanner: { enabled: true, state: 'configured', message: 'Ready', destination: 'https://provider.example', vision: true },
  } }));
  await page.route('**/api/compatible-plan', route => {
    requests++;
    return route.fulfill({ status: 503, json: { error: 'Must not be reached.' } });
  });
  await page.addInitScript(() => {
    const original = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      document.documentElement.dataset.imageReading = 'true';
      return new Promise<ArrayBuffer>(resolve => {
        window.addEventListener('release-image-read', () => { void original.call(this).then(resolve); }, { once: true });
      });
    };
  });
  await page.goto('/');
  await page.locator('#settings').click();
  await page.locator('#choose-local').click();
  await page.locator('#plan').click();
  const saved = await page.evaluate(() => localStorage.getItem('bricklab-jurassic'));
  await page.locator('#settings').click();
  await page.locator('#choose-compatible').click();
  await page.locator('#media-privacy > summary').click();
  await page.locator('#image-file').setInputFiles(image);
  await page.locator('#image-consent').check();
  await page.locator('#plan').click();
  await expect(page.locator('html')).toHaveAttribute('data-image-reading', 'true');
  await page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new Event('release-image-read'));
  });
  await expect(page.locator('#notice')).toContainText('Planning aborted');
  await expect(page.locator('#planning-dialog')).not.toBeVisible();
  await expect(page.locator('#plan')).toBeEnabled();
  expect(requests).toBe(0);
  expect(await page.evaluate(() => localStorage.getItem('bricklab-jurassic'))).toBe(saved);
});

test('image selection requires explicit consent and sends only on planning', async ({ page }) => {
  let requests = 0;
  await page.route('**/api/status', route => route.fulfill({ json: {
    sessionKey: 'fixture', compatiblePlanner: { enabled: true, state: 'configured', message: 'Ready', destination: 'https://provider.example', vision: true },
  } }));
  await page.route('**/api/compatible-plan', route => {
    requests++;
    const body = route.request().postDataJSON();
    expect(body.imageConsent).toBe(true);
    expect(body.hollowInterior).toBe(true);
    expect(body.image.mimeType).toBe('image/jpeg');
    expect(body.image.data.length).toBeGreaterThan(0);
    return route.fulfill({ status: 503, json: { error: 'Fixture unavailable.' } });
  });
  await page.goto('/');
  await page.locator('#settings').click();
  await page.locator('#choose-compatible').click();
  await page.locator('#hollow-interior').check();
  await page.locator('#media-privacy > summary').click();
  await expect(page.locator('#image-disclosure')).toContainText('metadata');
  await expect(page.locator('#image-destination')).toContainText('https://provider.example');
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#image-choose').click();
  await (await chooser).setFiles(image);
  expect(requests).toBe(0);
  await page.locator('#brief-form').evaluate((form: HTMLFormElement) => form.requestSubmit());
  await expect(page.locator('#notice')).toContainText('Consent');
  expect(requests).toBe(0);
  await page.locator('#image-consent').check();
  await page.locator('#brief-form').evaluate((form: HTMLFormElement) => form.requestSubmit());
  await expect(page.locator('#notice')).toContainText('Fixture unavailable');
  expect(requests).toBe(1);
  await expect(page.locator('#image-consent')).not.toBeChecked();
});

test('compatible images stay unavailable without operator vision opt-in', async ({ page }) => {
  let requests = 0;
  await page.route('**/api/status', route => route.fulfill({ json: {
    sessionKey: 'fixture', compatiblePlanner: { enabled: true, state: 'configured', message: 'Ready',
      destination: 'https://provider.example', vision: false },
  } }));
  await page.route('**/api/compatible-plan', route => { requests++; return route.abort(); });
  await page.goto('/');
  await page.locator('#settings').click();
  await expect(page.locator('#choose-local-ai')).toHaveCount(0);
  await page.locator('#choose-compatible').click();
  await page.locator('#media-privacy > summary').click();
  await expect(page.locator('#image-choose')).toBeDisabled();
  await expect(page.locator('#image-choose')).toBeHidden();
  await page.locator('#image-file').setInputFiles(image);
  await expect(page.locator('#image-destination')).toContainText('https://provider.example');
  await expect(page.locator('#image-consent')).toBeDisabled();
  await page.locator('#plan').click();
  await expect(page.locator('#notice')).toContainText('Images are unavailable');
  expect(requests).toBe(0);
});

test('hosted and offline routes do not send selected images', async ({ page }) => {
  let requests = 0;
  await page.route('**/api/status', route => route.fulfill({ json: {
    hosted: true, sessionKey: 'fixture', azurePlanner: { enabled: true, state: 'configured', message: 'Ready' },
  } }));
  await page.route('**/api/azure-plan', route => { requests++; return route.abort(); });
  await page.goto('/');
  await page.locator('#media-privacy > summary').click();
  await page.locator('#image-file').setInputFiles(image);
  await expect(page.locator('#image-consent')).toBeDisabled();
  await page.locator('#brief-form').evaluate((form: HTMLFormElement) => form.requestSubmit());
  await expect(page.locator('#notice')).toContainText('unavailable');
  expect(requests).toBe(0);
  await page.locator('#settings').click();
  await page.locator('#choose-local').click();
  await expect(page.locator('#image-consent')).not.toBeChecked();
  await page.locator('#brief-form').evaluate((form: HTMLFormElement) => form.requestSubmit());
  await expect(page.locator('#notice')).toContainText('unavailable');
  expect(requests).toBe(0);
});

test('hosted offline mode rejects selected images even when Azure images are enabled', async ({ page }) => {
  let requests = 0;
  await page.route('**/api/status', route => route.fulfill({ json: {
    hosted: true, azureImages: true, sessionKey: 'fixture',
    azurePlanner: { enabled: true, state: 'configured', authentication: 'anonymous', message: 'Ready' },
  } }));
  await page.route('**/api/*plan', route => { requests++; return route.abort(); });
  await page.goto('/');
  await page.locator('#settings').click();
  await page.locator('#choose-local').click();
  await page.locator('#plan').click();
  const saved = await page.evaluate(() => localStorage.getItem('bricklab-jurassic'));
  expect(saved).not.toBeNull();
  await page.locator('#settings').click();
  await page.locator('#choose-azure').click();
  await page.locator('#media-privacy > summary').click();
  await page.locator('#image-file').setInputFiles(image);
  await expect(page.locator('#image-destination')).toContainText('Azure');
  await page.locator('#image-consent').check();
  await page.locator('#settings').click();
  await page.locator('#choose-local').click();
  await expect(page.locator('#image-consent')).not.toBeChecked();
  await expect(page.locator('#image-consent')).toBeDisabled();
  await expect(page.locator('#image-destination')).not.toContainText('Azure');
  await page.locator('#brief-form').evaluate((form: HTMLFormElement) => form.requestSubmit());
  await expect(page.locator('#notice')).toContainText('unavailable');
  expect(requests).toBe(0);
  expect(await page.evaluate(() => localStorage.getItem('bricklab-jurassic'))).toBe(saved);
});

test('Copilot image planning stays unavailable without server opt-in', async ({ page }) => {
  let requests = 0;
  await page.route('**/api/status', route => route.fulfill({ json: {
    sessionKey: 'fixture', copilot: true, planner: { state: 'ready', message: 'Ready' },
  } }));
  await page.route('**/api/plan', route => { requests++; return route.abort(); });
  await page.goto('/');
  await page.locator('#media-privacy > summary').click();
  await expect(page.locator('#image-provider-details')).toContainText('opted-in private Linux or Windows server');
  await expect(page.locator('#image-choose')).toBeDisabled();
  await expect(page.locator('#image-choose')).toBeHidden();
  await page.locator('#image-file').setInputFiles(image);
  await expect(page.locator('#image-consent')).toBeDisabled();
  await page.locator('#brief-form').evaluate((form: HTMLFormElement) => form.requestSubmit());
  await expect(page.locator('#notice')).toContainText('opted-in private Linux or Windows server');
  expect(requests).toBe(0);
});

test('Windows Copilot image capability discloses GitHub, requires consent, and retains the hollow preference', async ({ page }) => {
  let requests = 0;
  const original = await readFile(image);
  await page.route('**/api/status', route => route.fulfill({ json: {
    sessionKey: 'fixture', copilot: true, copilotImages: true, planner: { state: 'ready', message: 'Ready' },
  } }));
  await page.route('**/api/plan', route => {
    requests++;
    const body = route.request().postDataJSON();
    expect(body).toEqual({ world: 'jurassic', brief: 'A tiny observatory', sceneSize: 1000, hollowInterior: true,
      imageConsent: true, image: { mimeType: 'image/jpeg', data: original.toString('base64') } });
    const spec = { world: 'jurassic', model: 'custom', color: 'blue', longTail: false, wideWings: false, budget: 10,
      design: { name: 'Image fixture', bricks: [
        { x: 0, y: 0, z: 0, width: 1, height: 1, depth: 1, color: 'blue', part: 'frame' },
      ] } };
    return route.fulfill({ contentType: 'application/x-ndjson',
      body: `{"type":"waiting"}\n${JSON.stringify({ type: 'result', spec })}\n` });
  });
  await page.goto('/');
  await page.locator('#media-privacy > summary').click();
  await expect(page.locator('#image-choose')).toBeEnabled();
  await expect(page.locator('#image-choose')).toBeVisible();
  for (const language of ['en', 'de', 'fr', 'it', 'es', 'pt']) {
    await page.locator('#language').selectOption(language);
    await expect(page.locator('#image-destination')).toContainText('GitHub');
    await expect(page.locator('#image-provider-details')).toContainText('Codespace');
  }
  await page.locator('#language').selectOption('en');
  await expect(page.locator('#image-destination')).toContainText('may consume quota');
  await expect(page.locator('#image-destination')).toContainText('sync it to your GitHub account');
  await expect(page.locator('#image-provider-details')).toContainText('unverified');
  await page.locator('#image-file').setInputFiles(image);
  await page.locator('#brief').fill('A tiny observatory');
  await page.locator('#hollow-interior').check();
  await page.locator('#plan').click();
  await expect(page.locator('#notice')).toContainText('Consent');
  expect(requests).toBe(0);
  await page.locator('#image-consent').check();
  await page.locator('#plan').click();
  await expect(page.locator('#scene-caption')).toContainText('Image fixture');
  await expect(page.locator('#image-consent')).not.toBeChecked();
  expect(requests).toBe(1);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('bricklab-jurassic')!).source)).toBe('copilot');
});

test('a stale Windows image capability cannot enable hosted image planning', async ({ page }) => {
  let requests = 0;
  await page.route('**/api/status', route => route.fulfill({ json: {
    hosted: true, copilot: true, copilotImages: true, sessionKey: 'fixture',
    azurePlanner: { enabled: true, state: 'configured', message: 'Ready' },
  } }));
  await page.route('**/api/*plan', route => { requests++; return route.abort(); });
  await page.goto('/');
  await page.locator('#settings').click();
  await page.locator('#choose-local').click();
  await page.locator('#plan').click();
  const saved = await page.evaluate(() => localStorage.getItem('bricklab-jurassic'));
  expect(saved).not.toBeNull();
  await page.locator('#settings').click();
  await page.locator('#choose-azure').click();
  await page.locator('#media-privacy > summary').click();
  await expect(page.locator('#image-destination')).toContainText('Azure image planning is unavailable on this server.');
  await page.locator('#image-file').setInputFiles(image);
  await expect(page.locator('#image-consent')).toBeDisabled();
  await page.locator('#plan').click();
  await expect(page.locator('#notice')).toContainText('unavailable');
  expect(requests).toBe(0);
  expect(await page.evaluate(() => localStorage.getItem('bricklab-jurassic'))).toBe(saved);
});

test('Copilot image planning has no text-only timing estimate and abort preserves the scene', async ({ page }) => {
  await page.route('**/api/status', route => route.fulfill({ json: {
    sessionKey: 'fixture', copilot: true, copilotImages: true, planner: { state: 'ready', message: 'Ready' },
  } }));
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = (input, init) => String(input) !== '/api/plan' ? original(input, init)
      : new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
  });
  await page.goto('/');
  await page.locator('#settings').click();
  await page.locator('#choose-local').click();
  await page.locator('#plan').click();
  const saved = await page.evaluate(() => localStorage.getItem('bricklab-jurassic'));
  await page.locator('#settings').click();
  await page.locator('#choose-copilot').click();
  await page.locator('#media-privacy > summary').click();
  await page.locator('#image-file').setInputFiles(image);
  await page.locator('#image-consent').check();
  await page.locator('#brief').fill('A 500-brick lighthouse');
  await page.locator('#plan').click();
  await expect(page.locator('#planning-description')).toContainText('Copilot image requests were not measured');
  await expect(page.locator('#planning-description')).not.toContainText('55–175');
  await expect(page.locator('#planning-description')).toContainText('300 seconds');
  await page.locator('#abort-planning').click();
  await expect(page.locator('#notice')).toContainText('Planning aborted');
  expect(await page.evaluate(() => localStorage.getItem('bricklab-jurassic'))).toBe(saved);
});

test('image disclosure and destination change with language and planner', async ({ page }) => {
  await page.route('**/api/status', route => route.fulfill({ json: {
    sessionKey: 'fixture', copilot: true, planner: { state: 'ready', message: 'Ready' },
    compatiblePlanner: { enabled: true, state: 'configured', message: 'Ready', destination: 'https://provider.example', vision: true },
  } }));
  await page.goto('/');
  await page.locator('#media-privacy > summary').click();
  await page.locator('#image-file').setInputFiles(image);
  await expect(page.locator('#image-consent')).toBeDisabled();
  await page.locator('#language').selectOption('de');
  await expect(page.locator('#image-disclosure')).toContainText('Metadaten');
  await page.locator('#settings').click();
  await page.locator('#choose-compatible').click();
  await expect(page.locator('#image-destination')).toContainText('https://provider.example');
  await expect(page.locator('#image-choose')).toBeEnabled();
  await expect(page.locator('#image-choose')).toBeVisible();
  await expect(page.locator('#image-consent')).not.toBeChecked();
  await page.locator('#image-consent').check();
  await page.locator('#settings').click();
  await page.locator('#choose-local').click();
  await expect(page.locator('#image-choose')).toBeDisabled();
  await expect(page.locator('#image-choose')).toBeHidden();
  await expect(page.locator('#image-consent')).not.toBeChecked();
  await expect(page.locator('#image-consent')).toBeDisabled();
});

test('image privacy disclosure is available in all six languages', async ({ page }) => {
  await page.route('**/api/status', route => route.fulfill({ json: {
    sessionKey: 'fixture', planner: { state: 'off', message: 'Off' },
  } }));
  await page.goto('/');
  await page.locator('#media-privacy > summary').click();
  for (const [language, metadata] of [
    ['en', 'metadata'], ['de', 'Metadaten'], ['fr', 'métadonnées'],
    ['it', 'metadati'], ['es', 'metadatos'], ['pt', 'metadados'],
  ]) {
    await page.locator('#language').selectOption(language);
    await expect(page.locator('#image-disclosure')).toContainText(metadata);
  }
});

test('aborting compatible vision planning preserves the existing scene', async ({ page }) => {
  await page.route('**/api/status', route => route.fulfill({ json: {
    sessionKey: 'fixture', compatiblePlanner: { enabled: true, state: 'configured', message: 'Ready', destination: 'https://provider.example', vision: true },
  } }));
  await page.addInitScript(() => {
    const fetchOriginal = window.fetch;
    window.fetch = (input, init) => String(input) !== '/api/compatible-plan' ? fetchOriginal(input, init)
      : new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
  });
  await page.goto('/');
  await page.locator('#settings').click();
  await page.locator('#choose-local').click();
  await page.locator('#brief-form').evaluate((form: HTMLFormElement) => form.requestSubmit());
  const saved = await page.evaluate(() => localStorage.getItem('bricklab-jurassic'));
  await page.locator('#settings').click();
  await page.locator('#choose-compatible').click();
  await page.locator('#media-privacy > summary').click();
  await page.locator('#image-file').setInputFiles(image);
  await page.locator('#image-consent').check();
  await page.locator('#brief-form').evaluate((form: HTMLFormElement) => form.requestSubmit());
  await page.locator('#abort-planning').click();
  await expect(page.locator('#notice')).toContainText('Planning aborted');
  expect(await page.evaluate(() => localStorage.getItem('bricklab-jurassic'))).toBe(saved);
});
