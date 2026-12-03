import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlerDetail } from '../core/devis-detail.mjs';
import { cibleCorrectionDetail } from './devis-import-detail.mjs';

const document = () => ({ totaux: { total_ht: 100, total_ttc: 120, tva_taux: 20, eco_ht: 0 }, lignes_detail: [{ code_produit: '0001', designation: 'Dressing fictif', quantite: 1, pu_ht: 100, total_ht: 100, tva_taux: 20 }] });
test('les blocages réels conduisent aux champs corrigeables, même repliés', () => {
  const cas = [
    [d => { d.lignes_detail[0].code_produit = ''; }, /référence à compléter/, '[data-detail-ligne="0"] [data-champ="code_produit"]'],
    [d => { d.lignes_detail[0].quantite = null; }, /quantité à préciser/, '[data-detail-ligne="0"] [data-champ="quantite"]'],
    [d => { d.lignes_detail[0].total_ht = null; d.lignes_detail[0].pu_ht = null; }, /montant net HT/, '[data-detail-ligne="0"] [data-champ="total_ht"]'],
    [d => { d.totaux.eco_ht = null; }, /Confirme le montant/, ':scope > .card:first-child [data-champ="eco_ht"]'],
    [d => { d.totaux.total_ttc = 121; }, /Écart TTC/, ':scope > .card:first-child [data-champ="total_ttc"]'],
    [d => { d.lignes_detail[0].tva_taux = 13; }, /taux de TVA à préciser/, '[data-detail-ligne="0"] [data-champ="tva_taux"]'],
  ];
  for (const [modifier, motif, cible] of cas) {
    const d = document(); modifier(d); const c = controlerDetail(d);
    assert.equal(c.ok, false); const message = c.erreurs.find(e => motif.test(e)); assert.ok(message, c.erreurs.join('\n'));
    assert.equal(cibleCorrectionDetail(message), cible);
  }
});
test('une référence absente reste à confirmer explicitement, un total faux reste bloquant', () => {
  const d = document(); d.lignes_detail[0].code_produit = '';
  assert.equal(controlerDetail(d).ok, false);
  d.lignes_detail[0].sans_reference_confirme = true;
  assert.equal(controlerDetail(d).ok, true);
  d.totaux.total_ht = 99;
  assert.equal(controlerDetail(d).ok, false);
});
