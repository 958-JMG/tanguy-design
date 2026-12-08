'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const casFictifs = require('./fixtures/devis-arrondis-fictifs');
const banc = require('./fixtures/banc-serveur')();
before(async () => {
  banc.put(banc.T.clients, 'recCLIENT', { Nom: 'Client fictif', 'Pennylane customer ID': '555' });
  banc.put(banc.T.projets, 'recPROJET', { Client: ['recCLIENT'], Référence: 'Chantier fictif' });
  await banc.demarrer();
});
after(() => banc.arreter());
for (const cas of casFictifs()) test(`${cas.nom} : CSV → cockpit → annexe → Pennylane simulé, montants conservés`, async () => {
  const { controlerDetail } = await import('../public/v3/assets/js/core/devis-detail.mjs');
  const f = new FormData(); f.append('fichier', new Blob([cas.csv]), 'devis-fictif.csv');
  const avant = banc.table(banc.T.devis).size;
  const lu = await banc.envoyer('/api/devis-express/detail/excel', f);
  assert.equal(lu.status, 200); assert.equal(banc.table(banc.T.devis).size, avant);
  const document = lu.json.parsed, c = controlerDetail(document);
  assert.equal(c.ok, true, c.erreurs.join('\n'));
  assert.equal(c.lignes.length, cas.document.lignes_detail.length);
  const payload = { document, source: lu.json.source, projetId: 'recPROJET', famille: 'Mobilier', verifie: true };
  const mauvais = structuredClone(payload); mauvais.document.lignes_detail[0].total_ht = Number(mauvais.document.lignes_detail[0].total_ht) + .01;
  assert.equal((await banc.appel('POST', '/api/devis-express/detail/creer', mauvais)).status, 422);
  assert.equal(banc.table(banc.T.devis).size, avant);
  const creation = await banc.appel('POST', '/api/devis-express/detail/creer', payload);
  assert.equal(creation.status, 200, JSON.stringify(creation.json));
  const id = creation.json.devisId, fields = banc.get(banc.T.devis, id).fields;
  assert.equal(fields['Total HT final'], cas.document.totaux.total_ht);
  assert.equal(fields['Total TTC'], cas.document.totaux.total_ttc);
  assert.equal(fields['Lignes devis'].length, c.lignes.length);
  assert.equal(fields.Statut, 'Brouillon');
  const snapshot = JSON.parse(fields['Détail import']);
  assert.deepEqual(snapshot.document.lignes_detail, c.lignes);
  for (const [i, lineId] of fields['Lignes devis'].entries()) {
    const l = banc.get(banc.T.lignes, lineId).fields;
    assert.equal(l.Désignation, c.lignes[i].designation);
    assert.equal(l['Prix achat HT'], undefined);
  }
  const reprise = await banc.appel('POST', '/api/devis-express/detail/creer', payload);
  assert.equal(reprise.json.devisId, id); assert.equal(reprise.json.already, true);
  const n = banc.pennylaneRecu.length;
  const r = await banc.appel('POST', `/api/devis/${id}/pennylane`, {});
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(banc.pennylaneRecu.length, n + 1);
  const pl = banc.pennylaneRecu.at(-1);
  const ht = pl.invoice_lines.reduce((s, l) => s + Math.round(Number(l.raw_currency_unit_price) * l.quantity * 100), 0);
  const ttc = pl.invoice_lines.reduce((s, l) => s + Math.round(Number(l.raw_currency_unit_price) * l.quantity * 120), 0);
  assert.equal(ht, Math.round(cas.document.totaux.total_ht * 100));
  assert.equal(ttc, Math.round(cas.document.totaux.total_ttc * 100));
  assert.ok(pl.invoice_lines.every(l => l.vat_rate === 'FR_200'));
  const annexe = banc.pennylaneAnnexes.get(r.json.quoteId);
  assert.equal(annexe.length, 1);
  const { text } = await require('unpdf').extractText(new Uint8Array(annexe[0].pdf), { mergePages: true });
  for (let i = 1; i <= c.lignes.length; i++) assert.ok(text.includes(`Article fictif ${i}`));
  if (cas.nom.startsWith('Cuisine')) {
    assert.match(text, /Taux imprimé 5 % incohérent/);
    assert.equal(c.lignes[43].total_ht, 121.10);
    assert.equal(c.lignes[55].remise_ht, 56.21); assert.equal(c.lignes[55].remise_pct, null);
    const contradictoire = structuredClone(document); contradictoire.lignes_detail[55].remise_pct = 5;
    assert.match(controlerDetail(contradictoire).erreurs.join('\n'), /pourcentage de remise/);
  }
  const deNouveau = await banc.appel('POST', `/api/devis/${id}/pennylane`, {});
  assert.equal(deNouveau.json.already, true); assert.equal(banc.pennylaneRecu.length, n + 1);
});
