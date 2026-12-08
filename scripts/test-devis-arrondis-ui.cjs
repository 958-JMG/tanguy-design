// Recette locale : serveur réel, Airtable/Pennylane simulés et réseau externe bloqué.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, webkit } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const casFictifs = require('../services/fixtures/devis-arrondis-fictifs');
const banc = require('../services/fixtures/banc-serveur')();
(async () => {
  banc.put(banc.T.clients, 'recCLIENT', { Nom: 'Client fictif', 'Pennylane customer ID': '555' });
  const base = await banc.demarrer();
  const engine = process.env.BROWSER === 'webkit' ? webkit : chromium;
  let browser;
  try {
    browser = await engine.launch({ headless: true, ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}) });
    for (const width of [1280, 390]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 } });
      await ctx.addCookies(banc.cookiePour('virginie').split('; ').map(s => {
        const i = s.indexOf('='); return { name: s.slice(0, i), value: s.slice(i + 1), url: base };
      }));
      await ctx.route('**/*', async route => {
        if (new URL(route.request().url()).origin !== base) return route.abort();
        if (route.request().isNavigationRequest()) {
          const response = await route.fetch(), headers = response.headers();
          // WebKit HTTP local uniquement ; la CSP de production reste intacte.
          if (headers['content-security-policy']) headers['content-security-policy'] = headers['content-security-policy'].replace(/upgrade-insecure-requests;?/g, '');
          return route.fulfill({ response, headers });
        }
        return route.continue();
      });
      const page = await ctx.newPage(), errors = [];
      page.on('pageerror', e => errors.push(e.message));
      for (const [index, cas] of casFictifs().entries()) {
        await page.goto(base + '/#devis-fournisseur');
        await page.locator('#df-file').setInputFiles({ name: 'devis-fictif.csv', mimeType: 'text/csv', buffer: Buffer.from(cas.csv) });
        await page.getByText('Les totaux correspondent au document.').waitFor();
        assert.equal(await page.locator('[data-detail-ligne]').count(), cas.document.lignes_detail.length);
        await page.locator('#dd-designation').fill(`${cas.nom} ${width}px`);
        const avant = banc.table(banc.T.devis).size;
        await page.locator('#dd-creer').click();
        assert.match(await page.locator('#dd-erreur').innerText(), /Coche la vérification/);
        assert.equal(banc.table(banc.T.devis).size, avant);
        await page.locator('#dd-verifie').check();
        if (process.env.EVIDENCE_DIR) await page.locator('#dd-controle').screenshot({ path: path.join(process.env.EVIDENCE_DIR, `totaux-${index}-${process.env.BROWSER || 'chromium'}-${width}.png`) });
        await page.locator('#dd-creer').click();
        await page.locator('input[name=cd-mode][value=client]').check();
        await page.locator('#cd-client').selectOption('recCLIENT');
        await page.locator('#cd-ok').click();
        await page.waitForURL(/#devis\/rec/);
        const devis = [...banc.table(banc.T.devis).values()].at(-1);
        assert.equal(devis.fields['Total TTC'], cas.document.totaux.total_ttc);
        assert.equal(devis.fields['Lignes devis'].length, cas.document.lignes_detail.length);
        const n = banc.pennylaneRecu.length;
        await page.locator('#btn-pennylane').click();
        await page.locator('#btn-pennylane-regen').waitFor();
        assert.equal(banc.pennylaneRecu.length, n + 1);
        const sent = banc.pennylaneRecu.at(-1);
        assert.equal(sent.invoice_lines.reduce((s, l) => s + Math.round(Number(l.raw_currency_unit_price) * l.quantity * 120), 0), Math.round(cas.document.totaux.total_ttc * 100));
        assert.equal(banc.pennylaneAnnexes.get(devis.fields['Pennylane quote ID']).length, 1);
        await page.getByText('Descriptif joint dans Pennylane', { exact: false }).waitFor();
        assert.deepEqual(errors, []);
        if (process.env.EVIDENCE_DIR) await page.screenshot({ path: path.join(process.env.EVIDENCE_DIR, `fiche-${index}-${process.env.BROWSER || 'chromium'}-${width}.png`) });
        console.log(`PASS ${process.env.BROWSER || 'chromium'} ${width}px ${cas.nom} : CSV, relecture, choix client, fiche, Pennylane simulé, annexe et montants.`);
      }
      await ctx.close();
    }
  } finally { await browser?.close(); await banc.arreter(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
