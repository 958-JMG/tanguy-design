// Recette locale uniquement : vrai écran et serveur, Airtable/Pennylane fictifs.
// PLAYWRIGHT_MODULE permet d'utiliser le navigateur de recette installé sur le poste.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, webkit } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const banc = require('../services/fixtures/banc-serveur')();
const pdfFictif = {
  ok: true, source: { nom: 'trois-dressings-fictifs.pdf', empreinte: 'f'.repeat(64) },
  parsed: { produit_resume: 'Trois dressings fictifs', totaux: { total_ht: 10651.30, total_ttc: 12781.56, tva_taux: 20, eco_ht: null },
    lignes_detail: [3550.43, 3550.43, 3550.44].map((n, i) => ({ designation: `Dressing fictif ${i + 1}`, code_produit: '', quantite: 1, pu_ht: n, total_ht: n, tva_taux: 20, categorie: 'Mobilier' })) },
};
(async () => {
  banc.put(banc.T.clients, 'recCLIENT', { Nom: 'Client fictif' });
  const base = await banc.demarrer();
  const engine = process.env.BROWSER === 'webkit' ? webkit : chromium;
  const browser = await engine.launch({ headless: true, ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}) });
  try {
    for (const width of [1280, 390]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 } });
      await ctx.addCookies(banc.cookiePour('virginie').split('; ').map(s => { const i = s.indexOf('='); return { name: s.slice(0, i), value: s.slice(i + 1), url: base }; }));
      await ctx.route('**/*', async route => {
        const u = new URL(route.request().url());
        if (u.origin !== base) return route.abort();
        if (u.pathname === '/api/devis-fournisseur/parse') return route.fulfill({ json: pdfFictif });
        // WebKit sur HTTP local ; aucune politique de production modifiée.
        if (route.request().isNavigationRequest()) {
          const response = await route.fetch(), headers = response.headers();
          if (headers['content-security-policy']) headers['content-security-policy'] = headers['content-security-policy'].replace(/upgrade-insecure-requests;?/g, '');
          return route.fulfill({ response, headers });
        }
        return route.continue();
      });
      const page = await ctx.newPage(), errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(base + '/#devis-fournisseur');
      await page.locator('#df-file').setInputFiles({ name: 'trois-dressings-fictifs.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 fictif') });
      await page.locator('#dd-verifie').check();
      const avant = banc.table(banc.T.devis).size;
      for (let i = 0; i < 3; i++) {
        await page.locator('#dd-creer').click();
        assert.match(await page.locator('#dd-erreur').innerText(), new RegExp(`Ligne ${i + 1} : référence`));
        const box = await page.locator('#dd-erreur').boundingBox();
        assert.ok(box.y >= 0 && box.y + box.height <= 900, 'le blocage reste dans l’écran');
        await page.locator('#dd-erreur [data-dd-correction]').click();
        const champ = page.locator(`[data-detail-ligne="${i}"] [data-champ="code_produit"]`);
        assert.equal(await champ.evaluate(el => el === document.activeElement), true);
        await champ.fill(`000${i + 1}`);
        assert.equal(await page.locator('#dd-verifie').isChecked(), false);
      }
      await page.locator('#dd-creer').click();
      assert.match(await page.locator('#dd-erreur').innerText(), /Confirme le montant total d’éco/);
      await page.locator('#dd-erreur [data-dd-correction]').click();
      await page.getByLabel('Éco totale HT du document (0 si aucune)', { exact: true }).fill('0');
      await page.getByText('Les totaux correspondent au document.').waitFor();
      await page.locator('#dd-creer').click();
      assert.match(await page.locator('#dd-erreur').innerText(), /Coche la vérification/);
      assert.equal(banc.table(banc.T.devis).size, avant, 'aucune création sans relecture');
      await page.locator('#dd-verifie').check();
      await page.locator('#dd-creer').click();
      await page.locator('input[name=cd-mode][value=client]').check();
      await page.locator('#cd-client').selectOption('recCLIENT');
      await page.locator('#cd-ok').click();
      await page.waitForURL(/#devis\/rec/);
      await page.getByText('Remises conservées').waitFor();
      const devis = [...banc.table(banc.T.devis).values()].at(-1);
      assert.equal(devis.fields['Total HT final'], 10651.30);
      assert.equal(devis.fields['Total TTC'], 12781.56);
      assert.equal(devis.fields['Lignes devis'].length, 3);
      assert.deepEqual(errors, []);
      // Une exception d'ouverture, synchrone ou asynchrone, ne détruit plus la saisie.
      await page.goto(base + '/#devis-fournisseur');
      await page.locator('#df-file').waitFor({ state: 'attached' });
      for (const asynchrone of [false, true]) {
        await page.evaluate(async ({ parsed, asynchrone }) => {
          const { renderImportDetail } = await import('/v3/assets/js/views/devis-import-detail.mjs');
          parsed.totaux.eco_ht = 0; parsed.lignes_detail.forEach((l, i) => { l.code_produit = `000${i + 1}`; });
          renderImportDetail(document.querySelector('#df-result'), { parsed }, () => {
            if (asynchrone) return Promise.reject(new Error('Ouverture simulée indisponible'));
            throw new Error('Ouverture simulée indisponible');
          });
        }, { parsed: pdfFictif.parsed, asynchrone });
        await page.locator('#dd-verifie').check(); await page.locator('#dd-creer').click();
        assert.match(await page.locator('#dd-erreur').innerText(), /Impossible d’ouvrir/);
        assert.equal(await page.locator('#dd-designation').inputValue(), 'Trois dressings fictifs');
        assert.equal(await page.locator('#dd-creer').isDisabled(), false);
      }
      assert.deepEqual(errors, []);
      await page.evaluate(async () => {
        const { renderImportDetail } = await import('/v3/assets/js/views/devis-import-detail.mjs');
        renderImportDetail(document.querySelector('#df-result'), { parsed: {
          produit_resume: 'Nomenclature fictive longue', totaux: { total_ht: 10651.30, total_ttc: 12781.56, tva_taux: 20, eco_ht: null },
          lignes_detail: Array.from({ length: 36 }, (_, i) => ({ designation: `Composant ${i + 1}`, code_produit: '', quantite: 1, total_ht: null, pu_ht: null, tva_taux: 20 })),
        } }, () => { throw new Error('Un devis incomplet ne doit jamais être créé'); });
      });
      await page.locator('#dd-verifie').check(); await page.locator('#dd-creer').click();
      assert.match(await page.locator('#dd-erreur').innerText(), /75 point/);
      const alerte = await page.locator('#dd-erreur').boundingBox();
      assert.ok(alerte.y >= 0 && alerte.y + alerte.height <= 900, 'même une longue liste ne masque pas le résultat du clic');
      await page.locator('#dd-erreur [data-dd-correction]').click();
      assert.equal(await page.locator('[data-detail-ligne="0"] [data-champ="total_ht"]').evaluate(el => el === document.activeElement && el.closest('details').open), true);
      assert.deepEqual(errors, []);
      if (process.env.EVIDENCE_DIR) await page.screenshot({ path: path.join(process.env.EVIDENCE_DIR, `erreur-conservee-${process.env.BROWSER || 'chromium'}-${width}.png`) });
      console.log(`PASS ${process.env.BROWSER || 'chromium'} ${width}px : blocages visibles, corrections directes, création client, montants conservés, erreurs récupérables.`);
      await ctx.close();
    }
  } finally { await browser.close(); await banc.arreter(); }
})().catch(async e => { console.error(e); await banc.arreter(); process.exitCode = 1; });
