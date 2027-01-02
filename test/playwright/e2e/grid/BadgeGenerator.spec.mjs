import {test, expect}         from '@playwright/test';
import {mkdirSync, readFileSync} from 'node:fs';
import path                   from 'node:path';
import {fileURLToPath}        from 'node:url';

/**
 * Expected contributor rows read directly from `users.jsonl` so E2E assertions
 * never derive expectations from the component under test.
 * @type {Object[]}
 */
const baseProfileUrl     = 'https://neomjs.com/devindex/#/home',
      contributorsByRank = readFileSync(
          path.resolve(
              path.dirname(fileURLToPath(import.meta.url)),
              '../../../../apps/devindex/resources/data/users.jsonl'
          ),
          'utf-8'
      ).trim().split('\n').map(line => JSON.parse(line));

/**
 * Formats an integer with ASCII comma thousands separators independently of host locale.
 * @param {Number} value
 * @returns {String}
 */
function formatCount(value) {
    return String(Math.round(Number(value) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/**
 * Waits for DevIndex to render its initial grid rows.
 * @param {import('@playwright/test').Page} page
 */
async function waitForGridRows(page) {
    await page.waitForSelector('[role="grid"]', {state: 'visible', timeout: 30000});
    await expect(page.locator('.neo-grid-row').nth(5)).toBeVisible({timeout: 30000})
}

/**
 * Clicks the visible grid row for a given 1-based rank.
 * @param {import('@playwright/test').Page} page
 * @param {Number} rank
 */
async function selectRowByRank(page, rank) {
    const row = page.locator(`.neo-grid-row[data-row-id="${rank - 1}"]`).first();

    if (await row.count()) {
        await row.locator('.neo-grid-cell[aria-colindex="2"]').click()
    } else {
        await page.locator('.neo-grid-row').nth(rank - 1).locator('.neo-grid-cell[aria-colindex="2"]').click()
    }
}

/**
 * Decodes the sandboxed SVG data URI from the preview `<img>` and validates XML parsing in Chromium.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{complete: Boolean, naturalHeight: Number, naturalWidth: Number, parseError: Boolean, svgText: String}>}
 */
async function inspectPreviewImage(page) {
    return page.locator('.devindex-badge-dialog .badge-preview-image').evaluate(img => {
        const prefix     = 'data:image/svg+xml;charset=utf-8,',
              rawSrc     = img.getAttribute('src') || '',
              svgText    = rawSrc.startsWith(prefix) ? decodeURIComponent(rawSrc.slice(prefix.length)) : '',
              parsed     = svgText ? new DOMParser().parseFromString(svgText, 'image/svg+xml') : null,
              parseError = !parsed || Boolean(parsed.querySelector('parsererror')) || parsed.documentElement?.tagName !== 'svg';

        return {
            complete     : img.complete,
            naturalHeight: img.naturalHeight,
            naturalWidth : img.naturalWidth,
            parseError,
            svgText
        }
    })
}

test.describe('DevIndex GitHub README SVG Badge Generator', () => {
    test('opens Share Badge, switches dark/light themes, copies Markdown, and downloads SVG', async ({browser, context, page}) => {
        const errors        = [],
              targetRank    = 5,
              targetUser    = contributorsByRank[targetRank - 1],
              expectedTotal = formatCount(targetUser.tc),
              screenshotDir = process.env.BADGE_SCREENSHOT_DIR || '';

        page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
        page.on('console', msg => {
            if (msg.type() === 'error') {
                errors.push(`console.error: ${msg.text()}`)
            }
        });

        await context.grantPermissions(['clipboard-read', 'clipboard-write']);
        await page.setViewportSize({width: 1440, height: 900});
        await page.goto('/apps/devindex/');
        await waitForGridRows(page);

        // Open Search & Settings drawer, switch to Profile tab, and select contributor row
        await page.getByRole('button', {name: 'Toggle Search & Settings panel'}).click();
        await page.locator('.neo-tab-header-button', {hasText: 'Profile'}).click();

        await selectRowByRank(page, targetRank);
        await expect(page.locator('.devindex-profile-container .profile-login')).toHaveText(`@${targetUser.l}`, {timeout: 10000});

        const shareBtn = page.locator('.profile-badge-button');
        await expect(shareBtn).toBeVisible();
        await expect(shareBtn).toBeEnabled();
        await shareBtn.click();

        // Modal dialog opens cleanly in dark theme matching active app theme
        const dialog = page.locator('.devindex-badge-dialog');
        await expect(dialog).toBeVisible({timeout: 10000});
        await expect(dialog.locator('.badge-preview-stage')).toHaveClass(/is-dark-preview/);

        // Wait for dialog open animation to settle onscreen and image to decode completely
        await expect.poll(async () => {
            const box = await dialog.boundingBox();
            return Boolean(box && box.x > 0 && box.y > 0 && box.width >= 480)
        }, {timeout: 10000}).toBe(true);
        await expect.poll(async () => (await inspectPreviewImage(page)).naturalWidth, {timeout: 10000}).toBeGreaterThan(0);
        await page.waitForTimeout(300);

        const darkPreview = await inspectPreviewImage(page);
        expect(darkPreview.complete).toBe(true);
        expect(darkPreview.naturalWidth).toBe(495);
        expect(darkPreview.naturalHeight).toBe(168);
        expect(darkPreview.parseError).toBe(false);
        expect(darkPreview.svgText).toContain(`#${targetRank}`);
        expect(darkPreview.svgText).toContain('/ 50,000');
        expect(darkPreview.svgText).toContain(expectedTotal);
        expect(darkPreview.svgText).toContain(`@${targetUser.l}`);
        expect(darkPreview.svgText).toContain('Indexed by DevIndex · as of Jun 2026 · Neo.mjs');
        expect(darkPreview.svgText).toContain('>2021–2025</text>');
        expect(darkPreview.svgText).not.toContain('Latest 3');
        expect(darkPreview.svgText).not.toMatch(/<script\b/i);

        // Verify footer note never collides with the right-aligned neomjs.com link
        const footerProbe = await page.evaluate(svgText => {
            const host = document.createElement('div');
            host.style.cssText = 'position:fixed;left:-9999px;top:0;visibility:hidden';
            host.innerHTML     = svgText;
            document.body.appendChild(host);

            const texts    = Array.from(host.querySelectorAll('svg text')),
                  leftEl   = texts.find(el => el.textContent.startsWith('Indexed by DevIndex')),
                  rightEl  = texts.find(el => el.textContent === 'neomjs.com'),
                  leftEnd  = leftEl ? Number(leftEl.getAttribute('x')) + leftEl.getComputedTextLength() : 0,
                  rightBeg = rightEl ? Number(rightEl.getAttribute('x')) - rightEl.getComputedTextLength() : 473;

            host.remove();
            return {leftEnd: Math.round(leftEnd * 10) / 10, rightBeg: Math.round(rightBeg * 10) / 10}
        }, darkPreview.svgText);

        expect(footerProbe.leftEnd).toBeLessThan(footerProbe.rightBeg - 12);

        // Capture dark theme visual verification screenshot when requested
        if (screenshotDir) {
            mkdirSync(screenshotDir, {recursive: true});
            await page.screenshot({path: path.join(screenshotDir, 'dark-badge-dialog.png')})
        }

        // Verify README Markdown textarea snippet and Copy README Markdown button + clipboard contents
        const markdownTextarea = dialog.locator('.badge-markdown-field textarea'),
              encodedLogin     = encodeURIComponent(targetUser.l),
              expectedDarkMd   = `[![DevIndex Rank](./devindex-${targetUser.l}-dark.svg)]`
                  + `(${baseProfileUrl}?user=${encodedLogin})`;

        await expect(markdownTextarea).toHaveValue(expectedDarkMd);

        const copyBtn = dialog.locator('.badge-copy-button');
        await copyBtn.click();
        await expect(copyBtn).toContainText('Copied!');
        await expect(dialog.locator('.badge-dialog-status')).toContainText('copied');

        const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
        expect(clipboardText).toBe(expectedDarkMd);

        // Follow the copied Markdown permalink in a fresh visitor browser context and verify it opens the contributor's profile
        const hrefMatch = /\]\((https:\/\/neomjs\.com\/devindex\/(#\/home\?user=[^)]+))\)$/.exec(clipboardText);
        expect(hrefMatch).not.toBeNull();

        const visitorContext = await browser.newContext({viewport: {width: 1440, height: 900}}),
              linkedPage     = await visitorContext.newPage(),
              linkedErrors   = [];

        linkedPage.on('pageerror', err => linkedErrors.push(`pageerror: ${err.message}`));
        linkedPage.on('console', msg => {
            if (msg.type() === 'error') {
                linkedErrors.push(`console.error: ${msg.text()}`)
            }
        });

        try {
            await linkedPage.goto(`/apps/devindex/${hrefMatch[2]}`);
            await waitForGridRows(linkedPage);
            await expect(linkedPage.locator('.devindex-profile-container .profile-login'))
                .toHaveText(`@${targetUser.l}`, {timeout: 30000});
            expect(linkedErrors).toEqual([])
        } finally {
            await visitorContext.close()
        }

        // Toggle badge preview to Light theme inside the dialog and verify live re-render + updated snippet
        await dialog.locator('.badge-theme-segmented .neo-button', {hasText: 'Light'}).click();
        await expect(dialog.locator('.badge-preview-stage')).toHaveClass(/is-light-preview/);
        await expect.poll(async () => (await inspectPreviewImage(page)).svgText).not.toBe(darkPreview.svgText);

        const lightPreview    = await inspectPreviewImage(page),
              expectedLightMd = `[![DevIndex Rank](./devindex-${targetUser.l}-light.svg)]`
                  + `(${baseProfileUrl}?user=${encodedLogin})`;

        expect(lightPreview.complete).toBe(true);
        expect(lightPreview.naturalWidth).toBe(495);
        expect(lightPreview.naturalHeight).toBe(168);
        expect(lightPreview.parseError).toBe(false);
        expect(lightPreview.svgText).toContain(`#${targetRank}`);
        expect(lightPreview.svgText).toContain(expectedTotal);
        await expect(markdownTextarea).toHaveValue(expectedLightMd);

        // Trigger real browser file download via Neo.main.addon.FileDownload and validate the downloaded .svg bytes
        const [download] = await Promise.all([
            page.waitForEvent('download'),
            dialog.locator('.badge-download-button').click()
        ]);

        expect(download.suggestedFilename()).toBe(`devindex-${targetUser.l}-light.svg`);

        const downloadPath = await download.path();
        expect(downloadPath).toBeTruthy();

        const downloadedSvg = readFileSync(downloadPath, 'utf-8');
        expect(downloadedSvg).toBe(lightPreview.svgText);
        expect(downloadedSvg).toContain(`#${targetRank}`);
        expect(downloadedSvg).toContain(expectedTotal);
        expect(downloadedSvg).toContain(`@${targetUser.l}`);

        // Close dialog with Escape key
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden({timeout: 10000});

        // Switch DevIndex app to Light theme, reopen Share Badge, verify light default + capture light screenshot
        await page.getByRole('button', {name: 'Switch to light theme'}).click();
        await expect(page.getByRole('button', {name: 'Switch to dark theme'})).toBeVisible();

        await shareBtn.click();
        await expect(dialog).toBeVisible({timeout: 10000});
        await expect(dialog.locator('.badge-preview-stage')).toHaveClass(/is-light-preview/);
        await expect.poll(async () => {
            const box = await dialog.boundingBox();
            return Boolean(box && box.x > 0 && box.y > 0 && box.width >= 480)
        }, {timeout: 10000}).toBe(true);
        await expect.poll(async () => (await inspectPreviewImage(page)).naturalWidth, {timeout: 10000}).toBeGreaterThan(0);
        await page.waitForTimeout(300);

        if (screenshotDir) {
            await page.screenshot({path: path.join(screenshotDir, 'light-badge-dialog.png')})
        }

        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden({timeout: 10000});
        expect(errors).toEqual([])
    });

    test('fits preview cleanly at 390px phone width and truncates long no-name logins before the panel', async ({page}) => {
        const errors        = [],
              targetRank    = 11,
              targetUser    = contributorsByRank[targetRank - 1],
              screenshotDir = process.env.BADGE_SCREENSHOT_DIR || '';

        page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
        page.on('console', msg => {
            if (msg.type() === 'error') {
                errors.push(`console.error: ${msg.text()}`)
            }
        });

        await page.setViewportSize({width: 390, height: 844});
        await page.goto('/apps/devindex/');
        await waitForGridRows(page);

        await selectRowByRank(page, targetRank);
        await page.getByRole('button', {name: 'Toggle Search & Settings panel'}).click();
        await page.locator('.neo-tab-header-button', {hasText: 'Profile'}).click();
        await expect(page.locator('.devindex-profile-container .profile-login')).toHaveText(`@${targetUser.l}`, {timeout: 10000});

        const shareBtn = page.locator('.profile-badge-button');
        await expect(shareBtn).toBeEnabled();
        await shareBtn.click();

        const dialog = page.locator('.devindex-badge-dialog'),
              stage  = dialog.locator('.badge-preview-stage'),
              img    = dialog.locator('.badge-preview-image');

        await expect(dialog).toBeVisible({timeout: 10000});
        await expect.poll(async () => (await inspectPreviewImage(page)).naturalWidth, {timeout: 10000}).toBe(495);
        await page.waitForTimeout(300);

        const dialogBox   = await dialog.boundingBox(),
              stageBox    = await stage.boundingBox(),
              imgBox      = await img.boundingBox(),
              inlineStyle = await img.evaluate(el => ({
                  height: el.style.height,
                  width : el.style.width
              }));

        expect(inlineStyle).toEqual({height: '', width: ''});
        expect(dialogBox.x).toBeGreaterThanOrEqual(0);
        expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(390);
        expect(imgBox.x).toBeGreaterThanOrEqual(stageBox.x);
        expect(imgBox.x + imgBox.width).toBeLessThanOrEqual(stageBox.x + stageBox.width + 0.5);
        expect(imgBox.width).toBeGreaterThan(260);
        expect(imgBox.width).toBeLessThanOrEqual(stageBox.width);
        expect(Math.abs((imgBox.width / imgBox.height) - (495 / 168))).toBeLessThan(0.1);

        const preview    = await inspectPreviewImage(page),
              labelProbe = await page.evaluate(svgText => {
                  const host = document.createElement('div');
                  host.style.cssText = 'position:fixed;left:-9999px;top:0;visibility:hidden';
                  host.innerHTML     = svgText;
                  document.body.appendChild(host);

                  const texts    = Array.from(host.querySelectorAll('svg text')),
                        loginEl  = texts.find(el => el.textContent.startsWith('@')),
                        panelEl  = host.querySelector('svg rect[x="248"]'),
                        textX    = loginEl ? Number(loginEl.getAttribute('x')) : 0,
                        textLen  = loginEl ? loginEl.getComputedTextLength() : 0,
                        panelX   = panelEl ? Number(panelEl.getAttribute('x')) : 248,
                        text     = loginEl ? loginEl.textContent : '';

                  host.remove();
                  return {panelX, text, textRight: Math.round((textX + textLen) * 10) / 10}
              }, preview.svgText);

        expect(preview.parseError).toBe(false);
        expect(labelProbe.text.endsWith('…')).toBe(true);
        expect(labelProbe.textRight).toBeLessThan(labelProbe.panelX - 10);

        if (screenshotDir) {
            mkdirSync(screenshotDir, {recursive: true});
            await page.screenshot({path: path.join(screenshotDir, 'phone-390-rank11-badge-dialog.png')})
        }

        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden({timeout: 10000});
        expect(errors).toEqual([])
    })
});
