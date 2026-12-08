# Tanguy Design — réalisé et suite

## 8 décembre 2026 — Deux devis créés et import PDF corrigé en production · Codex

- **Résultat autorisé et vérifié** : les deux devis globaux sont créés dans les projets existants, sans nouveau client/projet. Cuisine : `IMP-2026-018` → `D-2026-12-41`, 37 906,15 HT / 7 581,23 TVA / 45 487,38 TTC, 62 repères. Salle de bain : `IMP-2026-019` → `D-2026-12-42`, 5 381,50 HT / 1 076,30 TVA / 6 457,80 TTC, 13 repères. Une seule occurrence de chaque montant parmi les 34 devis accessibles ; les deux anciennes versions d’électroménager sont préservées.
- **Pièces contrôlées** : dates et validités d’origine reprises ; descriptifs complets joints et relus, 63/63 et 14/14 blocs textuels retrouvés dans les PDF (articles, références, quantités, remises, conditions et récapitulatifs). PDF signés originaux joints puis retéléchargés, SHA-256 identiques aux sources. PDF commerciaux relus, une page chacun. Les deux taux de remise incohérents de la source cuisine restent explicités ; seuls les euros et nets signés servent au calcul. Quatre signes moins typographiques du descriptif cuisine remplacés par des tirets lisibles, sans changement de montant : annexe actuelle reliée et vérifiée ; première version conservée dans Pennylane (historique, aucune suppression).
- **Aucun envoi client, aucune facture** : aucune route d’envoi appelée ; les deux devis restent `pending` dans Pennylane et brouillons dans le cockpit, avec les originaux signés joints. Aucune signature nouvelle ni acceptation automatique du document Pennylane. Aucune facture liée, vérifiée par l’API.
- **Correction en ligne** : PR [173](https://github.com/958-JMG/tanguy-design/pull/173), révision `77594a477e15f5557629c7da95911a9af05aba41`, déploiement [48088928250](https://github.com/958-JMG/tanguy-design/actions/runs/48088928250) réussi. Scaleway `ready`, image et version HTTPS confirmées. 773 tests locaux et CI verts ; recette Chromium 1280/390 px sur données fictives.
- **Recette réelle après publication** : imports des deux PDF via l’endpoint HTTPS publié, sans nouvelle création. Cuisine 75 s, 62 lignes ; salle de bain 21 s, 13 lignes. Plus de sortie tronquée ; chaque quantité, prix unitaire, remise en euros et net comparé à la préparation vérifiée : zéro écart. Éco incluse dans le total correctement lue. Les deux incohérences de pourcentage de la source cuisine restent détectées, références absentes toujours soumises à relecture. Le lecteur IA n’est pas dispensé de validation humaine pour de futurs fichiers.
- **Passation** : Codex, branche `codex/tanguy-import-long-20261208`. Preuves privées conservées dans `/Users/jmg/.codex/worktrees/tanguy-import-long-20261208/tanguy-design-preuves` : création et vérifications Pennylane, copies relues, comparaison intégrale des annexes, lectures avant/après, recette de production et tests. Aucun fichier client dans GitHub. Retour d’usage de Virginie non confirmé ; aucune notification client envoyée. Travail demandé terminé ; suivi documentaire publié séparément, sans nouveau déploiement applicatif.

## 8 décembre 2026 — PDF détaillés : coupure reproduite et correction · Codex

- **Demande JMG dans la session** : créer les deux devis globaux à partir des PDF signés, tout vérifier, aucun envoi client ; résoudre l’erreur d’import transmise par capture.
- **Cause prouvée** : l’import cuisine réel sur la version `36352c3` échoue après 71 s avec « trop de détails pour une seule analyse ». Le lecteur limite la réponse entière à 14 000 jetons. Une lecture complète nécessite plus de 15 000 jetons. Le précédent correctif d’arrondi est désormais servi, mais ne traite pas cette coupure.
- **Correction** : plafond du seul lecteur de devis fournisseur porté à 48 000 jetons (Sonnet 5.5 : maximum officiel 128K, documentation vérifiée le 08/12). Un seul appel en flux ; délai de 8 min, refus et absence de cache des sorties tronquées maintenus. Consignes de lecture précisées : conserver deux articles identiques à cheval sur deux pages et distinguer l’éco incluse dans le total de celle incluse dans les articles. Aucune règle arithmétique assouplie.
- **Vérifications** : 773 tests locaux verts, dont régression de réponse longue et refus des réponses tronquées ; recette locale Chromium 1280/390 px sur données fictives, création et contrôles visibles. Deux PDF sources analysés par le lecteur corrigé : 62 et 13 lignes, toutes quantités, prix unitaires, remises en euros et nets comparés à la préparation relue des originaux. Les deux taux de remise incohérents du PDF cuisine restent correctement signalés ; ils ne changent pas les montants signés. Les références absentes restent à confirmer par relecture.
- **État à ce commit** : correction vérifiée localement, publication et recette HTTPS finales encore à effectuer. Deux fiches cockpit créées dans les projets existants et contrôlées ; création Pennylane et contrôle des originaux joints en cours, ne pas annoncer la tâche terminée. Aucun mail ni facture créé.
- **Passation** : Codex, branche `codex/tanguy-import-long-20261208`, worktree `/Users/jmg/.codex/worktrees/tanguy-import-long-20261208/tanguy-design`, preuves privées dans le dossier voisin `tanguy-design-preuves`. Aucun PDF, détail client ou secret dans GitHub. Les essais automatisés utilisent des données fictives ; les lectures réelles sont limitées aux deux documents expressément confiés.

## 8 décembre 2026 — Publication autorisée, activation Scaleway retardée · Codex

- **Autorisation JMG** : « Tu me mets tout ça en ligne », après préparation. Aucune création Pennylane maintenue.
- **Publié sur GitHub** : PR [171](https://github.com/958-JMG/tanguy-design/pull/171) fusionnée, révision `36352c399d0c1c8854c4842b8c757cfd9ddd92f0`. CI PR et tests du déploiement réussis. Image construite et envoyée au registre.
- **Activation non confirmée** : workflow [48068162339](https://github.com/958-JMG/tanguy-design/actions/runs/48068162339) en échec au contrôle après 5 minutes. API Scaleway : image demandée correcte, statut ancien API `pending` / actuel `updating`, aucun message d’erreur. Dernière demande de mise à jour 13:16:37 UTC (14:16 Paris). Aucun redéploiement supplémentaire ni changement de configuration.
- **Contexte externe confirmé** : [maintenance Serverless fr-par du 8 décembre, prévue de 9 h à 19 h Paris](https://status.scaleway.com/incidents/w4cbhwf20j2c), annonçant des créations et mises à jour plus longues. Ce contexte est compatible avec l’attente observée, sans preuve exclusive de causalité.
- **Recette réelle avant bascule** : Safari connecté JMG, CSV fictif 62 lignes. Ancienne version : seul blocage sur ligne 44 (4,05 × 29,90), TTC 45 487,38 € inchangé. Pas de clic de création. Formulaire rechargé et vidé. Santé publique HTTP200. Aucun devis, client ou projet créé, aucun appel Pennylane de recette.
- **À terminer** : vérifier `ready` et l’image attendue, puis rejouer les deux imports fictifs en HTTPS sans création, contrôler les totaux et vider les formulaires. Ne pas annoncer le correctif actif avant cette preuve et ne pas relancer une mise à jour pendant l’opération en cours. Les deux CSV clients restent préparés dans le dossier privé de preuves ; ni données client ni fichiers signés dans GitHub ou en accès public.
- **Passation** : `codex/tanguy-arrondi-publication-20261208`, preuves `Travaux/tanguy-arrondi-import-20261208-preuves`, suivi `publication.json` et journal de déploiement. Aucun envoi client. Santé hub : 0 rouge ; ClaudeCLI Mac déconnecté déjà signalé.

## 8 décembre 2026 — Arrondi et deux devis globaux préparés localement · Codex

- **Demande JMG** : corriger l’arrondi, préparer les deux imports aux montants signés, tester le parcours complet ; aucune création Pennylane pour l’instant.
- **Correction prouvée** : `4,05 × 29,90` produit un résultat binaire légèrement inférieur au demi-centime. L’ancien contrôle refuse 121,10 € ; l’arrondi à la précision machine du montant le reconnaît maintenant. Comparaisons au centime inchangées : les vrais écarts restent bloqués, y compris les remises incohérentes.
- **Préparation privée** : deux CSV conformes au modèle existant, 62 et 13 lignes, HT/TVA/TTC et éco inchangés. Cuisine 45 487,38 € TTC ; salle de bain 6 457,80 € TTC. Deux taux imprimés de remise incohérents sont conservés en texte, avec les euros et les nets signés comme données de calcul. Aucun code produit inventé ni prix d’achat ajouté. Absences de référence constatées dans les sources, à relire avant création. Conditions et échéanciers conservés ; PDF signés inchangés. Fichiers et détails client uniquement dans le dossier privé de preuves.
- **Tests exécutés** : 772/772, zéro échec/ignoré. Deux parcours HTTP CSV → contrôle → client/projet fictifs → lignes → annexe → Pennylane simulé ; vrais écarts refusés, reprise sans doublon. Huit recettes UI complètes, Chromium et WebKit, 1280/390 px, les deux jeux de montants. Vérification des montants et de l’annexe reçus par le simulateur. Comparaison locale de chaque ligne des fichiers réels et calcul décimal indépendant. Aucun service réel utilisé par les tests.
- **Limites** : correction uniquement locale, aucun push/fusion/déploiement. Aucun devis créé en production, aucun appel Pennylane réel ni envoi client. Lecture IA des PDF originaux non retestée en production ; les CSV utilisent le lecteur déterministe. Aucun rattachement à une vraie fiche client/projet validé et aucune livraison client confirmée.
- **Passation** : branche `codex/tanguy-arrondi-import-20261208`, base `origin/main` 9e0eaf8, worktree `/Users/jmg/Developer/9-58/Travaux/tanguy-arrondi-import-20261208`, preuves et imports dans le dossier voisin `tanguy-arrondi-import-20261208-preuves`. Non poussé, donc non visible par Pilotage sur main. Prochaine étape sur accord distinct : publication puis recette sans création réelle ; création des devis dans Pennylane toujours suspendue à l’autorisation de JMG.

## 3 décembre 2026 — Correction du bouton publiée et recette en ligne · Codex

- **En ligne** sur accord explicite JMG : PR [169](https://github.com/958-JMG/tanguy-design/pull/169), image `3cb4ac4a9acac7a9d90482f119333e08a8fcaf2f`, déploiement [47084652302](https://github.com/958-JMG/tanguy-design/actions/runs/47084652302) réussi ; image servie et santé HTTP 200 vérifiées. Suite 769/769 et quatre recettes locales Chromium/WebKit bureau/mobile réussies.
- **Recette réelle vers 11 h 20 Paris** : session Safari de JMG, CSV fictif. Le bouton affiche les deux blocages ; « Corriger ce point » cible la référence manquante puis l'éco ; les montants 600 HT / 720 TTC restent identiques. La relecture est exigée, puis la fenêtre de choix projet/client s'ouvre. Mode « Nouveau chantier pour un client » contrôlé, puis annulation et formulaire vidé. Aucun devis réel créé, aucun client/projet modifié, aucun appel Pennylane de recette.
- **Message envoyé** à Virginie à son adresse historique le 03/12 à 11 h 21 Paris, via Pilotage/TEM, charte Aube et signature complète unique relues. Message `0e3cbb48-b077-48e2-8144-c0fb929f61c6`, HTTP 200, `sent=true`, trace confirmée. Le mail explique les blocages désormais visibles et la conservation de saisie ; il ne prétend pas avoir validé son fichier personnel. Aucun document demandé à JMG ou à Virginie.
- **Limite et suivi** : le champ exact bloquant le PDF signalé n'était pas journalisé. Défauts d'interface prouvés et corrigés, parcours vérifié sur données fictives ; résultat du nouvel essai de Virginie et lecture du mail non confirmés. Même tâche SAV conservée, aucun doublon. Consigne globale n°12 enregistrée et vérifiée sur Mac/hub : prise en charge complète avec les éléments disponibles, sans renvoi par défaut vers JMG.
- **Passation** : Codex, branche documentaire `codex/tanguy-devis-bouton-suivi-20261203`, preuves privées `Travaux/tanguy-devis-bouton-20261203-preuves` et hub `Administration/Operations/tanguy-bouton-20261203`. Pas de nouvelle livraison complète du cockpit ; cette intervention traite le SAV du bouton.

## 3 décembre 2026 — Reprise complète du SAV Devis express · Codex

- **Accord JMG dans la session** : poursuivre sans lui réclamer de fichier ; correction, tests, publication, recette en ligne puis message à Virginie. Cette reprise remplace l'attente de document notée dans le diagnostic initial ci-dessous.
- **Traces réelles** : le 03/12, import de « Devis des 3 dressings.pdf » réussi (HTTP 200, total HT lu 10 651,30 €), puis signalement ; aucun POST de création de devis entre ces événements. Code déployé `ac538e0`, module de formulaire identique à la base de travail. Le détail extrait n'est pas conservé dans les traces : le champ exact bloquant ce document reste inconnu.
- **Défauts reproduits et corrigés** : après clic sur un import avec 75 points à compléter, l'ancien défilement met le retour de validation hors écran. Le résultat du clic reste désormais visible, précise le nombre de points et le premier problème ; « Corriger » conduit au champ et déplie les prix si nécessaire. Une exception synchrone ou asynchrone d'ouverture ne remonte plus au gestionnaire global qui effaçait le formulaire : saisie conservée et réessai possible. Mention explicite « 0 si aucune » sur l'éco ; aucun prix, référence, remise, TVA ni règle de validation assoupli ou deviné.
- **Tests effectivement exécutés** : suite complète **769/769**, zéro échec/ignoré après installation des dépendances verrouillées dans le worktree (premier essai : ExcelJS absent de l'ancien node_modules). Régressions UI sur application complète Chromium et WebKit, 1280 et 390 px : document fictif trois dressings, références manquantes puis éco à confirmer, navigation directe aux champs, confirmation de relecture, choix d'un client, création unique avec 10 651,30 HT / 12 781,56 TTC conservés ; 75 blocages toujours visibles ; erreurs sync/async récupérables. Ancien parcours CSV, fiche et annexe Pennylane fictive également vert. Régression reproductible : `scripts/test-devis-import-ui.cjs` avec Playwright installé sur le poste, réseau extérieur bloqué.
- **État à ce commit** : correction prête à publier sur l'accord donné ; recette de production et mail encore à faire. Aucun devis réel créé ni modifié par ces tests. Branche `codex/tanguy-devis-bouton-20261203`, preuves privées dans le dossier voisin `-preuves`. Tâche existante `tk_fa28c408-d9bd-4242-ba1b-0031da26123f`, sans doublon. Correction SAV, pas nouvelle livraison complète du cockpit.

## 3 décembre 2026 — Bouton de création du Devis express · diagnostic Codex

- **Signalement** : Virginie, tâche Pilotage existante `tk_fa28c408-d9bd-4242-ba1b-0031da26123f`, 10 h 55 Paris. Après la case « vérifié », le bouton « Choisir le client et créer le devis » paraît sans effet. Le contexte enregistré confirme Chrome 158 sur Windows ; aucun fichier associé au signalement. Tâche et quota SAV inchangés.
- **Vérifié localement** sur `origin/main` `7fb82af` : application complète, import CSV fictif à trois lignes, références multiples et zéros initiaux, remises, éco incluse, confirmation obligatoire, modification d'un montant puis retour au montant juste, ouverture du choix de projet, création unique, fiche détaillée et annexe Pennylane simulée. Chromium et WebKit passent, affichages 1280 et 390 px ; second import sur le même écran également réussi dans Chromium. Aucune erreur JavaScript. Les appels externes du navigateur sont bloqués par le banc (une ressource externe refusée dans Chromium). WebKit local HTTP : seule la directive CSP de montée HTTPS est retirée dans le banc, pas dans le code applicatif. Suite complète non exécutée, aucun code métier modifié.
- **Conclusion** : panne non reproduite, cause non établie, aucune correction annoncée. Fichier réel, contenu du contrôle des totaux et écran après clic nécessaires pour poursuivre ; aucune preuve que le document concerné soit MÉCHIN. Files de demandes prêtes/en cours vides ; documents historiques du hub non assimilés au fichier du signalement. Santé publique HTTP 200 : ne valide pas ce parcours en production.
- **Passation** : Codex, branche `codex/tanguy-devis-bouton-20261203`, worktree `/Users/jmg/Developer/9-58/Travaux/tanguy-devis-bouton-20261203`, preuves dans le dossier voisin `-preuves` (scripts, journaux, captures, PDF fictif). Documentation locale uniquement, non poussée donc non visible par Pilotage sur main. Aucun déploiement, envoi client, création de devis réel ni livraison confirmée. Prochaine action : obtenir le fichier exact et une capture après clic, puis reproduire avant de corriger.

## 1er décembre 2026 — Urgence : imports PDF en panne (modèle IA retiré) · Claude

- **Symptôme** signalé par JMG : « Échec de l’analyse : 404 … model: claude-sonnet-4-5 was not found. It was retired on 2026-11-30 ». Tous les imports lus par l’IA au niveau « standard » sont concernés : devis fournisseur, devis Winner/Métron, devis artisan, facture fournisseur, transcription Plaud, suggestions admin.
- **Correctif** : `services/ai.js` passe le niveau standard à `claude-sonnet-5-5` (remplaçant officiel), avec `output_config.effort = low`. Sinon Sonnet 5.5 réfléchit par défaut, ce qui ralentit la lecture et consomme le budget de 14 000 jetons des devis fournisseurs. Un refus du modèle donne désormais un message clair. Les constantes `MODEL` inutilisées des quatre lecteurs sont retirées : le modèle se change à un seul endroit.
- **Tests exécutés** sur le Mac, données fictives : nouveau `services/ai.test.js` 5/5, qui fait tourner le vrai SDK 0.30.1 contre un faux serveur Anthropic local, en appel simple et en flux, avec une réponse qui commence par un bloc de réflexion. Le modèle et l’effort envoyés sont vérifiés. Routes Winner et lecteurs 29/29. Lot IA, import, détail et idempotence : 89/90 au départ. Le seul échec (`annexe modifiée…`, Pennylane) échouait aussi sur `main` d’origine : le test forçait la date « 2026-12-01 », identique à celle du devis d’essai daté du jour. Comme il aurait bloqué le déploiement (`needs: tests`), il est corrigé : les deux tests concernés partent désormais du lendemain de la date d’origine (l’autre, « 2026-12-02 », aurait cassé demain). Après correction, routes devis, IA, Winner et lecteurs : 43/43. `npm test` complet non lancé sur le Mac, bloqué par un garde-fou de confidentialité du poste ; la suite complète tourne dans GitHub Actions avant tout déploiement.
- **En ligne** (accord explicite de JMG : « pousse et déploie ») : PR167 fusionnée le 01/12 vers 11 h 10 Paris, commit `ac538e025d6cc69af93e221d45ae682574a4507e`. Déploiement GitHub [46623847092](https://github.com/958-JMG/tanguy-design/actions/runs/46623847092) réussi après **767 tests verts**. Le contrôle d’après déploiement confirme l’image `ac538e0` servie et `/api/health` en 200. Contrôle manuel ensuite : santé HTTP 200, import devis fournisseur sans session HTTP 401.
- **Non prouvé** : aucun import réel n’a encore tourné sur le nouveau modèle, car il faut une session cockpit et un vrai document. La preuve sera le prochain import de Virginie, ou de JMG.
- **Reste** : réimporter le devis qui avait échoué et confirmer le résultat. Relecture Codex du correctif à faire après coup, publication faite en urgence. Les niveaux premium (`claude-opus-4-7`) et rapide (`claude-haiku-4-5-20251001`) sont encore servis, mais seront à prévoir avant leur propre retrait.
- **Passation** : Claude, branches `claude/tanguy-modele-ia-20261201` (fusionnée) et `claude/tanguy-modele-ia-suivi-20261201` (documentation seule), worktree `Travaux/tanguy-modele-ia-20261201`, preuves dans `Travaux/tanguy-modele-ia-20261201-preuves`. Aucun message client envoyé : un brouillon de relance des factures F-2026-177 et F-2026-184 a été remis à JMG.


## 27 novembre 2026 — Correction Devis express publiée · Codex / Claude

- **En ligne** : PR165 fusionnée sur accord explicite de JMG ; image `63a18c759e1ccf2ec7ea1a206bb0a664535f2cd1` servie, déploiement GitHub `46061228146` réussi, santé HTTP200. Contrôle de l’accès import sans connexion : HTTP401.
- **Recette réelle après publication, vers 21 h 08 Paris** : session Safari de JMG, import du classeur fictif qui reproduisait l’erreur des notes Excel ; référence `0000123`, 10 HT / 12 TTC conservés, « Les totaux correspondent au document ». Aucun devis créé ; formulaire vidé après l’essai. Tests précédents : 762 verts et Chromium/WebKit en local. Relecture Claude **ok**, compétence commune disponible.
- **Suivi** : demande SAV et tâche existantes marquées publiées/vérifiées dans Pilotage avec preuve du déploiement ; aucun doublon, historique de mission conservé. Aucun message envoyé au client.
- **Limites** : fichier réel de Virginie non examiné, téléphone physique non testé. Réception et validation par la cliente non confirmées. Il s’agit de la correction SAV, pas d’une nouvelle livraison complète du cockpit.
- **Passation** : Codex, `codex/tanguy-publication-suivi-20261127`, documentation seule. Preuves conservées dans le dossier voisin suffixé `-preuves`. Aucun changement métier supplémentaire.


## 27 novembre 2026 — Correction Devis express prête à intégrer · Codex / Claude

- **Résultat** : import Excel corrigé pour les liens de notes que le lecteur ExcelJS ne reconnaît pas. Références et montants conservés ; aucune création de devis pendant la recette.
- **Relecture croisée** : accord JMG enregistré dans Pilotage ; Claude a validé le code `a3b54f7`. Compétence commune préparée dans `425d7f2`, avec points d’entrée Claude et Codex. Même tâche SAV, mission `2d1bef55-b2bc-432f-9b26-6083db19d947`, état terminé pour le code seulement.
- **Vérifié ensuite sur Mac** : 762 tests verts ; erreur « comments » reproduite sur l’ancien code avec un fichier fictif, absente après correction ; import HTTP réel local et parcours Chromium 1280 px / WebKit 390 px, référence 0000123 et totaux 10 HT / 12 TTC conservés. Aucune écriture client ni envoi. Preuves dans le dossier voisin `tanguy-recette-urgence-20261127-preuves`.
- **Limites** : fichier réel de Virginie non examiné, iPhone physique non testé. WebKit essayé sur serveur local HTTP avec la seule directive de montée HTTPS retirée dans le banc navigateur ; politique de production inchangée. ExcelJS reste figé en 4.4.0 ; relancer la régression avant toute mise à jour.
- **À faire** : revue de la demande de fusion puis publication sur accord JMG et contrôle réel après publication. Aucun déploiement, aucune livraison ni notification client à ce stade. Branche `codex/tanguy-recette-urgence-20261127` préparée pour GitHub ; historique agent conservé.


## 27 novembre 2026 — Passation SAV Devis express · Codex

- Correctif et test de régression préparés pour la tâche existante `tk_16d0fded-477e-42bd-afc3-ab0ba7e1b58e`. Le test reproduit l’erreur avant correction et vérifie après correction que les notes Excel n’altèrent pas la lecture des données chiffrées et des références. 7 tests de lecture et 3 tests de transport simulé réussis.
- Reste à relire le correctif et à vérifier l’import de bout en bout sur un classeur fictif. Ici, le banc HTTP est bloqué par `listen EPERM` et aucun navigateur n’a été trouvé pour la capture. Aucune attente client identifiée, aucun envoi ou déploiement effectué.
- Branche `codex/planning-2d1bef55-b2bc-432f-9b26-6083db19d947` non poussée, worktree `/root/958/Travaux/codex-planning-2d1bef55-b2bc-432f-9b26-6083db19d947`.

## 18 novembre 2026 — Cache vérifié et PDF envoyés à Virginie · Codex

- Les deux anciennes URLs du descriptif signalé ne servent plus de copie en cache : HTTP401 sans connexion, HTTP200 avec la bonne annexe, puis HTTP401 après téléchargement. En-tête `private, no-store`, CDN BYPASS ; nouveau lien DYNAMIC. Neuf contrôles réels réussis et annexe Pennylane actuelle toujours jointe.
- La purge manuelle demandée le 17/11 n’est donc plus nécessaire ; aucune purge Cloudflare réalisée ni aucun droit élargi. Connexion de JMG à Cloudflare devenue inutile. Aucune nouvelle régénération, aucun montant ou calcul modifié. Version applicative `317ceec6d67a` inchangée.
- Preuve privée : `Travaux/tanguy-descriptifs-20261117-preuves/cache-cloture-20261118.json`. Mail envoyé sur demande de JMG à Virginie le 18/11 à 07:52 Europe/Paris, en réponse à « Devis et descriptif » du 17/11. Présence dans Envoyés et deux pièces jointes vérifiées : `Devis-MECHIN-D-2026-11-36.pdf` et `Descriptif-MECHIN-IMP-2026-016.pdf`. Montants inchangés rappelés dans le message.

- **Attente client** : Virginie doit confirmer la finition du plan de travail (résumé « Chianca di Ostuni » / repère 24 « Travertino Chiaro »). Libellés source conservés ; recette client et réception du mail non confirmées.
- **Passation** : Codex, branche `codex/tanguy-cache-cloture-20261118` ; documentation seule, `git diff --check` valide. Aucun nouveau déploiement applicatif.

## 17 novembre 2026 — Livraison vérifiée · Codex

- **En ligne** : PR161 puis PR162, version applicative finale `317ceec6d67a1494a181401669c498b12520695c`, déploiement [44124503881](https://github.com/958-JMG/tanguy-design/actions/runs/44124503881) réussi après **761 tests**. Disponibilité, version et lien de téléchargement publiés contrôlés.
- **Devis demandé** : régénération effectuée une seule fois ; nouveau numéro **D-2026-11-36**, lié à la même fiche `IMP-2026-016`, au même client et au même projet. Annexe actuelle jointe, ancien devis D-2026-11-35 conservé. Aucun envoi client.
- **Contrôle réel** : 33 lignes, références, prestations, remises, TVA, HT/TTC et échéances inchangés avant/après ; réconciliation 0,00 €. PDF officiel Pennylane sur une page et descriptif sur huit pages relus visuellement. Le détail chiffré de l’annexe est textuellement identique ; seules les mentions demandées ont été retirées. Sources et copies avant/après conservées hors dépôt.
- **Téléchargement** : nouveau lien sans extension, réponse `private, no-store`, CDN DYNAMIC ; accès anonyme HTTP401 avant et après téléchargement authentifié. L’ancien chemin, lorsqu’il atteint l’application, est également protégé (CDN BYPASS). Fichier reçu par le nouveau bouton identique aux huit pages relues.
- **Reste technique distinct** : purge de deux anciennes URLs conservées par le CDN. La clé Cloudflare disponible refuse cette opération (HTTP401), sans élargissement de droits ; connexion de JMG demandée dans Safari pour terminer. Le bouton actuel sert déjà le bon document avec connexion obligatoire. Ne pas déclarer cette purge terminée sans preuve.
- **Passation** : branche `codex/tanguy-descriptifs-cloture-20261117`, preuves privées `Travaux/tanguy-descriptifs-20261117-preuves`. Recette client non confirmée ; aucun message envoyé. PDF finaux préparés pour JMG après contrôle.

## 17 novembre 2026 — Livraison et téléchargement du descriptif · Codex

- Accord JMG : mise en ligne et régénération du devis signalé. PR161 déployée en `f541ac20cf38`, workflow44122648699 réussi, disponibilité et version vérifiées. Nouveau devis Pennylane créé une seule fois avec annexe jointe, sans avertissement ; ancien devis conservé, aucun envoi. Comparaison de la base : lignes, liens, remises, TVA, HT et TTC inchangés, réconciliation à 0,00 €.
- Contrôle réel : l’ancienne URL du descriptif PDF était conservée par le CDN et pouvait renvoyer le fichier sans connexion. Correctif complémentaire : lien sans extension, `private, no-store` avant l’authentification pour l’ancien et le nouveau chemin. Purge ciblée et contrôle final de production à terminer.
- Vérifications locales du complément : **761 tests réussis**, 0 échec/ignoré. Téléchargement authentifié puis refus anonyme contrôlés sur les deux routes. Branche `codex/tanguy-descriptifs-livraison-20261117` ; aucun changement de calcul. Preuves privées dans `Travaux/tanguy-descriptifs-20261117-preuves`.

## 17 novembre 2026 — Affichage devis et descriptif · Codex

- **Demande confirmée** : retirer les passages surlignés orange de l’affichage ; conserver tous les montants et calculs.
- **Préparé localement** : renvoi lisible au descriptif par numéro de devis, sans empreinte technique ni liste « Hors ensemble » répétée/tronquée ; remise article nulle et mention « Déjà déduites du total » retirées du résumé Pennylane ; remise globale et remises article positives conservées. Dans l’annexe, code de version masqué et rappel final standard livraison/pose/éco/remise retiré du seul descriptif général. Les variantes contenant une précision supplémentaire restent intactes.
- **Conservation** : aucune modification des sources, lignes, références, prix, TVA, remises ou éco. Version interne et contrôle de la bonne annexe maintenus. Les devis déjà liés gardent leur ancien rendu ; une création/régénération explicite passe au nouveau, sans modifier l’ancienne pièce jointe.
- **Vérifié** : 760 tests réussis, 0 échec/ignoré ; création, absence de doublon, ancien rendu puis régénération, refus d’annexe décalée, préservation des montants et liens testés avec Airtable/Pennylane fictifs. PDF fictif rendu et relu visuellement ; syntaxe et `git diff --check` valides. Le test historique de planning échouait aussi sur main après le 16/11 ; son horloge est désormais figée au jour de la recette, sans changement du planning métier.
- **État** : branche `codex/tanguy-descriptifs-20261117`, worktree `/Users/jmg/Developer/9-58/Travaux/tanguy-descriptifs-20261117`, non poussée. Aucun déploiement, aucune mutation de production, aucun envoi ni livraison client confirmée. Preuves locales : dossier voisin `tanguy-descriptifs-20261117-preuves`.
- **Suite** : accord de publication, CI et déploiement puis régénération explicite du devis signalé et relecture du PDF officiel Pennylane. Aucun devis existant n’a été remplacé pendant la préparation.

## 16 novembre 2026 — Devis détaillés PDF / Excel · Codex

- **Livré avec accord JMG** : PR157, PR158 et PR[159](https://github.com/958-JMG/tanguy-design/pull/159) fusionnées. Version finale `466444490b64` déployée par le [workflow 43829061810](https://github.com/958-JMG/tanguy-design/actions/runs/43829061810), 756 tests réussis ; disponibilité et version vérifiées à 09:12 Europe/Paris. Champ `Détail import` ajouté dans la base Tanguy, types et liens clients/projets/devis vérifiés. Aucun enregistrement client modifié.
- **Fonctionnement** : références complètes, descriptifs, remises article/globale, éco et contrôles HT/TVA/TTC ; reprise des imports interrompus ; annexe versionnée citée dans le devis Pennylane et contrôlée avant signature/téléchargement.
- **Vérifications** : 745 tests au premier déploiement ; CSV et XLSX fictifs relus sur le site publié avec références, remises et totaux conformes ; accès anonyme refusé. Parcours complet et annexe Pennylane vérifiés localement avec services simulés, bureau/mobile et PDF rendus.
- **Essais des PDF fournis** : lecture IA réelle effectuée en production, sans créer de devis. Mobilier : 33 lignes, références présentes et montants conformes ; six prestations/sur-mesure sans référence dans la source restent à confirmer. Électroménager : 10 lignes, remise article et globale correctement lues ; doublage de la ventilation éco détecté et bloqué. Complément ciblé : dédoublage de cette seule ventilation si les équations au centime et la répartition TVA le prouvent, sans changer les prix ni les descriptifs. Complément PR [158](https://github.com/958-JMG/tanguy-design/pull/158) déployé (`215728179fce`, [workflow 43828334966](https://github.com/958-JMG/tanguy-design/actions/runs/43828334966), 755 tests réussis). Nouvelle lecture IA du PDF électroménager sur cette version : 10 lignes, aucun écart, deux remises et éco conformes.
- **Téléchargement du modèle** : dernière vérification révélant une mise en cache du seul modèle vide par le CDN ; lien sans extension et réponse privée non conservable ajoutés. Aucun document client concerné. Correction déployée et contrôlée : téléchargement administrateur HTTP200, nouvelle requête sans connexion HTTP401, réponse `private, no-store`, CDN DYNAMIC, lien de l’écran conforme. Syntaxe et diff valides.
- **Reste client** : essai du véritable fichier Excel (non reçu) et validation d'un nouveau devis commercial/annexe avant envoi ; aucune reprise automatique des anciens devis. Aucun message client envoyé ; recette client non confirmée. Preuves privées : `Travaux/tanguy-import-detail-20261116-preuves`. [Note détaillée](import-detail-2026-11-16.md).

## 6 novembre 2026 · Import Winner · Codex / demande JMG

### ✅ Préparé localement

- Conserver l’ordre des pages et lignes, sans tri numérique global : meubles jusqu’à 503, puis plan 20, panneau 15, électroménager, sanitaire, accessoires 2.1 / 4.2 dans l’exemple de référence.
- Garder les sections et repères, y compris les sous-lignes éloignées de leur parent, les lignes sans code et à montant nul. Une ligne commune « plans et crédences » reste indivisible.
- Séparer les modules et les fournisseurs pour les BC ; afficher distinctement marque/catalogue et fournisseur. Un fournisseur explicitement inconnu ou ambigu n’est jamais remplacé par un choix de grille. Une marque seule ne prouve pas son distributeur.
- Préserver le modèle de la zone concernée, l’identité des lignes, le suivi des lignes non commandées et la ventilation des AR dans les parties de marge existantes.
- Migration additive `scripts/setup-winner-fields.js` : `Ordre Winner` (nombre entier), `Section Winner`, `Fournisseur Winner`, `Marque Winner` (textes). Simulation par défaut ; `--apply` nécessaire pour écrire. Vérification de la cible et des types ; idempotence testée. L’import refuse avant toute création si ces champs ne sont pas lisibles.

### 🧪 Validation locale

- Suite complète Node : **678 tests réussis, 0 échec, 0 ignoré** dans la CI de la PR #142 (42189759317), avec environnement vidé des secrets hérités ; vérifications de syntaxe et `git diff --check` réussies.
- Tests de routes : import → détail dans un ordre Airtable inversé → signature → six commandes → aucune des 40 lignes perdue ; refus des sélections manuelles multi-fournisseurs.
- Tests de migration simulée, anciens imports, repères décimaux, homonymes fournisseurs, modèle par zone, marges et PDF.
- Rendu navigateur et PDF vérifiés visuellement sur données fictives. Aucun appel réel à l’IA ni test d’import du document client dans la base de production.

### ✅ Compléments et accord du 6 novembre

- JMG a autorisé la migration additive et la mise en ligne. Les quatre champs Winner sont créés et leur type vérifié en production ; aucun enregistrement client modifié.
- Tâches : raccourci direct pour les administrateurs, Kanban par défaut, préférence Liste/Kanban mémorisée, création/édition avec client et dossier, statut, affectations, priorité et échéance.
- Planning : une réception SAV ouvre le ticket précis ; ticket absent signalé. Recette navigateur fictive réussie, ainsi que création et modification d’une tâche.
- Échéances : nom du client résolu par le projet du devis, puis par le lien Client du devis en repli. L’absence de client reste explicite. Route testée avec données fictives.
- Fournisseurs : colonne Sanitaire indépendante pour les commandes ; ventilation financière historique conservée. Les anciens tags invisibles restent préservés à la sauvegarde. L’option Airtable sera créée au premier cochage enregistré via le `typecast` déjà utilisé par l’API. Aucun fournisseur n’est coché automatiquement.

### ⏳ Mise en ligne autorisée et suite

1. Migration Winner additive : réalisée et vérifiée.
2. PR #142 publiée et fusionnée (`c4e01d1`), CI verte. Déploiement #42189909389 réussi : version `c4e01d19e2a1` et santé HTTP 200 vérifiées. Correctif complémentaire du menu tablette : la variable CSS des liens admin est explicitement activée pour les administrateurs. Contrôle de cette dernière version à compléter.
3. Faire la recette d’un nouvel import : ordre, sections, marques/fournisseurs, contenu et destination des bons. La fidélité de la lecture IA reste à vérifier sur un import réel autorisé.
4. Décider séparément de la reprise des anciens imports et BC : le même PDF est dédupliqué, un réimport identique ne répare pas les anciens enregistrements. Ne pas supprimer ni recréer de commandes signées sans plan validé.

**Premier lot déployé le 6 novembre 2026 et vérifié (`c4e01d1`). Compléments import/Pennylane/échéances : version `8533be0` déployée, santé HTTP 200 et version servie vérifiées. Livraison client confirmée : non.**


## 6 novembre 2026 · Compléments import et Pennylane · Codex / retours JMG

- Prix du document traité comme **vente HT**, sans coefficient ; prix d’achat facultatif distinct. Éco explicitement incluse ou ajoutée une seule fois. Contrôle identique dans l’écran et côté serveur ; ambiguïté bloquée avant création. Le calcul des panneaux ne remplace plus automatiquement l’éco lue.
- Recherche des projets par référence et nom client, insensible aux accents ; disponible en devis fournisseur et FINDIS.
- Animation dès le dépôt, temps écoulé réel, protection contre le double dépôt. Résultat fournisseur retrouvé après navigation. Animation également sur les imports Winner et FINDIS.
- Lecture locale des PDF textuels avant analyse ; repli au PDF pour les pages peu lisibles/scannées. Suppression des consultations de grille marge/forfait éco devenues inutiles. Résultats en mémoire dix minutes (8 fichiers maximum), appels simultanés du même fichier mutualisés ; échecs non mémorisés. Aucun gain chiffré promis sans mesure sur les documents réels.
- Descriptif technique complet relisible et modifiable avant création ; conservé dans la désignation. PDF annexe sans reprise des champs prix d’achat, marges ou notes internes, ordre Winner conservé. Téléchargement local disponible.
- Pennylane : ajout au devis via `POST /api/external/v2/quotes/{id}/appendices`, scope `quotes:all`. Vérification préalable de l’empreinte dans le nom du fichier, pagination et protection contre les reprises. Échec signalé sans recréer le devis ; bouton « Joindre le descriptif » pour réessayer. Aucun email automatique.
- Sources API officielles vérifiées : https://pennylane.readme.io/reference/postquoteappendices et https://pennylane.readme.io/reference/getquoteappendices (schémas OpenAPI inclus dans leurs versions `.md`).
- Validation : **687 tests complets réussis**, dont prix/éco aux coefficients 1/2/3, recalcul serveur, descriptif > 1000 caractères, annexe et reprise sans doublon, refus API explicite et recherche projet. Recette navigateur avec API fictive : attente visible, prix inclus/exclus, recherche sans résultat puis sélection. Trois pages d’annexe PDF fictive rendues et vérifiées.
- Limites : lecture IA réelle et autorisation effective de l’annexe avec le jeton Pennylane de production à confirmer lors de la recette métier. Aucun ancien montant recalculé, aucun ancien devis Pennylane modifié par ces tests. Le descriptif anciennement perdu à l’import ne peut pas être recréé sans sa source.


## 6 novembre 2026 · Échéances avant signature · Codex / retour JMG

- Cause confirmée par lecture des données du dossier signalé : deux devis non signés et six échéances importées à la date du devis, sans facture liée. L’ancien calcul retenait uniquement la date passée. Aucun enregistrement client modifié.
- Les échéances à facturer et les encaissements prévisionnels du plan de trésorerie exigent maintenant un devis au statut **Signé**. Les brouillons, devis présentés, en attente, refusés et liens manquants sont exclus. La route de création de facture depuis une échéance refuse également un devis non signé.
- Les factures déjà émises restent suivies indépendamment du statut commercial ; aucune suppression de pièce ou modification comptable.
- Validation complète après ces changements : **690 tests réussis, 0 échec, 0 ignoré**. Cas signés, non signés, lien absent, protection de la création et absence de doublon vérifiés avec données fictives. Recette navigateur : l’import en cours et son temps écoulé sont retrouvés après navigation.


## 6 novembre 2026 · Équipe, plaques de cuisson, commandes vides · Codex / retours JMG

- Solène n’existe plus dans les comptes actifs ; les listes figées de tâches, RDV, SAV, contacts BC et nouveaux apporteurs sont remplacées par une liste issue des comptes actifs. Les anciennes valeurs restent conservables sur leur fiche avec la mention « ancien ». Les tâches historiques restent visibles dans le groupe Anciens membres. Aucun calcul de rétrocession historique modifié.
- Une case Actif décochée est omise par Airtable : le chargeur la reconnaît désormais comme inactive. La liste d’équipe ne reprend pas les comptes du secours d’environnement. Les nouveaux BC utilisent le contact actif qui les crée, sans ancien prénom par défaut ; les suggestions Plaud ne réaffectent pas un membre absent.
- Nouvelle catégorie **Plaque de cuisson**, conservant l’ordre et la section Winner, avec un badge dans le détail et une colonne fournisseur distincte. Fournisseur explicite prioritaire ; sinon grille Plaque de cuisson uniquement, fournisseur à choisir si absent/ambigu. Aucun fournisseur coché arbitrairement. Les découpes de plan et meubles sous plaque ne changent pas de famille. L’option Airtable est créée au premier enregistrement avec typecast, comme Sanitaire.
- Suppression du forçage d’un bon de plan de travail vide à chaque signature. Les articles réels à prix nul restent conservés dans leurs BC.
- JMG a explicitement demandé la suppression des trois bons Le Maire vides, puis des bons vides des autres dossiers. Audit des **158 commandes** : **50 sans lignes**, dont **38 réellement vides supprimées** après relecture inchangée et sauvegarde locale ; **12 protégées** car AR ou état métier, donc non vides au sens opérationnel. La commande Cuisine Le Maire contenant les articles a été conservée et relue après suppression. Aucun autre dossier supprimé, aucune facture modifiée. Sauvegarde hors dépôt synchronisé : `~/Developer/9-58/Administration/Sauvegardes/tanguy-2026-11-06/commandes-vides-avant-suppression.json` (accès local privé).
- Validation : suite complète **693 tests réussis**, syntaxe et diff contrôlés ; cas membre actif/inactif, case absente, fournisseur plaques distinct, aucun repli électro, préservation des lignes et absence de BC forcé. Recette navigateur fictive : nouvelle tâche propose uniquement l’équipe active. Aucun nouveau devis signé en production pour les tests.
- Déploiement du lot précédent : https://github.com/958-JMG/tanguy-design/actions/runs/42193903681 réussi, version servie `8533be0f7173`. Dernier complément équipe/plaques : PR #144 fusionnée, déploiement [42195941962](https://github.com/958-JMG/tanguy-design/actions/runs/42195941962) réussi ; version applicative `91f0d1ae67fa` et santé HTTP 200 vérifiées le 06/11/2026. Livraison client confirmée : non.


### ✅ État vérifié avant retour Devis express — 6 novembre 2026

- Les trois lots sont en production : Winner/Kanban/SAV/Sanitaire (#142), prix/éco/recherche/attente/annexe Pennylane/échéances signées (#143), équipe active/plaques/fin des BC vides (#144). Version servie : `91f0d1ae67fa`.
- 38 commandes vides supprimées sur autorisation explicite, 120 restantes. Sauvegarde avant suppression et manifeste de vérification conservés localement hors Git. Aucune commande renseignée, facture ou AR supprimé.
- 693 tests passent dans la chaîne de livraison, contrôles locaux navigateur/PDF sur données fictives effectués. Recette métier réelle IA et annexe Pennylane restant à faire ; aucun gain de vitesse mesuré sur un PDF client réel annoncé.
- Les historiques de personnes, les anciens montants et les anciens imports ne sont pas réécrits. Fournisseurs des colonnes Sanitaire/Plaque de cuisson à renseigner selon le choix métier. Aucun envoi client.

### 🔧 Régression Devis express → ligne éco Pennylane — 6 novembre 2026

- Signalement JMG confirmé sur les données du dossier indiqué : le descriptif du nouveau brouillon contient les panneaux et leurs dimensions, mais le montant d’éco est absent. La passe précédente avait retiré le report initial du calcul ; le tableau seul ne suffisait plus à alimenter le devis.
- Report automatique rétabli quand le document n’indique pas déjà un montant d’éco, puis recalcul après modification des pièces. Un montant explicite ou saisi à la main reste prioritaire ; « Reporter » permet de revenir au calcul des pièces.
- Création bloquée pendant le calcul, en cas de données manquantes ou d’échec du calcul automatique. Une ancienne réponse ne peut plus écraser une nouvelle saisie. Tableau placé avant le descriptif et le bouton de création, état du report visible près du prix.
- Nomenclatures Novamobili/Metron et documents de panneaux relus avec le PDF visuel pour conserver les colonnes. Instruction renforcée : composants présents dans le descriptif également attendus dans les pièces éco, même sans prix par ligne. Une épaisseur explicitement inconnue reste à compléter.
- Validation : **702 tests réussis, 0 échec, 0 ignoré**. Parcours simulé panneaux → barème → report automatique → création Express → une seule ligne éco Pennylane, montant et total préservés pour éco incluse/exclue. Tests de réponses obsolètes, saisie prioritaire, dimensions absentes et panne réseau. Recette navigateur fictive : 4 tablettes donnent 2,88 € HT, 8 donnent 5,76 €, dimension effacée bloque la création ; inclusion inconnue reste à confirmer.
- Le PDF source du cas signalé n’a pas été retrouvé dans les fichiers locaux/hub consultés ; aucune lecture IA réelle rejouée et aucun montant historique copié dans le nouveau brouillon. Reprendre ce brouillon avec les pièces du PDF source lors de la recette métier, sans recréer un devis Pennylane déjà existant.
- Mise en ligne du correctif : PR #145 fusionnée, version `a943689220681464d37849670cbe243cba685d28`. Déploiement [42198183674](https://github.com/958-JMG/tanguy-design/actions/runs/42198183674) réussi après 702 tests ; santé HTTP 200 et `/login` servant `a94368922068` vérifiés le 06/11/2026 à 09:53 UTC. Recette métier du PDF source et reprise éventuelle du brouillon toujours à faire. Aucun envoi client.

### 🔧 CTA « Créer le devis client » — retour JMG du 6 novembre 2026

- Le bouton était désactivé tant que l’éco restait à confirmer ou son calcul incomplet : cliquer n’apportait aucune explication. Il reste maintenant accessible et, si les données sont incomplètes, affiche le motif près du prix et du CTA puis déplace le focus sur le champ concerné. Aucune création invalide n’est autorisée ; contrôle serveur conservé.
- Dans la fenêtre de création, un projet/client manquant et un échec serveur restent affichés. Fermeture et doubles clics neutralisés pendant la requête. Sur la fiche créée, l’action Pennylane devient visuellement prioritaire.
- **703 tests réussis**, syntaxe et diff contrôlés. Recette navigateur sur données fictives : clic avec éco non confirmée → focus sur son choix ; confirmation → modale ; projet manquant → message ; choix projet → devis créé et fiche ouverte ; bouton Pennylane → création simulée avec éco et annexe. Aucun devis client réel créé et aucun email envoyé.
- PR #147 fusionnée et déployée : workflow [42201217918](https://github.com/958-JMG/tanguy-design/actions/runs/42201217918) réussi ; version `6421c2ca56af` et santé HTTP 200 vérifiées le 06/11 à 10:18 UTC.

### 🔧 Analyse longue / « Failed to fetch » — 6 novembre 2026

- JMG constate un échec après plus de cinq minutes. Lecture de la configuration réelle : conteneur Tanguy `e5df4178-a619-43e3-8808-9009986bc837`, délai **300 secondes**, état ready. Ce plafond correspond à la durée signalée ; faute d’accès aux logs Cockpit, l’interruption précise de cette requête n’est pas prouvée. Le déploiement #147 a également remplacé l’instance vers 10:16 UTC.
- Délai de requête porté à **900 secondes dans le workflow**, avec vérification de sa valeur dans le smoke test. L’analyse fournisseur utilise le flux Anthropic, borné à **8 minutes** avec annulation réelle et sans les deux relances implicites du SDK ; les autres appels IA conservent leur comportement. Une réponse tronquée n’est ni acceptée ni mise en cache.
- Coupure réseau au départ ou pendant la lecture de la réponse : message compréhensible, PDF conservé uniquement dans la mémoire de l’onglet et bouton **Réessayer l’analyse**, sans création de devis ni relance automatique. Session expirée et erreur serveur sont distinguées.
- Validation : **711 tests réussis**, dont flux SSE avec le SDK installé contre un serveur local fictif, annulation au délai, erreur après keep-alive, coupure du corps, 504 et session expirée. Recette navigateur : coupure forcée puis reprise réussie avec le même fichier sans le sélectionner à nouveau. Aucun appel IA réel ni nouveau devis client de production.
- Documentation primaire consultée : [Scaleway, durée des requêtes](https://www.scaleway.com/en/docs/serverless-containers/reference-content/containers-limitations/) et [Anthropic, streaming et délais du SDK](https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/typescript). La correction vise l’interruption et la reprise ; aucun gain de vitesse mesuré sur le PDF client n’est annoncé.
- PR #148 fusionnée et déployée : version `4a3699772ee971a247abb19f3e668d92adbf4712`, workflow [42203103175](https://github.com/958-JMG/tanguy-design/actions/runs/42203103175) réussi après 711 tests et contrôle du délai. `/api/health` HTTP 200 et `/login` servant `4a3699772ee9` vérifiés le 06/11 à 10:35 UTC ; configuration Scaleway relue à 900 secondes, conteneur ready sur cette image. Rechargement puis nouveau dépôt du PDF proposés à JMG ; résultat métier du document client encore à confirmer. Aucun devis réel créé pendant les tests.

### ✅ Import Le Guennec confirmé / annexe Pennylane — retour suivant du 6 novembre 2026

- JMG confirme que le nouvel import fonctionne et signale le descriptif apparemment absent de Pennylane. Contrôle réel en lecture seule : le devis cockpit `EXP-2026-010` correspond au devis Pennylane `D-2026-11-27`. Son annexe descriptive était déjà jointe le 06/11 à 11:40 (Europe/Paris). PDF récupéré depuis la liste des annexes Pennylane : **deux pages, 67 repères, aucun repère manquant**, pages rendues et vérifiées. Aucune annexe recréée, aucun devis modifié ni email envoyé pendant ce contrôle.
- L’annexe est un document PDF distinct du PDF commercial. La documentation [Pennylane sur l’envoi des devis](https://help.pennylane.com/fr/articles/18740-envoyer-des-factures-et-des-devis) décrit sa présence en pièce jointe lors de l’envoi ; présence et sélection à vérifier dans la fenêtre d’envoi. L’envoi réel au client n’a pas été effectué ni validé ici.
- La fiche cockpit contrôle maintenant la présence de la **version actuelle** du descriptif via l’API Pennylane et affiche une confirmation persistante, une absence ou un échec de vérification. Après ajout manuel, le statut est relu ; les réponses obsolètes sont ignorées. Aucune écriture depuis ce contrôle. La mention « pas encore envoyé » est retirée du bandeau permanent, car le cockpit ne suit pas les envois manuels Pennylane.
- **716 tests réussis**, dont présence exacte, version modifiée, refus 403, pagination et absence d’écriture lors du contrôle. Recette navigateur fictive : présent, absent puis ajouté, panne explicitement signalée. PR #150 fusionnée et déployée : workflow [42205802593](https://github.com/958-JMG/tanguy-design/actions/runs/42205802593) réussi ; santé HTTP 200 et version servie `4ab791bf31b1` vérifiées le 06/11 à 11:52 Europe/Paris. L’annexe réelle est vérifiée indépendamment de la recette fictive ; sélection dans la fenêtre d’envoi et livraison au client non testées.

### 🔎 Éco HT / TTC dans l’import — demande JMG du 6 novembre 2026

- L’écart signalé sur le nouvel import Le Guennec est confirmé par JMG comme une confusion HT/TTC : 189,64 € HT correspondent à 227,57 € TTC à 20 %. Aucun montant client corrigé.
- La fenêtre Devis express affiche désormais le TTC juste à côté du champ éco HT, avec le taux sélectionné. Mise à jour sur saisie du montant, changement de TVA et report automatique depuis les pièces ; champ vide ou montant négatif affiche « — TTC ». Affichage uniquement, aucun double ajout ni modification du montant transmis.
- Syntaxe et diff vérifiés. Recette navigateur sur données fictives : 189,64 HT → 227,57 TTC à 20 %, 208,60 à 10 %, 200,07 à 5,5 % ; saisies vide/zéro/négative et report 2,88 HT → 3,46 TTC vérifiés. PR #152 fusionnée ; déploiement [42208145998](https://github.com/958-JMG/tanguy-design/actions/runs/42208145998) réussi après CI verte. Santé HTTP 200 et version servie `7cfce4728cfa` vérifiées le 06/11/2026 à 12:11 Europe/Paris. Recette client du nouvel affichage non encore confirmée.

## 9 novembre 2026 — Extension du SAV autonome (Codex)

Préparation autorisée par Jean Marc : rattachement au SAV Pilotage, corrections d’affichage mineures limitées à la CSS et vérifiées avant/après, revue humaine pour le métier, les droits, les données et toute modification importante. Chaque mise en ligne exige la suite du cockpit et le contrôle de l’image ainsi que du CSS réellement servis.

Les quotas restent fermés par choix de Jean Marc : aucun appel payant du SAV avant son accord sur l’enveloppe. Les essais utilisent des comptes et bases fictifs, sans fournisseur IA réel. Mise en ligne et recette du parc en cours ; cette note ne constitue pas une preuve de déploiement ou de livraison client. Aucun nouveau message client envoyé.

### Contrôle du SAV — complément du 9 novembre 2026

Seule la feuille CSS V3 devient lisible sans connexion pour prouver la mise en ligne d’une correction. Les pages, scripts métier et API restent authentifiés, vérifiés par requêtes HTTP dans la suite complète isolée : 717 tests verts. Déploiement de ce complément en cours.

## 9 novembre 2026 — SAV du parc vérifié (Codex)

Extension mise en service à la demande de Jean Marc. Image de production contrôlée : `1098a9a4f6cfb76d22aa565af4511a4142a010e1` ; service disponible, connexion SAV authentifiée vérifiée avec des requêtes invalides sans création de ticket.

Suite complète isolée verte ; pages /v3/ vérifiées sur 320, 390 et 1280 px. Défaut fictif reproduit puis corrigé par le moteur de correction, sans toucher à la production.

Le worker commun fonctionne sur le hub toutes les cinq minutes, indépendamment du Mac. Les petites corrections d’affichage CSS peuvent être publiées après reproduction, correction, suite verte et contrôle du fichier réellement servi ; une modification importante ou hors recette revient à Jean Marc. Les demandes, décisions et reprises sont conservées.

**Quotas fermés : aucune activation client, aucun appel IA payant.** Jean Marc doit fixer et valider le quota avant l’exécution autonome payante. Aucun mail client de test ; aucune livraison ou acceptation client déduite de cette recette technique. LCDP reste archivé et exclu.

Preuves privées : `Travaux/sav-parc-20261109/preuves` sur le Mac et `Donnees-privees/sav-parc-20261109/preuves` sur le hub. Ne pas recréer une tâche d’installation de ce raccordement ; prochaine décision éventuelle : validation d’un quota par client.



## Préparation sécurité du 12 novembre 2026 - Codex

OPTION DISTINCTE DE CONFINEMENT : connexions des comptes activés préservées ; aucun QR ni confirmation, création de compte ou reset 2FA.

Validation : tests locaux et fixtures ; voir le dossier de preuves livré. Aucun déploiement, envoi client, migration distante, rotation réelle ni changement d’accès de production. Les dépôts partagés sont préservés.

Suite : Validation explicite séparée requise. Les nouveaux accès et les téléphones perdus ne peuvent pas être récupérés durant le confinement. Aucun nouveau stockage ni service ; Airtable doit répondre pour une nouvelle connexion. Une vraie session pending créée par le serveur de la révision publiée est refusée sur les deux nouveaux serveurs, même avec le bon code. Ne pas combiner ce patch avec le candidat complet bloqué. Reprendre l’enrôlement uniquement avec une solution durable validée, jamais en revenant à la version vulnérable.
