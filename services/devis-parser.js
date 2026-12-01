/**
 * services/devis-parser.js
 *
 * Parse un devis PDF Tanguy Design via Claude API (vision).
 * Retourne un objet JSON strict avec tous les champs structurés,
 * prêt à être inséré dans les tables Devis / Zones / Lignes / Échéances.
 */

const { completer } = require('./ai'); // modèle : niveau « standard » de services/ai.js

const SCHEMA_PROMPT = `Tu es un expert en analyse de devis de cuisine Tanguy Design (agence cuisine Vannes).

Analyse ce PDF de devis et retourne UNIQUEMENT un objet JSON valide, sans aucun texte avant ou après, selon ce schéma exact :

{
  "client": {
    "civilite": "M. / Mme / M. & Mme / ...",
    "nom": "NOM EN MAJUSCULES",
    "adresse": "ligne complète",
    "cp": "56400",
    "ville": "VILLE",
    "email": "...",
    "telephone_domicile": "",
    "telephone_portable": ""
  },
  "metadata": {
    "numero_devis": "563/1/12",
    "milieu": "CUISINE | SDB | DRESSING | LIVING | AUTRE",
    "date_devis": "YYYY-MM-DD",
    "valable_jusquau": "YYYY-MM-DD"
  },
  "adresses": {
    "facturation": "adresse complète multi-lignes",
    "livraison": "adresse complète multi-lignes (si différente)"
  },
  "zones": [
    {
      "ordre": 1,
      "nom": "COTE EVIER ET ARMOIRES",
      "marque": "NOVA CUCINA",
      "modele": "Smart",
      "porte_epaisseur": "22 mm",
      "modularite": "Gorge sur socle H.6 cm",
      "execution_facade": "Stratifié opaco soft",
      "coloris_facade": "SF02 Beige ardenne",
      "chant_facade": "Chant ABS",
      "coloris_caisson": "Graphite",
      "execution_cote_finition": "Stratifié (2 faces)",
      "coloris_cote_finition": "SF02 Beige ardenne",
      "type_gorge": "Gorge classique",
      "execution_gorges": "Laqué mat Touch",
      "finition_gorges": "RAL mat Beige ardenne",
      "profondeur": "Profondeur 57",
      "option_ouverture": "Standard",
      "profondeur_element_bas_angle": "Prof. 57 L. 110",
      "finition_socle": "LAQUE H 6 cm : RAL mat Beige ardenne",
      "coloris_joues_panneaux": "SF02 Beige ardenne",
      "finition_etageres": "Beige ardenne"
    }
  ],
  "lignes": [
    {
      "position": "1",
      "position_parent": "",
      "section": "titre exact de la section Winner, ex. Meubles, Plans de travail, Panneaux de recouvrement, Electroménager, Sanitaires, Accessoires",
      "fournisseur": "nom du fournisseur explicitement identifié dans le PDF, sinon chaîne vide",
      "marque": "marque ou catalogue explicitement identifié, sinon chaîne vide",
      "zone_nom": "COTE EVIER ET ARMOIRES",
      "categorie": "Meubles | Panneaux de recouvrement | Plan de travail | Électroménager | Plaque de cuisson | Luminaire | Évier | Robinetterie | Eviers et robinetterie | Crédence | Produits de vente | Sanitaires | Dépose | Divers",
      "code_produit": "ZPL22A",
      "designation": "description complète multi-lignes",
      "largeur_mm": 600,
      "hauteur_mm": 2400,
      "profondeur_mm": null,
      "sens": "D | G | null",
      "cote_visible": "D | G | null",
      "quantite": 1.440,
      "unite": "m² | pce | m | ml | PCE",
      "tva_pourcentage": 10,
      "montant_ht": 248.17,
      "eco_participation": 1.90,
      "cout_final": 250.07,
      "modele_override": "",
      "execution_facade_override": "",
      "coloris_facade_override": "",
      "coloris_cote_finition_override": "",
      "alertes": "texte rouge s'il y en a (ex: Modèle de poubelle non défini)",
      "notes": ""
    }
  ],
  "totaux": {
    "total_lignes_ht": 32879.64,
    "remise_pourcentage": 10,
    "montant_remise": 3287.96,
    "total_apres_remise": 29591.67,
    "livraison_ht": 329.17,
    "livraison_tva_taux": 20,
    "pose_ht": 2536.36,
    "pose_tva_taux": 10,
    "eco_participation_mobilier": 86.99,
    "eco_participation_electromenager": 45.25,
    "total_ht_final": 32589.45,
    "tva_taux_1_pourcentage": 20,
    "tva_taux_1_base": 6368.62,
    "tva_taux_1_montant": 1273.72,
    "tva_taux_2_pourcentage": 10,
    "tva_taux_2_base": 26220.83,
    "tva_taux_2_montant": 2622.08,
    "total_ttc": 36485.25
  },
  "echeances": [
    {
      "ordre": 1,
      "libelle": "A la commande",
      "montant_prevu": 10945.58,
      "date_prevue": null
    }
  ],
  "alertes_parsing": "texte libre si tu as détecté des incohérences ou des champs ambigus, sinon chaîne vide"
}

RÈGLES STRICTES :
- Toutes les lignes d'articles doivent être extraites, y compris les sous-lignes numérotées (ex: 2.1, 2.2) qui référencent la ligne parent via "position_parent": "2".
- Le tableau "lignes" suit STRICTEMENT l'ordre de lecture des pages puis des lignes dans le PDF. Ne trie JAMAIS par numéro, zone, famille ou fournisseur. Exemple : des meubles 450, 503 peuvent précéder le plan 20, le panneau 15, puis les accessoires 2.1 et 4.2 dans leur propre section en fin de document.
- Les positions sont des CHAÎNES exactement recopiées ("3.1", "3.10", "450"), jamais des nombres décimaux. Ne renumérote rien, conserve les sauts de numérotation, les lignes sans code et les lignes à montant nul.
- "section" conserve le titre imprimé exact et reste identique lors d'un saut de page. N'extrais ni les sous-totaux, ni le résumé des mêmes articles, ni les conditions générales comme de nouveaux articles.
- Une ligne composite comme « plans et crédences selon devis fournisseur » reste UNE seule ligne dans sa section ; ne la duplique pas et ne répartis pas son prix arbitrairement.
- Une sous-ligne conserve son position_parent même si elle est dans une autre section (ex. 2.1 en Accessoires). Elle reste à sa place dans le PDF. Reprends la zone du parent seulement si elle est explicite et applicable.
- Distingue le fournisseur commercial de la marque : NOVA CUCINA, BORA, LIEBHERR, ASKO, NOVY, BRADANO ou LMC peuvent être des marques/catalogues, cela ne prouve pas le fournisseur de commande. "fournisseur" reste vide si le document ne permet pas de l'identifier. N'invente aucun nom ni correspondance. Le fabricant du modèle général ne s'applique pas à l'électroménager ou au sanitaire.
- Les positions numériques peuvent aller jusqu'à 507 ou plus (lignes de finition, gorges, socles en fin de devis).
- Une plaque de cuisson (induction, gaz, vitrocéramique ou aspirante) reçoit la catégorie « Plaque de cuisson », même dans la section Électroménager. Conserve le titre de section source. Ne confonds pas avec une découpe de plan, un meuble sous plaque ou un accessoire. Son fournisseur est uniquement celui explicitement indiqué, jamais FINDIS par défaut.
- La catégorie décrit la FAMILLE FOURNISSEUR de l'article, alignée sur les familles de Tanguy : Meubles (caissons, façades, panneaux de recouvrement), Plan de travail, Électroménager, Luminaire (spots, appliques, suspensions), Évier, Robinetterie, Crédence, Produits de vente, Dépose, Divers. Déduis-la du titre de section ET du contenu de la ligne : dans une section « Eviers et robinetterie », une ligne de robinet/mitigeur → « Robinetterie », une ligne d'évier/cuve → « Évier ». Si la section ne se laisse pas trancher, garde son titre exact (ex. « Eviers et robinetterie »). Ne DEVINE JAMAIS une famille : si tu ne sais pas, reprends le titre de section tel quel plutôt que d'inventer.
- Les montants sont en euros, toujours en nombre (pas de chaîne), avec point décimal. Ne mets jamais de séparateur de milliers.
- Les dates au format ISO YYYY-MM-DD. Si absente, mets null.
- Les dimensions en millimètres, en nombre entier. Si non mentionnées, null.
- Si un champ est absent du devis, mets chaîne vide "" ou null, ne l'invente jamais.
- Retourne UNIQUEMENT le JSON, pas de commentaire, pas de bloc markdown, pas de préambule.
- Si tu ne peux pas lire certaines parties, remplis "alertes_parsing" avec les détails.`;

/**
 * Parse un PDF devis et retourne l'objet structuré.
 * @param {Buffer} pdfBuffer - contenu binaire du PDF
 * @returns {Promise<object>}
 */
async function parseDevisPdf(pdfBuffer) {

  const base64Pdf = pdfBuffer.toString('base64');

  const { texte: text } = await completer({
    niveau: 'standard',
    maxTokens: 64000,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'document',
            source: { type: 'base64', media_type: 'application/pdf', data: base64Pdf }
          },
          { type: 'text', text: SCHEMA_PROMPT }
        ]
      }
    ]
  });

  // Extraction robuste du JSON (au cas où Claude ajoute un préambule malgré les consignes)
  let jsonStr = text.trim();
  const firstBrace = jsonStr.indexOf('{');
  const lastBrace = jsonStr.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1) {
    throw new Error('Réponse Claude ne contient pas de JSON valide: ' + text.slice(0, 200));
  }
  jsonStr = jsonStr.slice(firstBrace, lastBrace + 1);

  try {
    return JSON.parse(jsonStr);
  } catch (e) {
    throw new Error('JSON invalide retourné par Claude: ' + e.message + '\n--- début réponse ---\n' + text.slice(0, 500));
  }
}

/**
 * Parse une transcription Plaud brute (texte) en structure 6 sections.
 * @param {string} transcript
 * @returns {Promise<object>}
 */
async function parsePlaudTranscript(transcript) {


  const prompt = `Tu analyses une transcription de réunion (enregistrement Plaud) pour Tanguy Design, agence cuisine à Vannes.

Retourne UNIQUEMENT un JSON strict avec cette structure :
{
  "titre": "titre court du sujet principal de la réunion",
  "date_heure": "YYYY-MM-DDTHH:MM:SS ou null",
  "lieu": "lieu de la réunion ou chaîne vide",
  "client_nom": "nom du client mentionné ou chaîne vide",
  "synthese": "paragraphe récapitulatif (5-10 lignes)",
  "contexte": "paragraphes thématiques sur le contexte (maison, famille, projet global)",
  "points_douleur": "liste markdown des points de douleur avec impact : [Titre]\\n\\ndescription\\n\\nImpact: ...",
  "attentes": "liste markdown des attentes client structurées par thème",
  "autres_informations": "informations annexes importantes",
  "taches_identifiees": "liste markdown des actions/tâches à effectuer par Tanguy Design",
  "prochaines_actions": [
    {
      "type": "rdv_presentation_devis | envoi_dossier | dessin_projet | relance_client | visite_chantier | autre",
      "titre": "intitulé court (ex: Présenter le devis aux Junker)",
      "date_souhaitee": "YYYY-MM-DD ou null si non mentionnée",
      "assignee_suggere": "nom de la personne explicitement engagée ou null",
      "notes": "contexte ou précisions"
    }
  ]
}

Pour "prochaines_actions" :
- Extrait UNIQUEMENT les actions ENGAGÉES explicitement (avec date précisée ou délai mentionné par le client/Tanguy)
- "Présenter le devis le mardi 12 juin" → type=rdv_presentation_devis, date_souhaitee=2026-06-12
- "Envoyer le dossier de présentation dans la semaine" → type=envoi_dossier, date_souhaitee=date+7j
- "Dessiner le projet sur Winner" → type=dessin_projet, date_souhaitee=null
- Si AUCUNE action explicite : retourne tableau vide []
- assignee_suggere : déduis du contexte (qui s'est engagé). N'attribue pas une action à une personne absente de la transcription sur la seule base de son métier.

Transcription à analyser :
---
${transcript}
---

Retourne UNIQUEMENT le JSON, sans aucun texte avant ou après.`;

  const { texte: text } = await completer({
    niveau: 'standard',
    maxTokens: 8000,
    messages: [{ role: 'user', content: prompt }]
  });
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace === -1) throw new Error('Pas de JSON dans la réponse');
  return JSON.parse(text.slice(firstBrace, lastBrace + 1));
}

module.exports = { parseDevisPdf, parsePlaudTranscript };
