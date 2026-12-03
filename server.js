const express = require('express');
const session = require('cookie-session');
const bcrypt = require('bcrypt');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
// fetch est natif depuis Node 18, requis Node 20+ (cf. package.json engines).
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { TRUST_PROXY } = require('./services/trust-proxy');
const pinoHttp = require('pino-http');
const { parseDevisPdf, parsePlaudTranscript } = require('./services/devis-parser');
const { FIELDS_WINNER, preparerLignesWinner, champsWinner, ordonnerLignes, enrichirLignesWinner } = require('./services/winner-lignes');
const { sonderConnecteurs } = require('./services/sonde-connecteurs');
const { parseArtisanDevisPdf } = require('./services/artisan-devis-parser');
const { generateFicheMission } = require('./services/fiche-mission-generator');
const { generateBcPdf } = require('./services/bc-pdf-generator');
const { enrichEcheancesAvecDates } = require('./services/echeances-helper');
const { parseFactureFournisseurPdf } = require('./services/facture-fournisseur-parser');
const { adresseFacturation } = require('./services/adresse-client');
const { contenuAnnexe, genererAnnexe } = require('./services/devis-annexe');
const { CHAMP_DETAIL, verifierDetail, verifierVersionCommerciale } = require('./services/devis-detail');
const { parseDevisFournisseurPdf } = require('./services/devis-fournisseur-parser');
const { routeCommandes: routeCommandesGrille, CANON_BC } = require('./services/fournisseur-grille');
const { buildBcTableau, dateEnvoiDepuisPose, modeleDepuisLignes, champsCommande, lignesSansCommande, prochainIndexBc, numeroBc } = require('./services/commande-bc');
const { buildPlanTresorerie, echeancesFacturees, mondayOf, addDays, toCsv } = require('./services/tresorerie-helper');
const { recapPaieMois, alertesVisitesMedicales, joursOuvres } = require('./services/rh-helper');
const { compteursEquipe: compteursCongesEquipe } = require('./services/conges-helper');
const { joursRetard, niveauRelanceSuggere, buildEmailRelance, buildEmailRelanceFournisseur, buildMailto } = require('./services/relances-helper');
const pennylane = require('./services/pennylane');
const { dateFr, jourMoisHeureFr, horodatageJournal } = require('./services/date-fr');
const { DEVIS_IMPORT_HASH_FIELD, computeImportHash, buildHashFilterFormula } = require('./services/devis-idempotency');
// Artefacts générés par une signature de devis (BC + tâches) — nettoyage à la
// coche quand un devis signé repasse à « Refusé » (dossier MORALES).
const { resumeGeneres, commandesGenereesPar, tachesGenereesPar, filtrerIdsAutorises, matchNumero, estAutoGenerePar } = require('./services/devis-generes-helper');
// Barème éco-contribution des tablettes et panneaux (à la dimension, pas au poids).
const eco2026 = require('./services/eco-contribution-2026');
// Descriptif commercial d'un devis (zones : marque, modèle, coloris, finitions) —
// partagé entre le bon de commande et les factures Pennylane.
const { lignesDevisTexte } = require('./services/description-devis-helper');
// Rétro-commission 5 % sur les devis artisans — règle UNIQUE (cf. le helper :
// s'applique à tous les devis, pas aux seuls artisans contractuels).
const { retroTotale } = require('./services/retro-artisans-helper');
// Devis client issu du Devis express (P-H4) : numérotation et construction.
const { numeroDevisExpress, construireDevisClient, referenceProjet } = require('./services/devis-express-helper');
// Devis express électroménager (projets FINDIS) : lecture et construction du devis.
const { lireProjetFindis } = require('./services/findis-parser');
const { nomFichier } = require('./services/nom-fichier');   // nom d'un fichier reçu, accents réparés
// Marge de chaque partie d'un projet (meubles, électroménager…) — fiche projet et Admin marges.
const { margeParParties } = require('./services/marge-parties');
// Règle unique de la marge globale (fiche projet ET Admin marges).
const { computeMarge } = require('./services/couts-helper');
const { normaliserArticles, construireDevisElectro } = require('./services/devis-electro');
const { buildRetroApporteurs, TAUX_RETRO } = require('./services/retro-apporteurs-helper');
const { canAccess, pickAllowedFields, splitAllowedFields } = require('./services/acl');
const logger = require('./services/logger');
const usersStore = require('./services/users-store');
const { membresActifs } = require('./services/equipe');
const equipeActive = async () => membresActifs(await usersStore.listUsers());
const s3Transfert = require('./services/s3-transfert');
const { nomFichier } = require('./services/nom-fichier');   // nom d'un fichier reçu, accents réparés : jamais le nom brut de multer en direct
const exportService = require('./services/export');   // export / réversibilité : ZIP des données Airtable, remis par lien signé
const totp = require('./services/totp');
// Lot B de la passe de sécurité du 18/10/2026 : le filet des routes async et du processus (services/filet.js).
const { securiserRoutes, gestionnaireErreurs, installerFilet } = require('./services/filet');

const app = express();
// Toute route async déclarée ci-dessous reçoit son filet : un rejet répond 500 (gestionnaireErreurs, en bas) au lieu de
// laisser la requête sans réponse et de tuer le processus (64 routes async sans try au 18/10). Et ce qui échappe encore
// (un setTimeout, un .then sans catch) est journalisé, le serveur continue.
securiserRoutes(app);
installerFilet(logger);
const PORT = process.env.PORT || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// RC Pro 2026 : logs PII (noms clients/artisans) en mode debug seulement.
// En prod : silencieux pour respecter la minimisation RGPD des logs.
function logPII(msg) {
  if (!IS_PROD) logger.info(msg);
}

// --- Session secret : refus de démarrer en prod sans secret robuste ---
const SESSION_SECRET_FALLBACK = 'dev-only-change-me';
if (IS_PROD) {
  const s = process.env.SESSION_SECRET || '';
  if (!s || s === SESSION_SECRET_FALLBACK || s.length < 32) {
    logger.error('❌ SESSION_SECRET manquant ou trop court (min 32 chars). En prod, génère avec: openssl rand -hex 32');
    process.exit(1);
  }
}

// --- Airtable config ---
const BASE_ID = process.env.AIRTABLE_BASE_ID || '';
const AT_KEY = process.env.AIRTABLE_KEY || '';

const TABLES = {
  clients:         { id: 'tbl2zmxpWWzbY1wT0', name: 'Clients' },
  projets:         { id: 'tbl9y74Gakhfwt6i1', name: 'Projets' },
  artisans:        { id: 'tblWxbLpwHNagDKfJ', name: 'Artisans' },
  fournisseurs:    { id: 'tblz1AZIKkn9VCbkR', name: 'Fournisseurs' },
  commandes:       { id: 'tblDynhnhLXb4Ibs2', name: 'Commandes' },
  taches:          { id: 'tblDwUHL16LBVMSaz', name: 'Tâches' },
  sav:             { id: 'tbl8ErWw6zhXLfCII', name: 'SAV' },
  'fiches-decouverte': { id: 'tblU5trwFCofUQcQY', name: 'Fiches découverte' },
  'rendez-vous':   { id: 'tbli7Rdwv7J3XY3dU', name: 'Rendez-vous' },
  'reunions-plaud':    { id: 'tblWYGr3ETRWxrE63', name: 'Réunions Plaud' },
  devis:           { id: 'tblWklGEKMiBStXCs', name: 'Devis' },
  'zones-devis':   { id: 'tbl6FmEIIR15NMsgZ', name: 'Zones devis' },
  'lignes-devis':  { id: 'tblCxDvzQAqBzpCx2', name: 'Lignes devis' },
  'echeances-devis': { id: 'tblML7D7MXeWnMcxy', name: 'Échéances devis' },
  stock:           { id: 'tblENw2eBplwUZ4nd', name: 'Stock' },
  'devis-artisans': { id: 'tblFxsJtEYpDOmQQj', name: 'Devis Artisans' },
  // Sprint v5 — Automatisation Virginie (2026-06)
  'factures-clients':      { id: 'tblUdblJl5bohxcTd', name: 'Factures clients' },
  'factures-fournisseurs': { id: 'tblhFunkaTOcDoROM', name: 'Factures fournisseurs' },
  salaries:                { id: 'tblm0VR0eriWBkvs4', name: 'Salariés' },
  absences:                { id: 'tbl89I9NcQ9Esb5jp', name: 'Absences' },
  'heures-salaries':       { id: 'tblLecQk6Hdf0rqLK', name: 'Heures salariés' },
  // Sprint v5.1 — Aide utilisateur éditable par les admins depuis le cockpit
  aide:                    { id: 'tblpOREwCKcKtKEef', name: 'Aide' },
  // Chantier Devis express (P-H1, 2026-06) — grille de référence éco-participation
  'eco-participation':     { id: 'tblJavUnoshZvdKIg', name: 'Éco-participation' },
  // Chantier Devis express (P-H3, 2026-06) — grille des coefficients de marge par fournisseur.
  // Table créée le 2026-06-25 (3 fournisseurs semés : GE/Novamobili/Metron, coefficient à renseigner par JMG).
  'marges-fournisseurs':   { id: 'tblnmUPDSSgyqqCJM', name: 'Marges fournisseurs' },
  // Chantier Coûts chantier & retenue (paquet 1, 2026-08). L'id RÉEL est imprimé
  // par scripts/setup-couts-chantier.js --apply → à coller ici (ou via env
  // COUTS_CHANTIER_TBL). Tant que non migré, l'endpoint projet renvoie couts:[]
  // (défensif) et la fiche projet fonctionne normalement.
  'couts-chantier':        { id: process.env.COUTS_CHANTIER_TBL || 'tbl7ktn7n4nrVMMtV', name: 'Coûts chantier' }
};
const COUTS_TBL_READY = TABLES['couts-chantier'].id.startsWith('tbl') && TABLES['couts-chantier'].id !== 'tblCOUTSCHANTIER_TODO';

// ── Harnais e2e (base de TEST isolée) ───────────────────────────────────────
// Les ids de tables sont EN DUR (ceux de la base de PROD). Une base dupliquée a
// de NOUVEAUX ids mais les MÊMES noms. Sous le flag E2E_RESOLVE_TABLES_BY_NAME=1,
// on remappe chaque TABLES[*].id par NOM depuis le schéma de la base courante,
// AVANT app.listen(). Aucun effet en prod (flag jamais posé côté container).
async function resolveTablesByNameIfE2E() {
  if (process.env.E2E_RESOLVE_TABLES_BY_NAME !== '1') return;
  if (!BASE_ID || !AT_KEY) { logger.warn('[e2e] resolve tables: BASE_ID/AT_KEY manquants'); return; }
  const r = await fetch(`https://api.airtable.com/v0/meta/bases/${BASE_ID}/tables`, {
    headers: { Authorization: `Bearer ${AT_KEY}` },
  });
  if (!r.ok) { logger.warn(`[e2e] resolve tables: schéma ${r.status}`); return; }
  const schema = await r.json();
  const byName = new Map((schema.tables || []).map(t => [t.name, t.id]));
  let remapped = 0, missing = [];
  for (const key of Object.keys(TABLES)) {
    const id = byName.get(TABLES[key].name);
    if (id) { if (id !== TABLES[key].id) remapped++; TABLES[key].id = id; }
    else missing.push(TABLES[key].name);
  }
  logger.info(`[e2e] tables résolues par nom sur ${BASE_ID} : ${remapped} remappée(s)${missing.length ? ', absentes: ' + missing.join(', ') : ''}`);
}

// Field IDs attachments des tables v5 (upload direct, cf. DA_FIELDS)
const FF_FIELDS = { pdf: 'fldcYOyaxcOsG80lp' }; // Factures fournisseurs → PDF

// Field IDs des champs attachments de Devis Artisans (upload direct)
const DA_FIELDS = {
  pdfOriginal: 'fld92F9VmHpKSWSzE',
  ficheMission: 'fld78s6hfTTexIjUC'
};

// Field IDs des zones attachments de Projets.
// 2026-04-28 : rename "Plans devis"→"Plan 3D", "Plans techniques"→"Plan technique", + ajout "Images".
// Les fieldIds restent stables au rename. "Images" est résolu dynamiquement (créé par setup-projet-fields-v2.js).
const PROJET_ATTACHMENT_FIELDS = {
  'Plan 3D':           'fldtX14UbA5j6UIwo', // ex "Plans devis"
  'Plan technique':    'fldatdZKmLEiVqfBY', // ex "Plans techniques"
  'Images':            null,                // résolu via Airtable Meta API au premier upload
  'Documents projet':  'fldT3Cg2oKTnNq0XT',
};

// Cache lazy des fieldIds résolus dynamiquement (pour les champs créés post-déploiement).
const fieldIdCache = {};
async function resolveProjetFieldId(name) {
  const hardcoded = PROJET_ATTACHMENT_FIELDS[name];
  if (hardcoded) return hardcoded;
  if (fieldIdCache[name]) return fieldIdCache[name];
  if (!(name in PROJET_ATTACHMENT_FIELDS)) {
    throw new Error(`Champ "${name}" inconnu (attendus : ${Object.keys(PROJET_ATTACHMENT_FIELDS).join(', ')})`);
  }
  // Lookup via Meta API
  const r = await fetch(`https://api.airtable.com/v0/meta/bases/${BASE_ID}/tables`, {
    headers: { Authorization: `Bearer ${AT_KEY}` }
  });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error(`Lookup field "${name}" failed: ${e.error?.message || r.status}`);
  }
  const data = await r.json();
  const projetsTable = data.tables.find(t => t.id === TABLES.projets.id);
  const field = projetsTable?.fields.find(f => f.name === name);
  if (!field) throw new Error(`Champ "${name}" introuvable sur la table Projets — lance scripts/setup-projet-fields-v2.js`);
  fieldIdCache[name] = field.id;
  return field.id;
}

// --- Users ---
function parseUsers(str) {
  const map = {};
  if (!str) return map;
  for (const part of str.split(',')) {
    const idx = part.indexOf(':');
    if (idx === -1) continue;
    const login = part.slice(0, idx).trim();
    const hash = part.slice(idx + 1).trim();
    if (login && hash) map[login] = hash;
  }
  return map;
}
let USERS_RAW = process.env.USERS_HASHES || '';
if (process.env.USERS_HASHES_B64) {
  try { USERS_RAW = Buffer.from(process.env.USERS_HASHES_B64, 'base64').toString('utf8'); }
  catch (e) { logger.error('USERS_HASHES_B64 decode failed:', e.message); }
}
const USERS = parseUsers(USERS_RAW);

// --- Rôles (admin = accès menu Admin / Marges / Stock) ---
// Override via env ADMIN_LOGINS="virginie,sebastien" (CSV, lowercase)
const ADMIN_LOGINS = new Set(
  (process.env.ADMIN_LOGINS || 'virginie')
    .split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
);

// Sprint v3.24 — Vrais emails users pour le SAV (vs login@tanguydesign.local fake)
// Format env var USERS_EMAILS="virginie:virginie@tanguydesign.com,solene:solene@..."
// JMG TODO : à terme, admin UI permettra à Virginie d'éditer les emails depuis le
// cockpit sans toucher aux env vars Scaleway (créer table Airtable "Users" + CRUD).
const USERS_EMAILS = (() => {
  const map = {};
  const raw = process.env.USERS_EMAILS || '';
  for (const part of raw.split(',')) {
    const [login, email] = part.split(':').map(s => s.trim());
    if (login && email) map[login.toLowerCase()] = email;
  }
  return map;
})();
function getUserEmail(login) {
  if (!login) return '';
  const lo = String(login).toLowerCase();
  return USERS_EMAILS[lo] || `${lo}@tanguydesign.local`;
}

// --- Middleware ---
// Cloudflare en amont (Proxied), puis Scaleway en PLUSIEURS sauts internes : « 2 » s'arrêtait sur un équilibreur interne
// (mesuré en prod sur memory-958 le 18/10/2026). Les sauts crus sont des plages — Scaleway et Cloudflare —, voir
// services/trust-proxy.js (lot D) : req.ip est l'adresse que Cloudflare a vue, et req.secure vaut pour les cookies.
app.set('trust proxy', TRUST_PROXY);

// L'IP du visiteur est celle qu'établit trust proxy : plus CF-Connecting-IP ni X-Real-IP, des en-têtes que l'appelant pouvait
// écrire lui-même en joignant l'adresse Scaleway sans passer par Cloudflare (les limiteurs se contournaient en les changeant).
function clientIp(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

// pino-http : 1 log JSON par requête (id, méthode, url, status, durée).
// Niveau adaptatif : info pour 2xx/3xx, warn pour 4xx, error pour 5xx.
// Headers sensibles redactés (cf. services/logger.js).
app.use(pinoHttp({
  logger,
  customLogLevel: (req, res, err) => {
    if (err || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
  customSuccessMessage: (req, res) => `${req.method} ${req.url} → ${res.statusCode}`,
  customErrorMessage: (req, res, err) => `${req.method} ${req.url} → ${res.statusCode} ${err?.message || ''}`,
  serializers: {
    req: (req) => ({ id: req.id, method: req.method, url: req.url, ip: clientIp(req) }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
}));

// Helmet : headers de sécurité standards (HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy…)
// CSP : Sprint 0.7 — script-src n'a plus besoin de 'unsafe-inline' (JS externe dans /assets/js/main.js).
// script-src-attr garde 'unsafe-inline' tant que les onclick="..." inline persistent dans index.html.
// style-src garde 'unsafe-inline' pour les style="..." inline encore présents.
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      'default-src': ["'self'"],
      'script-src': ["'self'"],
      'script-src-attr': ["'unsafe-inline'"],
      'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      'font-src': ["'self'", 'https://fonts.gstatic.com', 'data:'],
      'img-src': ["'self'", 'data:', 'blob:', 'https:'],
      'connect-src': ["'self'", 'https://api.airtable.com', 'https://content.airtable.com', 'https://dl.airtable.com', 'https://v5.airtableusercontent.com'],
      'frame-ancestors': ["'none'"],
      'form-action': ["'self'"],
      'base-uri': ["'self'"],
      'object-src': ["'none'"],
    },
  },
  crossOriginEmbedderPolicy: false, // pas d'embed cross-origin complexe
  strictTransportSecurity: IS_PROD ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
  // Sprint 4 P2 : Permissions-Policy explicite (camera/mic/géoloc bloqués — cockpit n'en a pas besoin)
  permittedCrossDomainPolicies: { permittedPolicies: 'none' },
}));

// Permissions-Policy header (helmet ne le set pas par défaut)
app.use((req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), accelerometer=()');
  next();
});

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

app.use(session({
  name: 'tanguy.sid',
  keys: [process.env.SESSION_SECRET || SESSION_SECRET_FALLBACK],
  httpOnly: true,
  // RC Pro 2026 : sameSite='strict' (vs 'lax') bloque les CSRF cross-site, y compris navigations top-level.
  // Trade-off UX : un user qui clique sur un lien externe vers tanguydesign.958.fr en étant déjà loggué
  // verra une page non-authentifiée (cookie pas envoyé sur la 1re requête). Acceptable ici (cockpit interne).
  sameSite: 'strict',
  secure: IS_PROD, // HTTPS only en prod
  maxAge: 1000 * 60 * 60 * 24 * 90 // 90 j : app installée sur l'écran d'accueil, plus de reconnexion permanente
}));

// App iPhone (PWA) : manifest + icônes servis à la racine, PUBLICS (iOS les récupère sans session).
app.get('/manifest.webmanifest', (req, res) => { res.type('application/manifest+json'); res.sendFile(path.join(__dirname, 'public', 'manifest.webmanifest')); });
app.get('/apple-touch-icon.png', (req, res) => res.sendFile(path.join(__dirname, 'public', 'img', 'apple-touch-icon.png')));
app.get('/apple-touch-icon-precomposed.png', (req, res) => res.sendFile(path.join(__dirname, 'public', 'img', 'apple-touch-icon.png')));
app.get('/icon-192.png', (req, res) => res.sendFile(path.join(__dirname, 'public', 'img', 'icon-192.png')));
app.get('/icon-512.png', (req, res) => res.sendFile(path.join(__dirname, 'public', 'img', 'icon-512.png')));

function requireAuth(req, res, next) {
  if (req.session && req.session.user) return next();
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'not authenticated' });
  return res.redirect('/login');
}

// Source de vérité du rôle admin : la case « Admin » de la fiche utilisateur
// (Airtable « Users cockpit »). ADMIN_LOGINS reste un filet de sécurité (break-glass)
// pour ne jamais verrouiller virginie/jmg même si Airtable est indisponible.
// Cache usersStore (TTL 60s, invalidé à chaque écriture) → cocher/décocher la case
// prend effet quasi immédiatement, sans reconnexion.
async function isAdminLogin(login) {
  if (!login) return false;
  if (ADMIN_LOGINS.has(login)) return true;
  try { return await usersStore.isAdmin(login); } catch { return false; }
}

// RC Pro 2026 : refuse l'accès si l'utilisateur n'est pas admin (Stock, Marges, Gestion…).
// Le menu Admin frontend était masqué via window.ME_ADMIN mais l'API restait ouverte
// à tout user authentifié (bypass trivial via curl). Ajout d'un check serveur.
function requireAdmin(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.status(401).json({ error: 'not authenticated' });
  }
  isAdminLogin(req.session.user).then(ok => {
    if (!ok) return res.status(403).json({ error: 'admin only' });
    next();
  }).catch(() => res.status(500).json({ error: 'auth check failed' }));
}

// Vitrine publique et gestion réservée aux administrateurs du cockpit.
app.use(require('./services/site-vitrine').createVitrine({requireAuth,requireAdmin}));

// === Rôle POSEUR (accès terrain restreint) ========================================
// Un poseur se connecte comme les autres (identifiant + TOTP) mais n'a accès QU'À
// l'espace /poseur et ses endpoints /api/poseur/* : documents des chantiers + ajout
// de photos. Tout le reste de l'API lui est refusé côté SERVEUR (pas seulement l'UI).
// Un admin n'est jamais restreint (peut prévisualiser l'espace poseur).
async function isRestrictedPoseur(req) {
  const login = req.session?.user;
  if (!login || ADMIN_LOGINS.has(login)) return false;
  try {
    const u = await usersStore.findUser(login);
    return !!(u && u.poseur && !u.admin && u.actif !== false);
  } catch { return false; }
}
// Endpoints /api/poseur/* : accessibles aux poseurs ET aux admins (aperçu).
function requirePoseur(req, res, next) {
  const login = req.session?.user;
  if (!login) return res.status(401).json({ error: 'not authenticated' });
  isAdminLogin(login).then(admin => {
    if (admin) return next();
    return usersStore.findUser(login)
      .then(u => (u && u.poseur && u.actif !== false) ? next() : res.status(403).json({ error: 'réservé aux poseurs' }));
  }).catch(() => res.status(403).json({ error: 'réservé aux poseurs' }));
}
// Verrou global : un poseur restreint ne peut toucher QUE /api/me, /api/logout, /api/poseur/*.
app.use('/api', async (req, res, next) => {
  if (!(await isRestrictedPoseur(req))) return next();
  const p = req.path; // relatif au mount '/api'
  if (p === '/me' || p === '/logout' || p === '/poseur' || p.startsWith('/poseur/')) return next();
  return res.status(403).json({ error: 'Accès réservé — espace poseur' });
});

// ACL complète /api/data/:table : cf. services/acl.js (Sprint 0.7).
// Mapping (table × verb × role) + whitelist des champs modifiables par table.
// Remplace l'ancien requireAdminIfRestrictedTable qui ne protégeait que `stock`.
async function userRole(req) {
  return (await isAdminLogin(req.session?.user)) ? 'admin' : '*';
}
async function requireTableAccess(req, res, verb) {
  const tableKey = req.params.table;
  const t = TABLES[tableKey];
  if (!t) { res.status(404).json({ error: 'unknown table' }); return null; }
  const role = await userRole(req);
  if (!canAccess(role, tableKey, verb)) {
    logger.warn({ user: req.session?.user, role, table: tableKey, verb }, 'ACL refus');
    res.status(role === 'admin' ? 405 : 403).json({ error: role === 'admin' ? `${verb} non autorisé sur ${tableKey}` : 'admin requis' });
    return null;
  }
  return t;
}

// ────────────────────────────────────────────────────────────────────────────────
// withKeepAlive — wrapper pour les routes qui appellent Claude (PDF parsing, Plaud)
// ────────────────────────────────────────────────────────────────────────────────
// Cloudflare timeout = 100s sans byte reçu de l'origine. Sonnet 4.5 + vision PDF
// peut prendre 60-120s → CF coupe avec HTTP 524 alors que le backend est encore
// en train d'attendre Anthropic.
//
// Solution : envoyer 1 byte (un espace, compatible JSON.parse côté client) toutes
// les 20s pour que CF reset son timer "no data received". Le client final reçoit
// du whitespace au début + le JSON à la fin → JSON.parse gère bien.
//
// Compromise : si l'origine échoue APRÈS le 1er byte envoyé, on ne peut plus
// retourner un status 4xx/5xx → le response sera 200 avec {error: ...}. Le
// frontend doit donc check à la fois r.ok ET d.error (déjà mis à jour).
async function withKeepAlive(req, res, handler) {
  // Disable buffering pour qu'Express envoie chaque write au client immédiatement
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Accel-Buffering', 'no'); // nginx & équivalent
  res.write(' '); // flush initial → CF voit le 1er byte
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  let keepAlive = setInterval(() => {
    try { res.write(' '); } catch (_) {}
  }, 20000); // toutes les 20s (< 100s CF timeout)

  try {
    const result = await handler();
    clearInterval(keepAlive);
    keepAlive = null;
    res.end(JSON.stringify(result));
  } catch (e) {
    if (keepAlive) clearInterval(keepAlive);
    logger.error('[withKeepAlive] error:', e.message);
    // headers déjà envoyés → on ne peut plus changer le status, on retourne JSON {error}
    try {
      res.end(JSON.stringify({ error: e.message || 'erreur serveur' }));
    } catch (_) {
      // socket peut-être fermé, abandonner silencieusement
    }
  }
}

// Clé des limiteurs : celle par défaut d'express-rate-limit, req.ip (établie par trust proxy ci-dessus, IPv6 regroupés en /56).

// Rate-limit global API (protection contre DoS basique) : 300 req/min par IP client
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Trop de requêtes, réessayez dans 1 minute' },
});
app.use('/api/', apiLimiter);

// Rate-limit strict sur login : 10 tentatives par IP par 15 min (bruteforce protection)
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Trop de tentatives de connexion. Réessayez dans 15 minutes.' },
  skipSuccessfulRequests: true, // ne compte pas les logins réussis
});

// Sprint 4 — Account lockout par login (en plus du rate-limit par IP).
// Un attaquant pivotant sur plusieurs IPs ne peut plus brute-forcer un compte donné.
// 5 échecs consécutifs → lock 15 min pour ce login (toute IP confondue).
const ACCOUNT_LOCK_MAX_FAILS = 5;
const ACCOUNT_LOCK_DURATION_MS = 15 * 60 * 1000;
const accountLockout = new Map(); // login.toLowerCase() → { fails, lockedUntil }
function accountIsLocked(login) {
  const entry = accountLockout.get(login);
  if (!entry) return false;
  if (entry.lockedUntil && Date.now() < entry.lockedUntil) return true;
  if (entry.lockedUntil && Date.now() >= entry.lockedUntil) accountLockout.delete(login);
  return false;
}
function accountRegisterFail(login) {
  const entry = accountLockout.get(login) || { fails: 0, lockedUntil: 0 };
  entry.fails++;
  if (entry.fails >= ACCOUNT_LOCK_MAX_FAILS) {
    entry.lockedUntil = Date.now() + ACCOUNT_LOCK_DURATION_MS;
    logger.warn({ login, fails: entry.fails }, 'account locked after consecutive fails');
  }
  accountLockout.set(login, entry);
}
function accountRegisterSuccess(login) {
  accountLockout.delete(login);
}

// Multer pour upload PDF (stockage mémoire, 15MB max)
// Note : fileFilter ne voit que le mimetype déclaré (manipulable). La validation
// magic bytes "%PDF-" est faite après l'upload côté route, avant l'appel Claude.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf') cb(null, true);
    else cb(new Error('Seuls les fichiers PDF sont acceptés'));
  }
});

// Upload d'images (photos chantier des poseurs). iPhone : JPEG / HEIC / PNG.
const uploadImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/^image\//.test(file.mimetype || '')) cb(null, true);
    else cb(new Error('Seules les images sont acceptées'));
  }
});

// Vérifie les 4 premiers bytes du buffer pour confirmer signature PDF (Sprint 4 P1-6).
// Empêche un upload non-PDF étiqueté avec un mimetype manipulé.
function validatePdfMagicBytes(buffer) {
  if (!buffer || buffer.length < 4) return false;
  // PDF commence par %PDF-
  return buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46;
}

// --- Airtable helpers ---
async function atFetchAll(tableId, params = '') {
  if (!BASE_ID || !AT_KEY) throw new Error('Airtable not configured');
  let records = [], offset = null;
  do {
    const q = new URLSearchParams(params);
    q.set('pageSize', '100');
    if (offset) q.set('offset', offset);
    const url = `https://api.airtable.com/v0/${BASE_ID}/${tableId}?${q.toString()}`;
    const r = await fetch(url, { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error?.message || `HTTP ${r.status}`); }
    const d = await r.json();
    records = records.concat(d.records || []);
    offset = d.offset || null;
  } while (offset);
  return records;
}

async function atFetchFiltered(tableId, filterFormula) {
  const q = new URLSearchParams();
  q.set('filterByFormula', filterFormula);
  return atFetchAll(tableId, q.toString());
}

// Récupère des records par leurs IDs (chunké par 50 pour respecter la limite URL Airtable).
// Évite les atFetchAll() complets quand on connait déjà les IDs (typiquement depuis un linked field).
async function atFetchByIds(tableId, ids) {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const chunks = [];
  for (let i = 0; i < ids.length; i += 50) chunks.push(ids.slice(i, i + 50));
  const results = await Promise.all(chunks.map(c => {
    const formula = `OR(${c.map(id => `RECORD_ID()='${id}'`).join(',')})`;
    return atFetchFiltered(tableId, formula);
  }));
  return results.flat();
}

async function atCreate(tableId, fields) {
  const r = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${tableId}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${AT_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields, typecast: true })
  });
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error?.message || `HTTP ${r.status}`); }
  return r.json();
}

async function atCreateBatch(tableId, recordsArray) {
  const results = [];
  for (let i = 0; i < recordsArray.length; i += 10) {
    const batch = recordsArray.slice(i, i + 10);
    const r = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${tableId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${AT_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ records: batch.map(fields => ({ fields })), typecast: true })
    });
    if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error?.message || `HTTP ${r.status}`); }
    const d = await r.json();
    results.push(...(d.records || []));
  }
  return results;
}

async function atPatch(tableId, recordId, fields) {
  const r = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${tableId}/${recordId}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${AT_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields, typecast: true })
  });
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error?.message || `HTTP ${r.status}`); }
  return r.json();
}

// PATCH tolérant aux champs pas encore migrés : si Airtable refuse un champ
// inconnu (« Unknown field name: "X" »), on retire ce champ et on retente. Sert
// à déployer du code qui écrit un nouveau champ AVANT que la migration schéma
// ne soit passée : l'enregistrement réussit sur les champs connus au lieu de
// tout faire échouer. Retourne aussi la liste des champs ignorés.
async function atPatchTolerant(tableId, recordId, fields) {
  let restants = { ...fields };
  const ignores = [];
  for (let i = 0; i <= Object.keys(fields).length; i++) {
    try {
      const rec = await atPatch(tableId, recordId, restants);
      return { rec, ignores };
    } catch (e) {
      const m = /Unknown field name:\s*"([^"]+)"/i.exec(e.message || '');
      if (!m || !(m[1] in restants)) throw e;
      delete restants[m[1]];
      ignores.push(m[1]);
    }
  }
  // Tous les champs étaient inconnus : dernier essai à vide lèvera l'erreur réelle.
  const rec = await atPatch(tableId, recordId, restants);
  return { rec, ignores };
}

async function atDelete(tableId, recordId) {
  const r = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${tableId}/${recordId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${AT_KEY}` }
  });
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error?.message || `HTTP ${r.status}`); }
  return r.json();
}

/**
 * Upload un fichier dans un champ attachment Airtable (endpoint content API).
 * Limite 5 MB par fichier. Retourne le JSON de la réponse Airtable.
 */
async function atUploadAttachment(recordId, fieldId, buffer, filename, contentType = 'application/pdf') {
  if (buffer.length > 5 * 1024 * 1024) throw new Error(`Fichier trop gros (${buffer.length} bytes, max 5 MB)`);
  const url = `https://content.airtable.com/v0/${BASE_ID}/${recordId}/${fieldId}/uploadAttachment`;
  const r = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${AT_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ contentType, filename, file: buffer.toString('base64') })
  });
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(`upload attachment: ${e.error?.message || r.status}`); }
  return r.json();
}

// --- Health ---
// Endpoint minimal : pas d'info sensible (users_count, table IDs) pour ne rien révéler aux scans externes.
app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'tanguy-design', ts: new Date().toISOString() });
});

// Santé des CONNECTEURS (au-delà de /api/health qui ne voit que le conteneur).
// Chaque connecteur (Airtable, IA, Pennylane, Object Storage) est exercé pour de vrai ;
// 200 = tout vert, 503 = au moins un rouge avec la cause. Public (pas de requireAuth) :
// lu par la revue du dimanche du hub ; ne renvoie aucun secret ni donnée client.
app.get('/health/connecteurs', async (_req, res) => {
  try {
    const bilan = await sonderConnecteurs();
    res.status(bilan.global === 'rouge' ? 503 : 200).json(bilan);
  } catch (e) {
    res.status(503).json({ global: 'rouge', error: e.message });
  }
});

// --- Admin : tableau marges par projet (Sprint 5, aligné sur la fiche le 14/10/2026) ---
// MÊME règle que la marge de la fiche projet (services/couts-helper.js computeMarge) :
//   CA HT = devis SIGNÉS (Total HT final), à défaut le budget prévisionnel ;
//   fournisseurs = montants confirmés par les AR (« 0 strict » validé par JMG) ;
//   + rétro 5 % artisans − coûts chantier « sur marge » − retenue abandonnée.
// Avant, cet écran prenait le budget prévi, le « Montant HT » des commandes (un prix
// de VENTE estimé) et retranchait les devis artisans (que le client paie) : deux
// marges différentes pour le même chantier.
app.get('/api/admin/marges', requireAuth, async (req, res) => {
  if (!ADMIN_LOGINS.has(req.session?.user)) return res.status(403).json({ error: 'admin requis' });
  try {
    const [projets, commandes, devisArtisans, clients, devis, couts] = await Promise.all([
      atFetchAll(TABLES.projets.id),
      atFetchAll(TABLES.commandes.id),
      atFetchAll(TABLES['devis-artisans'].id),
      atFetchAll(TABLES.clients.id),
      atFetchAll(TABLES.devis.id),
      COUTS_TBL_READY ? atFetchAll(TABLES['couts-chantier'].id).catch(e => { logger.warn({ err: e.message }, '[admin/marges] coûts chantier KO'); return []; }) : [],
    ]);
    const clientById = new Map(clients.map(c => [c.id, c]));

    const rows = projets.map(p => {
      const f = p.fields || {};
      const projetCmds = commandes.filter(c => (c.fields?.Projet || []).includes(p.id));
      const projetDA = devisArtisans.filter(d => (d.fields?.Projet || []).includes(p.id));
      const signes = devis.filter(d => (d.fields?.Projet || []).includes(p.id) && d.fields?.Statut === 'Signé');
      const caReel = signes.reduce((s, d) => s + (Number(d.fields?.['Total HT final']) || 0), 0);
      const caEstReel = signes.length > 0 && caReel > 0;
      const caHT = caEstReel ? caReel : (Number(f['Budget HT']) || 0);
      const coutFourn = projetCmds.reduce((s, c) => s + (Number(c.fields?.['Montant AR']) || 0), 0);
      const coutFournEstime = projetCmds.reduce((s, c) => s + (Number(c.fields?.['Montant HT']) || 0), 0);
      const arManquants = projetCmds.filter(c => !(Number(c.fields?.['Montant AR']) > 0)).length;
      const retro = retroTotale(projetDA).total;
      const coutsProjet = couts
        .filter(c => (c.fields?.Projets || []).includes(p.id))
        .map(c => ({ montant: c.fields?.['Montant HT'], imputation: c.fields?.['Payé par'] }));
      const m = computeMarge({
        caHT, coutFourn, retro, couts: coutsProjet,
        retenue: { montant: f['Retenue montant'], statut: f['Retenue statut'] },
      });
      const clientNom = clientById.get((f.Client || [])[0])?.fields?.Nom || '?';
      return {
        id: p.id,
        reference: f.Référence,
        client: clientNom,
        phase: f['Phase commerciale'] || f.Statut,
        chantier: f['Statut chantier'] || '',
        caHT, caEstReel, coutFourn, coutFournEstime, arManquants, retro,
        coutsSurMarge: m.coutsSurMarge, retenuePerte: m.retenuePerte,
        margeAbs: m.margeAbs, margePct: m.margePct,
      };
    });
    res.json({ ok: true, rows });
  } catch (e) {
    logger.error({ err: e.message }, '[admin/marges] error');
    res.status(500).json({ error: e.message });
  }
});

// --- Admin : rétrocessions apporteurs d'affaires (rétro 3 %) ---
// Pour chaque apporteur (champ singleSelect "Apporteur" sur Clients) : nb de dossiers
// SIGNÉS apportés, CA HT apporté (Σ Budget HT des projets signés), rétro 3 % = 3 % du CA HT.
// Périmètre : projets Phase commerciale === 'Signé' uniquement (cf. retro-apporteurs-helper).
// Défensif : si le champ "Apporteur" n'existe pas encore (script schéma non exécuté),
// aucun client n'a d'apporteur → rows vide, pas d'erreur.
app.get('/api/retro-apporteurs', requireAuth, requireAdmin, async (req, res) => {
  try {
    const [projets, clients] = await Promise.all([
      atFetchAll(TABLES.projets.id),
      atFetchAll(TABLES.clients.id),
    ]);
    const clientsNorm = clients.map(c => ({ id: c.id, Apporteur: c.fields?.['Apporteur'] }));
    const projetsNorm = projets.map(p => ({
      clientIds: p.fields?.Client || [],
      budgetHT: p.fields?.['Budget HT'] || 0,
      phase: p.fields?.['Phase commerciale'] || p.fields?.Statut || '',
    }));
    const { rows, totaux } = buildRetroApporteurs({ clients: clientsNorm, projets: projetsNorm });
    res.json({ ok: true, taux: TAUX_RETRO, rows, totaux });
  } catch (e) {
    logger.error({ err: e.message }, '[retro-apporteurs] error');
    res.status(500).json({ error: e.message });
  }
});

// --- Admin : IA suggestions cockpit (Sprint 4 P2) ---
// Analyse l'état du cockpit (projets en cours, alertes, marges, blockages) et demande à
// Claude (niveau « standard » de services/ai.js) une synthèse + 5 suggestions actionnables. Admin only.
// (Grand nettoyage 2026-06-07 : requireAdmin était redéfini ici à l'identique —
// doublon supprimé, on utilise la définition RC Pro 2026 plus haut.)
// --- Export / réversibilité : le cockpit produit un ZIP complet de ses données ---
// À côté de l'Aide (réservé aux admins). Le ZIP (toutes les tables Airtable en
// JSON+CSV + kit de réversibilité) est déposé en S3 et remis par un lien SIGNÉ
// valable 24 h, tracé (sidecar JSON) et révocable. Les secrets (Hash bcrypt,
// TOTP secret…) sont retirés. Le code source n'y est jamais (cf services/export.js).
app.post('/api/export', requireAuth, requireAdmin, async (req, res) => {
  if (!s3Transfert.isConfigured()) return res.status(503).json({ error: 'stockage S3 non configuré (S3_TRANSFERT_BUCKET / clés)' });
  await withKeepAlive(req, res, async () => {
    const out = await exportService.createExport({ cabinet: 'Tanguy Design' });
    logger.info({ token: out.token, ...out.stats }, '[export] créé');
    return { ok: true, ...out };
  });
});
app.get('/api/export', requireAuth, requireAdmin, async (_req, res) => {
  try { res.json({ ok: true, exports: await exportService.listExports() }); }
  catch (e) { res.status(502).json({ error: e.message }); }
});
app.get('/export/:token/telecharger', requireAuth, requireAdmin, async (req, res) => {
  try {
    const r = await exportService.getForDownload(req.params.token);
    if (r.missing) return res.status(404).send("Lien d'export inconnu.");
    if (r.gone) return res.status(410).send("Ce lien d'export a expiré ou a été révoqué. Relancez un export depuis l'écran Aide.");
    res.set('Content-Type', 'application/zip');
    res.set('Content-Disposition', `attachment; filename="${r.filename}"`);
    res.set('Content-Length', String(r.buffer.length));
    res.end(r.buffer);
  } catch (e) { logger.error({ err: e.message }, '[export] download KO'); res.status(502).send('Erreur : ' + e.message); }
});
app.post('/api/export/:token/revoquer', requireAuth, requireAdmin, async (req, res) => {
  try { await exportService.revoke(req.params.token); res.json({ ok: true }); }
  catch (e) { res.status(502).json({ error: e.message }); }
});

app.get('/api/admin/ai-suggestions', requireAuth, requireAdmin, async (req, res) => {
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: 'ANTHROPIC_API_KEY non configurée' });
  await withKeepAlive(req, res, async () => {
    // 1. Snapshot état cockpit
    const [clients, projets, taches, commandes] = await Promise.all([
      atFetchAll(TABLES.clients.id),
      atFetchAll(TABLES.projets.id),
      atFetchAll(TABLES.taches.id),
      atFetchAll(TABLES.commandes.id),
    ]);
    const now = new Date();
    const aujourdhui = now.toISOString().slice(0, 10);

    const projetsEnCours = projets.filter(p => {
      const c = p.fields['Statut chantier'];
      return c && c !== 'Archivé' && c !== 'Terminé';
    });
    const tachesEnRetard = taches.filter(t => {
      const e = t.fields['Échéance'];
      return e && e < aujourdhui && t.fields['Statut'] !== 'Terminée';
    });
    const projetsBloques = projets.filter(p => {
      const dDec = p.fields['Date découverte'];
      if (!dDec) return false;
      const age = Math.floor((now - new Date(dDec)) / 86400000);
      return age > 30 && p.fields['Phase commerciale'] !== 'Signé';
    });

    const snapshot = {
      date_snapshot: aujourdhui,
      nb_clients: clients.length,
      nb_projets_total: projets.length,
      nb_projets_en_cours: projetsEnCours.length,
      nb_taches_en_retard: tachesEnRetard.length,
      nb_projets_bloques_30j: projetsBloques.length,
      ca_total_prevu: projets.reduce((s, p) => s + (p.fields['Budget HT'] || 0), 0),
      repartition_phases: projets.reduce((acc, p) => {
        const k = p.fields['Phase commerciale'] || p.fields.Statut || 'inconnu';
        acc[k] = (acc[k] || 0) + 1; return acc;
      }, {}),
      top_taches_retard: tachesEnRetard.slice(0, 5).map(t => ({
        titre: t.fields.Titre, assignee: t.fields['Assignée à'], echeance: t.fields['Échéance']
      })),
      top_projets_bloques: projetsBloques.slice(0, 5).map(p => ({
        ref: p.fields.Référence, phase: p.fields['Phase commerciale'], decouverte: p.fields['Date découverte']
      })),
    };

    // 2. Claude analyse
    const { completer } = require('./services/ai');
    const prompt = `Tu es un consultant senior qui analyse le cockpit de gestion de Tanguy Design (agence cuisine 4 collaborateurs à Vannes).
Voici un snapshot JSON de l'état du cockpit aujourd'hui :

${JSON.stringify(snapshot, null, 2)}

Réponds en JSON strict avec :
{
  "synthese": "2-3 phrases sur l'état global (santé pipeline, charge tâches, points chauds)",
  "points_attention": ["3-5 points concrets prioritaires aujourd'hui, formulés en impératif court"],
  "suggestions": ["5 suggestions actionnables et spécifiques pour optimiser la semaine"],
  "alerte_critique": "phrase ou null — uniquement si une situation est vraiment urgente (projet pose < 7 j sans commandes, etc.)"
}

Sois concret, factuel, pas creux. Cible Tanguy ou Virginie qui lisent ça en 30 secondes le matin.`;
    const { texte: text } = await completer({
      niveau: 'standard',
      maxTokens: 2000,
      messages: [{ role: 'user', content: prompt }],
    });
    const first = text.indexOf('{'), last = text.lastIndexOf('}');
    if (first === -1) throw new Error('Réponse Claude sans JSON');
    const analysis = JSON.parse(text.slice(first, last + 1));

    return { ok: true, snapshot, analysis, generatedAt: new Date().toISOString() };
  });
});

// --- Support feedback (Sprint 4 P2 / v3.20) ---
// Bouton flottant v3 → POST ici. On log structuré JSON (Scaleway Logs Browser)
// ET on forwarde au webhook 9·58 si configuré, pour créer un ticket dans le
// cockpit central (Airtable TICKETS_TBL → zone Pilotage 958).
//
// JMG 2026-05-21 : "Le bouton SAV en bas à droite ne m'envoie pas de
// notification sur mon cockpit comme avant" → réintégration du forward webhook.
app.post('/api/support/feedback', requireAuth, async (req, res) => {
  const { message, url, context } = req.body || {};
  if (!message || message.length < 5) return res.status(400).json({ error: 'message requis (≥ 5 chars)' });
  if (message.length > 2000) return res.status(400).json({ error: 'message trop long (≤ 2000 chars)' });

  // 1. Log structuré local (toujours, même si webhook KO)
  logger.warn({
    user: req.session?.user,
    url: String(url || '').slice(0, 200),
    context: String(context || '').slice(0, 500),
    message: String(message).slice(0, 2000),
    ip: clientIp(req),
    userAgent: String(req.headers['user-agent'] || '').slice(0, 200),
  }, '[support] feedback utilisateur');

  // 2. Forward webhook 9·58 si configuré → ticket dans le cockpit central
  let ticketId = null, notificationId = null;
  if (SAV_WEBHOOK_URL && SAV_WEBHOOK_SECRET) {
    try {
      const payload = {
        client_slug: SAV_CLIENT_SLUG,
        cockpit_source: SAV_COCKPIT_SOURCE,
        abonnement: SAV_ABONNEMENT,
        categorie: 'Feedback cockpit',
        urgence: 'P3',
        titre: `[${req.session?.user || 'user'}] ${String(message).slice(0, 80)}`,
        description: `Message :\n${String(message).slice(0, 2000)}\n\nURL : ${String(url || '').slice(0, 200)}\nContext : ${String(context || '').slice(0, 500)}`,
        auteur_email: await usersStore.getEmail(req.session?.user),
        auteur_login: req.session?.user || '',
        // Sprint v3.23 — Standard inter-cockpits : chaque cockpit déclare son
        // URL de callback. n8n stocke ça dans le ticket et l'appelle à la
        // résolution. Plus de mapping centralisé à maintenir côté 9·58.
        callback_url: SAV_CALLBACK_URL,
      };
      const r = await fetch(SAV_WEBHOOK_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-958-Secret': SAV_WEBHOOK_SECRET,
        },
        body: JSON.stringify(payload),
      });
      if (r.ok) {
        const data = await r.json().catch(() => ({}));
        ticketId = data.ticket_id || null;
        notificationId = data.notification_id || null;
        logger.info({ ticketId, notificationId }, '[support] forwardé au cockpit 9·58');
      } else {
        const txt = await r.text().catch(() => '');
        logger.warn(`[support] webhook 9·58 ${r.status}: ${txt.slice(0,200)} (feedback loggé localement quand même)`);
      }
    } catch (e) {
      logger.warn(`[support] forward webhook 9·58 échoué : ${e.message} (feedback loggé localement)`);
    }
  } else {
    logger.warn('[support] SAV_WEBHOOK_URL ou SAV_WEBHOOK_SECRET non configurés — pas de forward 9·58');
  }

  res.json({ ok: true, ticket_id: ticketId, notification_id: notificationId });
});

// --- Auth ---
// Cache-busting login.js (même logique que /v3) : Cloudflare force max-age=14400 sur
// les .js → sans ?v=, un login.js périmé peut boucler silencieusement après un deploy
// qui change le flux d'auth (vécu au passage 2FA, 2026-07-23). HTML servi no-cache.
let _loginHtml = null;
app.get('/login', (req, res) => {
  if (!_loginHtml) {
    _loginHtml = fs.readFileSync(path.join(__dirname, 'public', 'login.html'), 'utf8')
      .replace('src="/assets/js/login.js"', `src="/assets/js/login.js?v=${V3_VERSION}"`);
  }
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.type('html').send(_loginHtml);
});

app.post('/api/login', loginLimiter, async (req, res) => {
  const { login } = req.body || {};
  const ip = clientIp(req);
  if (!login) return res.status(400).json({ error: 'identifiant requis' });
  const loginLc = String(login).toLowerCase().trim();
  // Account lockout (Sprint 4 P1-5)
  if (accountIsLocked(loginLc)) {
    logger.warn({ login: loginLc, ip }, '[auth] login REJECTED (account locked)');
    return res.status(429).json({ error: 'Trop de tentatives. Compte temporairement verrouillé (15 min).' });
  }
  // === Auth SANS mot de passe (standard 9·58) =====================================
  // L'identité est prouvée UNIQUEMENT par l'authentificateur TOTP (Google
  // Authenticator). L'identifiant ne fait qu'ouvrir l'étape 2FA : enrôlement (QR) à
  // la 1re connexion, puis code à 6 chiffres à chaque fois. Aucun mot de passe.
  const user = await usersStore.findUserFresh(loginLc);
  if (!user || !user.actif) {
    accountRegisterFail(loginLc);
    logger.warn({ login: loginLc, ip, reason: user ? 'user désactivé' : 'inconnu' }, '[auth] login FAIL');
    return res.status(401).json({ error: 'identifiant inconnu' });
  }
  if (user.source !== 'airtable') {
    // Sans mot de passe, seuls les comptes Airtable (porteurs du secret TOTP) sont éligibles.
    logger.error({ login: loginLc, ip }, '[auth] login FAIL — compte hors Airtable, 2FA impossible');
    return res.status(401).json({ error: 'Compte non éligible à la connexion sans mot de passe.' });
  }

  const secretClear = (user.twoFAActif && user.totpSecret) ? totp.decryptSecret(user.totpSecret) : null;
  if (secretClear) {
    // 2FA déjà enrôlé → étape "code".
    req.session.user = null;
    req.session.pending2fa = { login: loginLc, uid: user.id, ts: Date.now() };
    logger.info({ login: loginLc, ip }, '[auth] identifiant OK → étape TOTP');
    return res.json({ ok: true, step: 'totp' });
  }

  req.session.user = null;
  req.session.pending2fa = null;
  return res.status(403).json({ error: 'Nouveaux accès et changements d’authentificateur temporairement suspendus. Contactez votre administrateur.' });
});

app.post('/api/logout', (req, res) => { req.session = null; res.json({ ok: true }); });

// === 2FA TOTP : étapes après validation du mot de passe ============================
// L'accès (req.session.user) n'est accordé qu'à la fin d'une de ces étapes.
const PENDING_2FA_TTL_MS = 10 * 60 * 1000; // 10 min entre mot de passe et code/enrôlement
function getPending2fa(req) {
  const p = req.session && req.session.pending2fa;
  if (!p || !p.login) return null;
  if (Date.now() - (p.ts || 0) > PENDING_2FA_TTL_MS) return null;
  return p;
}

// Vérifie le code TOTP d'un user dont le mot de passe est déjà validé.
app.post('/api/login/totp', loginLimiter, async (req, res) => {
  const ip = clientIp(req);
  const pending = getPending2fa(req);
  if (!pending) return res.status(401).json({ error: 'Session expirée, reconnectez-vous.', restart: true });
  const loginLc = pending.login;
  if (accountIsLocked(loginLc)) {
    return res.status(429).json({ error: 'Trop de tentatives. Compte verrouillé 15 min.' });
  }
  const { code } = req.body || {};
  const user = await usersStore.findUserFresh(loginLc);
  const secretClear = (user && user.totpSecret) ? totp.decryptSecret(user.totpSecret) : null;
  if (!user || user.id !== pending.uid || !user.actif || !user.twoFAActif || pending.needEnroll || !secretClear || !totp.verify(code, secretClear)) {
    accountRegisterFail(loginLc);
    logger.warn({ login: loginLc, ip }, '[auth] TOTP FAIL');
    return res.status(401).json({ error: 'Code invalide.' });
  }
  accountRegisterSuccess(loginLc);
  req.session.user = loginLc;
  req.session.pending2fa = null;
  logger.info({ login: loginLc, ip }, '[auth] login OK (TOTP)');
  res.json({ ok: true, user: loginLc });
});

// Enrôlement — étape 1 : génère un secret + QR code (mot de passe déjà validé).
app.post('/api/login/enroll/start', loginLimiter, (req, res) => {
  res.status(403).json({ error: 'Configuration de nouveaux authentificateurs temporairement suspendue.' });
});

// Enrôlement — étape 2 : vérifie le 1er code et persiste le secret chiffré.
app.post('/api/login/enroll/verify', loginLimiter, (req, res) => {
  res.status(403).json({ error: 'Configuration de nouveaux authentificateurs temporairement suspendue.' });
});

// === Sprint v4 — Admin Users (CRUD comptes utilisateurs) ===========================
// Toutes ces routes nécessitent admin (Virginie par défaut, ou ADMIN_LOGINS env).
// Source : table Airtable "Users cockpit" via services/users-store.js.
function requireAdminUsers(req, res, next) {
  if (!req.session?.user) return res.status(401).json({ error: 'non authentifié' });
  // Même règle que partout : case « Admin » Airtable OU allowlist env (cf. isAdminLogin).
  isAdminLogin(req.session.user).then(isAdmin => {
    if (isAdmin) return next();
    return res.status(403).json({ error: 'admin requis pour gérer les utilisateurs' });
  }).catch(e => res.status(500).json({ error: e.message }));
}

app.get('/api/admin/users', requireAdminUsers, async (req, res) => {
  try {
    await usersStore.refreshCache();
    const users = await usersStore.listUsers();
    res.json({ ok: true, users });
  } catch (e) {
    logger.error('[admin/users] list error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/admin/users', requireAdminUsers, (req, res) => {
  res.status(503).json({ error: 'Création et récupération des accès temporairement suspendues. Les authentificateurs déjà activés restent utilisables.' });
});

app.patch('/api/admin/users/:id', requireAdminUsers, async (req, res) => {
  const { email, displayName, admin, poseur, actif, notes } = req.body || {};
  try {
    await usersStore.updateUser(req.params.id, { email, displayName, admin, poseur, actif, notes });
    logger.info({ by: req.session.user, id: req.params.id }, '[admin/users] user updated');
    res.json({ ok: true });
  } catch (e) {
    logger.warn({ err: e.message, by: req.session.user, id: req.params.id }, '[admin/users] update FAIL');
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/admin/users/:id/reset-password', requireAdminUsers, async (req, res) => {
  const { newPassword } = req.body || {};
  try {
    await usersStore.resetPassword(req.params.id, newPassword);
    logger.warn({ by: req.session.user, id: req.params.id }, '[admin/users] password reset');
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/admin/users/:id/disable', requireAdminUsers, async (req, res) => {
  try {
    await usersStore.disableUser(req.params.id);
    logger.warn({ by: req.session.user, id: req.params.id }, '[admin/users] user désactivé');
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Break-glass 2FA : un admin réinitialise le 2FA d'un compte (perte du téléphone).
// L'utilisateur devra ré-enrôler son Google Authenticator au prochain login.
app.post('/api/admin/users/:id/reset-2fa', requireAdminUsers, (req, res) => {
  res.status(503).json({ error: 'Création et récupération des accès temporairement suspendues. Les authentificateurs déjà activés restent utilisables.' });
});

app.get('/api/equipe', requireAuth, async (req, res) => {
  try { res.json({ membres: await equipeActive() }); }
  catch (e) { res.status(503).json({ error: 'Liste de l’équipe indisponible' }); }
});

app.get('/api/me', async (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'not authenticated' });
  // isAdmin : case « Admin » Airtable OU allowlist env (cf. isAdminLogin) — même
  // règle que les gardes serveur, donc le menu affiché = les accès réellement ouverts.
  const isAdmin = await isAdminLogin(req.session.user);
  res.json({ user: req.session.user, isAdmin });
});

// --- Data API générique avec ACL (cf. services/acl.js) ---
app.get('/api/data/:table', requireAuth, async (req, res) => {
  const t = await requireTableAccess(req, res, 'GET'); if (!t) return;
  try {
    const records = await atFetchAll(t.id);
    res.json({ ok: true, records });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Champs écrivables d'une requête POST/PATCH générique. Jamais de silence : un
// champ hors liste blanche était retiré sans bruit et la route répondait « OK »
// sur une écriture qui n'avait pas eu lieu (Éco-participation, 08→14/10/2026 :
// « enregistrée » à l'écran, vide en base, absente de Pennylane). Désormais :
//   - tous les champs refusés → 422 qui les nomme, rien n'est écrit ;
//   - une partie refusée → le reste est écrit, les refusés sont journalisés et
//     renvoyés dans `ignores` (le front les affiche).
function champsEcrivables(req, res) {
  const { allowed, refused } = splitAllowedFields(req.params.table, req.body?.fields);
  if (refused.length && !Object.keys(allowed).length) {
    logger.warn({ table: req.params.table, refused, user: req.session?.user }, '[data] écriture refusée : champ(s) hors liste blanche');
    res.status(422).json({ error: `Champ non modifiable depuis le cockpit : ${refused.join(', ')}`, refused });
    return null;
  }
  if (refused.length) logger.warn({ table: req.params.table, refused, user: req.session?.user }, '[data] champ(s) hors liste blanche non écrit(s)');
  return { fields: allowed, ignores: refused };
}

app.post('/api/data/:table', requireAuth, async (req, res) => {
  const t = await requireTableAccess(req, res, 'POST'); if (!t) return;
  try {
    const ec = champsEcrivables(req, res); if (!ec) return;
    const rec = await atCreate(t.id, ec.fields);
    res.json({ ok: true, record: rec, ...(ec.ignores.length ? { ignores: ec.ignores } : {}) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.patch('/api/data/:table/:id', requireAuth, async (req, res) => {
  const t = await requireTableAccess(req, res, 'PATCH'); if (!t) return;
  try {
    const ec = champsEcrivables(req, res); if (!ec) return;
    const fields = ec.fields;
    if (req.params.table === 'devis') {
      const [existant] = await atFetchByIds(t.id, [req.params.id]);
      if (existant?.fields?.[CHAMP_DETAIL]) {
        if (fields.Statut === 'Signé' && existant.fields.Statut !== 'Signé') return res.status(409).json({ error: 'Utilise « Signer ce devis » pour vérifier la présence de son annexe.' });
        if (Object.hasOwn(fields, 'Éco-participation') && Number(fields['Éco-participation']) !== Number(existant.fields['Éco-participation'])) return res.status(409).json({ error: 'L’éco-participation est liée aux lignes vérifiées. Importe le document corrigé depuis Devis express.' });
      }
    }
    // Projets : tolérant aux champs pas encore migrés (Équipe pose / Note pose
    // avant la migration) — on écrit les champs connus plutôt que de tout rater.
    let rec;
    if (req.params.table === 'projets') {
      const out = await atPatchTolerant(t.id, req.params.id, fields);
      rec = out.rec;
      if (out.ignores.length) logger.warn(`[projets] champs ignorés (non migrés ?) : ${out.ignores.join(', ')}`);
    } else {
      rec = await atPatch(t.id, req.params.id, fields);
    }

    // Sprint v3.6 (revu) — Pas de mutation auto du statut Airtable des échéances
    // quand la tâche passe à "Terminée". Le statut "Envoyé" est déduit côté UI
    // (présence d'une tâche liée terminée). Le passage à "Encaissé" reste une
    // action manuelle explicite via le bouton "Marquer encaissée" (modale).

    res.json({ ok: true, record: rec, ...(ec.ignores.length ? { ignores: ec.ignores } : {}) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Équipes de pose (onglet Pose, 2026-09-07) ───────────────────────────────
// La liste des équipes (nom + ordre = couleur) vit dans la table « Équipes pose »
// (une ligne = une équipe), source de vérité éditable. Le projet porte le NOM de
// son équipe dans son singleSelect « Équipe pose » : l'affichage/le coloriage ne
// changent pas. Renommer une équipe = mettre à jour sa ligne PUIS cascader le
// nouveau nom sur les chantiers concernés (API records, `typecast` crée l'option
// au passage). On ne touche JAMAIS aux options du champ via l'API meta : cet
// endpoint refuse toute écriture d'`options` (« Changing a field's type or number
// precision is not currently supported »), ce qui rendait le renommage impossible.
const EQUIPES_POSE_TABLE = 'Équipes pose';
let _equipesPoseTableId = null;
async function fetchEquipesPoseTableId() {
  if (_equipesPoseTableId) return _equipesPoseTableId;
  const r = await fetch(`https://api.airtable.com/v0/meta/bases/${BASE_ID}/tables`, {
    headers: { Authorization: `Bearer ${AT_KEY}` }
  });
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error?.message || `schéma ${r.status}`); }
  const data = await r.json();
  const t = (data.tables || []).find(t => t.name === EQUIPES_POSE_TABLE);
  _equipesPoseTableId = t?.id || null;
  return _equipesPoseTableId;
}

// Repli lecture seule : options du singleSelect « Équipe pose » (ordre = couleur).
// Sert UNIQUEMENT tant que la table « Équipes pose » n'a pas été créée (fenêtre
// entre le déploiement du code et la migration), pour que le planning reste
// coloré au lieu de perdre ses équipes en silence. Le renommage reste indispo
// (PATCH renvoie alors une consigne claire) jusqu'à la migration.
async function fallbackEquipesFromField() {
  const r = await fetch(`https://api.airtable.com/v0/meta/bases/${BASE_ID}/tables`, {
    headers: { Authorization: `Bearer ${AT_KEY}` }
  });
  if (!r.ok) return [];
  const data = await r.json();
  const projetsTable = (data.tables || []).find(t => t.id === TABLES.projets.id);
  const field = projetsTable?.fields.find(f => f.name === 'Équipe pose');
  if (!field || field.type !== 'singleSelect') return [];
  return (field.options?.choices || []).map(c => ({ id: c.id, name: c.name }));
}

// Liste ordonnée [{ id, name }] depuis la table (tri par Ordre puis nom).
async function listEquipesPose(tableId) {
  const recs = await atFetchAll(tableId);
  return recs
    .map(r => ({ id: r.id, name: String(r.fields?.Nom || '').trim(), ordre: Number(r.fields?.Ordre ?? 9999) }))
    .filter(e => e.name)
    .sort((a, b) => (a.ordre - b.ordre) || a.name.localeCompare(b.name, 'fr'))
    .map(e => ({ id: e.id, name: e.name }));
}

// GET — liste ordonnée des équipes (toute l'équipe : sert à colorer le planning).
app.get('/api/pose/equipes', requireAuth, async (req, res) => {
  try {
    const tableId = await fetchEquipesPoseTableId();
    if (!tableId) {
      // Table pas encore créée : repli sur les options du singleSelect (couleurs OK).
      const choices = await fallbackEquipesFromField();
      return res.json({ ok: true, exists: choices.length > 0, choices });
    }
    res.json({ ok: true, exists: true, choices: await listEquipesPose(tableId) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// PATCH — renommer / ajouter / retirer des équipes (admin).
// Corps : { choices: [{ id?, name }, …] } dans l'ordre voulu (ordre = couleur).
//  - id connu + nom changé  → renomme la ligne + cascade le nom sur les chantiers
//  - id absent              → nouvelle équipe
//  - ligne existante absente de la liste → retirée ; ses chantiers repassent
//    « sans équipe » (contrat annoncé dans la modale, jamais en silence)
app.patch('/api/pose/equipes', requireAuth, requireAdmin, async (req, res) => {
  try {
    const tableId = await fetchEquipesPoseTableId();
    if (!tableId) {
      return res.status(400).json({ error: 'La table « Équipes pose » n’existe pas encore. Lance scripts/setup-equipes-pose-table.js --apply.' });
    }
    const incoming = Array.isArray(req.body?.choices) ? req.body.choices : null;
    if (!incoming || !incoming.length) return res.status(400).json({ error: 'Aucune équipe fournie.' });
    if (incoming.length > 8) return res.status(400).json({ error: 'Maximum 8 équipes.' });

    // Validation + normalisation.
    const noms = new Set();
    const items = [];
    for (const c of incoming) {
      const name = String(c?.name ?? '').trim();
      if (!name) return res.status(400).json({ error: 'Le nom d’une équipe ne peut pas être vide.' });
      if (name.length > 40) return res.status(400).json({ error: `Nom trop long : « ${name} » (40 max).` });
      const key = name.toLowerCase();
      if (noms.has(key)) return res.status(400).json({ error: `Deux équipes portent le même nom : « ${name} ».` });
      noms.add(key);
      items.push({ id: (c.id && String(c.id)) || null, name });
    }

    // État courant de la table + des chantiers (une seule lecture, filtrage JS
    // pour éviter tout souci d'apostrophe/quote dans un filterByFormula).
    const currentRecs = await atFetchAll(tableId);
    const currentById = new Map(currentRecs.map(r => [r.id, String(r.fields?.Nom || '').trim()]));
    const projets = await atFetchAll(TABLES.projets.id);
    const equipeDuProjet = p => String(p.fields?.['Équipe pose'] || '').trim();

    const keepIds = new Set();
    const renames = [];         // { oldName, newName }
    const patches = [];         // lignes à mettre à jour  { id, fields }
    const creations = [];       // lignes à créer          { Nom, Ordre }
    items.forEach((it, i) => {
      if (it.id && currentById.has(it.id)) {
        keepIds.add(it.id);
        const oldName = currentById.get(it.id);
        if (oldName !== it.name) renames.push({ oldName, newName: it.name });
        patches.push({ id: it.id, fields: { Nom: it.name, Ordre: i } });
      } else {
        creations.push({ Nom: it.name, Ordre: i });
      }
    });
    const removals = currentRecs.filter(r => !keepIds.has(r.id));

    // 1) Mises à jour (nom + ordre) des lignes conservées.
    for (const p of patches) await atPatch(tableId, p.id, p.fields);
    // 2) Créations des nouvelles équipes.
    if (creations.length) await atCreateBatch(tableId, creations);
    // 3) Suppressions des équipes retirées.
    for (const r of removals) await atDelete(tableId, r.id);

    // 4) Cascade des renommages sur les chantiers (typecast crée l'option).
    for (const { oldName, newName } of renames) {
      const cibles = projets.filter(p => equipeDuProjet(p) === oldName);
      for (const p of cibles) await atPatch(TABLES.projets.id, p.id, { 'Équipe pose': newName });
    }
    // 5) Équipes retirées : les chantiers qui les portaient repassent sans équipe.
    for (const r of removals) {
      const nm = String(r.fields?.Nom || '').trim();
      if (!nm) continue;
      // exclut les noms réattribués par un renommage (déjà migrés à l'étape 4)
      if (renames.some(x => x.oldName === nm)) continue;
      const cibles = projets.filter(p => equipeDuProjet(p) === nm);
      for (const p of cibles) await atPatch(TABLES.projets.id, p.id, { 'Équipe pose': null });
    }

    res.json({ ok: true, choices: await listEquipesPose(tableId) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Événements de pose — saisie libre (onglet Pose, 2026-11-02) ──────────────
// Demande Sébastien (via JMG) : pouvoir planifier sur l'onglet Pose ce qui n'est
// PAS un projet du pipeline (livraison, réception, congé, SAV ponctuel…). Ces
// entrées vivent dans leur propre table « Événements pose », à côté des poses-
// chantier, pour ne jamais polluer les projets (sinon une « livraison »
// apparaîtrait dans le pipeline, les devis, les relances, les marges…).
// Tout utilisateur authentifié du cockpit peut en créer/éditer : c'est de la
// planification opérationnelle, comme déplacer une pose (pas réservé aux admins).
const EVENEMENTS_POSE_TABLE = 'Événements pose';
let _evenementsPoseTableId = null;
async function fetchEvenementsPoseTableId() {
  if (_evenementsPoseTableId) return _evenementsPoseTableId;
  const r = await fetch(`https://api.airtable.com/v0/meta/bases/${BASE_ID}/tables`, {
    headers: { Authorization: `Bearer ${AT_KEY}` }
  });
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error?.message || `schéma ${r.status}`); }
  const data = await r.json();
  const t = (data.tables || []).find(t => t.name === EVENEMENTS_POSE_TABLE);
  _evenementsPoseTableId = t?.id || null;
  return _evenementsPoseTableId;
}

// Record Airtable → objet exposé au front (camelCase, valeurs vides en null).
function normEvenementPose(rec) {
  const f = rec.fields || {};
  return {
    id: rec.id,
    titre: String(f['Titre'] || '').trim(),
    dateDebut: f['Date début'] || null,
    dateFin: f['Date fin'] || null,
    heureDebut: f['Heure début'] || null,
    heureFin: f['Heure fin'] || null,
    equipe: f['Équipe'] || null,
    note: f['Note'] || null,
  };
}

const RE_DATE_ISO = /^\d{4}-\d{2}-\d{2}$/;
function hhmmValide(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return false;
  return Number(m[1]) <= 23 && Number(m[2]) <= 59;
}
function minutesHHMM(s) { const [h, mn] = String(s).split(':').map(Number); return h * 60 + mn; }

// Corps de requête → fields Airtable. partial=true pour un PATCH (ne mappe que
// les clés présentes ; null efface le champ). Renvoie { fields } ou { error }.
function champsEvenementPose(body, { partial }) {
  const b = body || {};
  const has = k => Object.prototype.hasOwnProperty.call(b, k);
  const out = {};

  if (!partial || has('titre')) {
    const titre = String(b.titre ?? '').trim();
    if (!titre) return { error: 'Le titre est obligatoire.' };
    if (titre.length > 120) return { error: 'Titre trop long (120 caractères max).' };
    out['Titre'] = titre;
  }
  if (!partial || has('dateDebut')) {
    const d = b.dateDebut ? String(b.dateDebut).slice(0, 10) : '';
    if (!d) return { error: 'Le premier jour est obligatoire.' };
    if (!RE_DATE_ISO.test(d)) return { error: 'Premier jour illisible (AAAA-MM-JJ attendu).' };
    out['Date début'] = d;
  }
  if (has('dateFin')) {
    const d = b.dateFin ? String(b.dateFin).slice(0, 10) : '';
    if (d && !RE_DATE_ISO.test(d)) return { error: 'Dernier jour illisible (AAAA-MM-JJ attendu).' };
    out['Date fin'] = d || null;
  }
  if (has('heureDebut')) {
    const h = b.heureDebut ? String(b.heureDebut).trim() : '';
    if (h && !hhmmValide(h)) return { error: 'Heure de début illisible (HH:MM attendu).' };
    out['Heure début'] = h || null;
  }
  if (has('heureFin')) {
    const h = b.heureFin ? String(b.heureFin).trim() : '';
    if (h && !hhmmValide(h)) return { error: 'Heure de fin illisible (HH:MM attendu).' };
    out['Heure fin'] = h || null;
  }
  if (has('equipe')) {
    const e = b.equipe ? String(b.equipe).trim() : '';
    if (e.length > 40) return { error: 'Nom d’équipe trop long (40 max).' };
    out['Équipe'] = e || null;
  }
  if (has('note')) {
    const n = b.note ? String(b.note).trim() : '';
    out['Note'] = n || null;
  }

  // Cohérence quand les deux bornes sont dans la même requête (le front les
  // envoie toujours par paire).
  if (out['Date début'] && out['Date fin'] && out['Date fin'] < out['Date début']) {
    return { error: 'Le dernier jour est avant le premier.' };
  }
  if (out['Heure début'] && out['Heure fin'] && minutesHHMM(out['Heure fin']) <= minutesHHMM(out['Heure début'])) {
    return { error: 'L’heure de fin doit être après l’heure de début.' };
  }
  return { fields: out };
}

const EV_POSE_ABSENTE = 'La table « Événements pose » n’existe pas encore. Lance scripts/setup-evenements-pose-table.js --apply.';

// GET — tous les événements libres (sert à dessiner le planning).
app.get('/api/pose/evenements', requireAuth, async (req, res) => {
  try {
    const tableId = await fetchEvenementsPoseTableId();
    // Table pas encore créée : planning sans événements plutôt qu'écran cassé.
    if (!tableId) return res.json({ ok: true, exists: false, evenements: [] });
    const recs = await atFetchAll(tableId);
    res.json({ ok: true, exists: true, evenements: recs.map(normEvenementPose).filter(e => e.titre) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST — créer un événement libre.
app.post('/api/pose/evenements', requireAuth, async (req, res) => {
  try {
    const tableId = await fetchEvenementsPoseTableId();
    if (!tableId) return res.status(400).json({ error: EV_POSE_ABSENTE });
    const v = champsEvenementPose(req.body, { partial: false });
    if (v.error) return res.status(400).json({ error: v.error });
    const rec = await atCreate(tableId, v.fields);
    res.json({ ok: true, evenement: normEvenementPose(rec) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// PATCH — modifier un événement (dates, heures, équipe, note, titre).
app.patch('/api/pose/evenements/:id', requireAuth, async (req, res) => {
  try {
    const tableId = await fetchEvenementsPoseTableId();
    if (!tableId) return res.status(400).json({ error: EV_POSE_ABSENTE });
    const v = champsEvenementPose(req.body, { partial: true });
    if (v.error) return res.status(400).json({ error: v.error });
    if (!Object.keys(v.fields).length) return res.status(400).json({ error: 'Rien à mettre à jour.' });
    const rec = await atPatch(tableId, req.params.id, v.fields);
    res.json({ ok: true, evenement: normEvenementPose(rec) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// DELETE — retirer un événement du planning.
app.delete('/api/pose/evenements/:id', requireAuth, async (req, res) => {
  try {
    const tableId = await fetchEvenementsPoseTableId();
    if (!tableId) return res.status(400).json({ error: EV_POSE_ABSENTE });
    await atDelete(tableId, req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Sprint v3.5 — Création d'une tâche de facturation liée à une échéance.
// JMG 2026-05-21 : "tache facture d'acompte 30% -> création tâche à Virginie
// et quand Virginie marque fait -> Mise à jour de la fiche du projet".
app.post('/api/projets/:projetId/echeances/:echeanceId/facturer', requireAuth, async (req, res) => {
  const { projetId, echeanceId } = req.params;
  try {
    // Récup échéance pour libellé + montant
    const eR = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES['echeances-devis'].id}/${echeanceId}`, {
      headers: { Authorization: `Bearer ${AT_KEY}` },
    });
    if (!eR.ok) return res.status(404).json({ error: 'Échéance introuvable' });
    const ech = await eR.json();
    const libelle = ech.fields?.['Libellé'] || 'Facture';
    const montant = ech.fields?.['Montant prévu'] || 0;
    const datePrevue = ech.fields?.['Date prévue'] || null;

    // Récup nom client pour préfixer le titre tâche
    let clientNom = '';
    try {
      const pR = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${projetId}`, {
        headers: { Authorization: `Bearer ${AT_KEY}` },
      });
      if (pR.ok) {
        const p = await pR.json();
        const clientIds = p.fields?.Client || [];
        if (clientIds[0]) {
          const cR = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.clients.id}/${clientIds[0]}`, {
            headers: { Authorization: `Bearer ${AT_KEY}` },
          });
          if (cR.ok) clientNom = (await cR.json()).fields?.Nom || '';
        }
      }
    } catch (e) { /* non bloquant */ }

    const titre = `[${clientNom || 'Projet'}] Facturer ${libelle}${montant ? ' — ' + Math.round(montant).toLocaleString('fr-FR') + ' €' : ''}`;
    const description = `Facture client à émettre.\nMontant prévu : ${montant} €\n${datePrevue ? 'Date prévue : ' + datePrevue + '\n' : ''}\nMarque cette tâche "Terminée" une fois l'encaissement reçu — l'échéance passera automatiquement à "Encaissé" dans le projet.\n\n[echeance:${echeanceId}]`;

    const tacheFields = {
      'Titre': titre,
      'Assignée à': 'Virginie',
      'Priorité': 'Haute',
      'Statut': 'À faire',
      'Description': description,
      'Échéance': datePrevue,
      'Projet': [projetId],
    };
    Object.keys(tacheFields).forEach(k => { if (tacheFields[k] == null || tacheFields[k] === '') delete tacheFields[k]; });

    const t = await atCreate(TABLES.taches.id, tacheFields);
    logger.info({ tacheId: t.id, echeanceId, projetId }, 'tâche facturation créée');
    res.json({ ok: true, tache: t });
  } catch (e) {
    logger.error({ err: e.message, projetId, echeanceId }, '[facturer] error');
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/data/:table/:id', requireAuth, async (req, res) => {
  const t = await requireTableAccess(req, res, 'DELETE'); if (!t) return;
  try {
    const d = await atDelete(t.id, req.params.id);
    res.json({ ok: true, deleted: d });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- CLIENT : fiche détaillée (client + projets liés agrégés) ---
// Sprint 1 — endpoint dédié pour la fiche client (pivot client-centric).
app.get('/api/clients/:id', requireAuth, async (req, res) => {
  const clientId = req.params.id;
  try {
    // Fiche client (lookup direct)
    const cr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.clients.id}/${clientId}`, {
      headers: { Authorization: `Bearer ${AT_KEY}` },
    });
    if (!cr.ok) {
      if (cr.status === 404) return res.status(404).json({ error: 'Client introuvable' });
      throw new Error(`client lookup: ${cr.status}`);
    }
    const client = await cr.json();

    // Projets liés (via le champ inverse depuis le client)
    const projetIds = client.fields?.Projets || [];
    const projets = await atFetchByIds(TABLES.projets.id, projetIds);

    // Sprint v3.10 — Cas architecte : si ce client est référencé par d'autres clients
    // (champ inverse "From field: Architecte référent"), on récupère ces clients et
    // leurs projets pour agréger le CA généré par l'architecte.
    const clientsRattachesIds = client.fields?.['From field: Architecte référent'] || [];
    let clientsRattaches = [];
    let projetsRattaches = [];
    let archiStats = null;
    if (clientsRattachesIds.length > 0) {
      clientsRattaches = await atFetchByIds(TABLES.clients.id, clientsRattachesIds);
      // Collecter tous les projets de tous les clients liés
      const projetIdsRattaches = clientsRattaches.flatMap(c => c.fields?.Projets || []);
      projetsRattaches = projetIdsRattaches.length
        ? await atFetchByIds(TABLES.projets.id, projetIdsRattaches)
        : [];
      const caCumule = projetsRattaches.reduce((s, p) => s + (p.fields?.['Budget HT'] || 0), 0);
      const chantiersActifs = projetsRattaches.filter(p => {
        const ch = p.fields?.['Statut chantier'] || '';
        return ch && ch !== 'Archivé' && ch !== 'Terminé';
      }).length;
      archiStats = {
        nbClients: clientsRattaches.length,
        nbChantiers: projetsRattaches.length,
        nbChantiersActifs: chantiersActifs,
        caCumule,
      };
    }

    // Agrégats simples pour la fiche du client courant
    const stats = {
      nbProjets: projets.length,
      nbProjetsEnCours: projets.filter(p => (p.fields['Statut chantier'] || '') !== 'Archivé' && (p.fields['Statut chantier'] || '') !== 'Terminé').length,
      caTotal: projets.reduce((sum, p) => sum + (p.fields['Budget HT'] || 0), 0),
    };

    res.json({
      ok: true,
      client,
      projets,
      clientsLies: clientsRattachesIds,
      clientsRattaches,
      projetsRattaches,
      archiStats,
      stats,
    });
  } catch (e) {
    logger.error({ err: e.message, clientId }, '[clients/:id] error');
    res.status(500).json({ error: e.message });
  }
});

// --- CLIENT : liste des projets d'un client ---
app.get('/api/clients/:id/projets', requireAuth, async (req, res) => {
  const clientId = req.params.id;
  try {
    const filter = `FIND('${clientId}', ARRAYJOIN({Client}))`;
    const projets = await atFetchFiltered(TABLES.projets.id, filter);
    res.json({ ok: true, projets });
  } catch (e) {
    logger.error({ err: e.message, clientId }, '[clients/:id/projets] error');
    res.status(500).json({ error: e.message });
  }
});

// --- CLIENT : créer un projet rattaché à un client existant ---
// Force le linking client → projet, complète avec phase commerciale "Découverte" par défaut.
app.post('/api/clients/:id/projets', requireAuth, async (req, res) => {
  const clientId = req.params.id;
  try {
    const body = req.body || {};
    const fields = pickAllowedFields('projets', body.fields || {});
    fields['Client'] = [clientId];
    if (!fields['Phase commerciale']) fields['Phase commerciale'] = 'Découverte';
    if (!fields['Date découverte']) fields['Date découverte'] = new Date().toISOString().slice(0, 10);
    const rec = await atCreate(TABLES.projets.id, fields);
    logger.info({ clientId, projetId: rec.id, ref: rec.fields?.['Référence'] }, 'projet créé rattaché à client');
    res.json({ ok: true, record: rec });
  } catch (e) {
    logger.error({ err: e.message, clientId }, '[clients/:id/projets POST] error');
    res.status(500).json({ error: e.message });
  }
});

// --- PROJET : détail complet (projet + tâches + commandes + devis + Plaud + attachments) ---
// Sprint 2 — agrégat pour fiche projet riche v3 (1 round-trip au lieu de N).
app.get('/api/projets/:id', requireAuth, async (req, res) => {
  const projetId = req.params.id;
  try {
    const pr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${projetId}`, {
      headers: { Authorization: `Bearer ${AT_KEY}` }
    });
    if (!pr.ok) {
      if (pr.status === 404) return res.status(404).json({ error: 'Projet introuvable' });
      throw new Error(`projet lookup: ${pr.status}`);
    }
    const projet = await pr.json();

    const tacheIds  = projet.fields?.['Tâches']     || [];
    const cmdIds    = projet.fields?.['Commandes']  || [];
    const devisIds  = projet.fields?.['Devis']      || [];
    const plaudIds  = projet.fields?.['Réunions Plaud'] || projet.fields?.['Réunions plaud'] || [];
    // P-B (2026-06-24) — le champ de lien inverse côté Projets s'appelle « Devis Artisans »
    // (A majuscule, fldgKzRCotdiqMei6). L'ancien code lisait « Devis artisans » → daIds toujours
    // vide → les devis artisans ne remontaient jamais sur la fiche projet (card Artisans à 0).
    // On lit les deux casses par sécurité.
    const daIds     = projet.fields?.['Devis Artisans'] || projet.fields?.['Devis artisans'] || [];

    const [taches, commandes, devis, reunionsPlaud, devisArtisans, fournisseurs, artisans] = await Promise.all([
      atFetchByIds(TABLES.taches.id, tacheIds),
      atFetchByIds(TABLES.commandes.id, cmdIds),
      atFetchByIds(TABLES.devis.id, devisIds),
      atFetchByIds(TABLES['reunions-plaud'].id, plaudIds),
      atFetchByIds(TABLES['devis-artisans'].id, daIds),
      atFetchAll(TABLES.fournisseurs.id),
      atFetchAll(TABLES.artisans.id),
    ]);

    // Sprint v3.5 — Échéances liées aux devis (pour section Facturation client)
    // + lignes des devis SIGNÉS (marge par partie, 14/10/2026), en parallèle.
    const echeanceIds = devis.flatMap(d => d.fields?.['Échéances devis'] || []);
    const ligneIdsSignes = devis.filter(d => d.fields?.Statut === 'Signé').flatMap(d => d.fields?.['Lignes devis'] || []);
    const [echeances, lignesSignees] = await Promise.all([
      echeanceIds.length ? atFetchByIds(TABLES['echeances-devis'].id, echeanceIds) : [],
      ligneIdsSignes.length ? atFetchByIds(TABLES['lignes-devis'].id, ligneIdsSignes) : [],
    ]);
    // Marge de chaque partie (meubles, électroménager…). Jamais bloquant pour la
    // fiche : un échec de calcul est renvoyé comme tel, pas tu.
    let margeParties;
    try { margeParties = margeParParties({ devis, lignes: lignesSignees, commandes }); }
    catch (e) {
      logger.warn({ err: e.message, projetId }, '[projets/:id] marge par partie KO');
      margeParties = { erreur: e.message, parties: [], total: null, alertes: [] };
    }

    // Paquet Coûts chantier — coûts additionnels liés (lien inverse « Coûts chantier »
    // sur Projets). Défensif : tant que la migration n'est pas passée (COUTS_TBL_READY
    // faux) ou en cas d'erreur, on renvoie [] pour ne pas casser la fiche projet.
    const coutIds = projet.fields?.['Coûts chantier'] || [];
    let couts = [];
    if (COUTS_TBL_READY && coutIds.length) {
      try { couts = await atFetchByIds(TABLES['couts-chantier'].id, coutIds); }
      catch (e) { logger.warn({ err: e.message, projetId }, '[projets/:id] couts fetch KO'); }
    }

    // Lookup client (1er linked)
    const clientId = (projet.fields?.Client || [])[0];
    let client = null;
    if (clientId) {
      try {
        const cr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.clients.id}/${clientId}`, {
          headers: { Authorization: `Bearer ${AT_KEY}` }
        });
        if (cr.ok) client = await cr.json();
      } catch (e) { /* fallback silencieux */ }
    }

    res.json({ ok: true, projet, client, taches, commandes, devis, reunionsPlaud, devisArtisans, fournisseurs, artisans, echeances, couts, margeParties });
  } catch (e) {
    logger.error({ err: e.message, projetId }, '[projets/:id] error');
    res.status(500).json({ error: e.message });
  }
});

// --- DEVIS : détail complet (devis + zones + lignes + échéances) ---
app.get('/api/devis/:id/detail', requireAuth, async (req, res) => {
  const devisId = req.params.id;
  try {
    // Récupération du devis
    const devisUrl = `https://api.airtable.com/v0/${BASE_ID}/${TABLES.devis.id}/${devisId}`;
    const dr = await fetch(devisUrl, { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (!dr.ok) throw new Error('Devis introuvable');
    const devis = await dr.json();

    // Zones / lignes / échéances : on récupère directement par les IDs liés du devis
    // (les linked fields exposent les record IDs côté parent, plus efficace que atFetchAll+filter).
    const zoneIds  = devis.fields?.['Zones devis']     || [];
    const ligneIds = devis.fields?.['Lignes devis']    || [];
    const echIds   = devis.fields?.['Échéances devis'] || [];
    const [zones, lignes, echeances] = await Promise.all([
      atFetchByIds(TABLES['zones-devis'].id, zoneIds),
      atFetchByIds(TABLES['lignes-devis'].id, ligneIds),
      atFetchByIds(TABLES['echeances-devis'].id, echIds),
    ]);

    const fournisseurs = await atFetchAll(TABLES.fournisseurs.id).catch(() => []);
    res.json({ ok: true, devis, zones, lignes: enrichirLignesWinner(lignes, zones, fournisseurs), echeances });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ──────────────────────────────────────────────────────────────────────────
// DEVIS → BROUILLON PENNYLANE
// Crée (ou retrouve) un devis BROUILLON dans Pennylane à partir d'un devis
// Tanguy. Le cockpit ne finalise ni n'envoie RIEN : Virginie termine dans
// Pennylane (envoi) ou télécharge le PDF pour l'envoyer depuis sa boîte mail.
//   → Règle dure : aucun email ne part automatiquement à un client.
//
// Anti-doublon : id client Pennylane stocké sur la fiche Client, id devis sur
// la fiche Devis (idempotent). Si un client homonyme existe côté Pennylane sans
// correspondance exacte, on RENVOIE les candidats pour que Virginie confirme.
// ──────────────────────────────────────────────────────────────────────────
const PL_CUST_FIELD = 'Pennylane customer ID';
const PL_QUOTE_FIELD = 'Pennylane quote ID';
const PL_NUM_FIELD = 'Pennylane numéro';
// Montant TTC d'éco-participation saisi sur le devis (le « dont XX € » client).
// Sorti du prix produit et posé sur une ligne dédiée hors CA au moment du brouillon.
const PL_ECO_FIELD = 'Éco-participation';
// Éco-participation d'une échéance (acompte, livraison, solde) = part de l'éco du
// devis AU PRORATA du montant TTC de l'échéance, comme les bases de TVA. Ainsi la
// somme des « dont éco » des échéances = l'éco du devis, au centime.
function ecoTtcPourEcheance(devisFields, echMontantTtc) {
  const raw = devisFields[PL_ECO_FIELD];
  const eco = typeof raw === 'string' ? parseFloat(raw.replace(',', '.')) : Number(raw);
  const total = Number(devisFields['Total TTC']);
  const mont = Number(echMontantTtc);
  if (!(eco > 0) || !(total > 0) || !(mont > 0)) return 0;
  return Math.round((eco * mont / total) * 100) / 100;
}

// Référentiel du barème 2026 (types de meuble + classes de matière) pour alimenter
// les menus du calculateur côté client, sans figer les libellés dans le front.
app.get('/api/eco-contribution/referentiel', requireAuth, (req, res) => {
  res.json({ types: eco2026.TYPES, matieres: eco2026.MATIERES, matiereDefaut: eco2026.MATIERE_DEFAUT, tvaDefaut: eco2026.TVA_DEFAUT });
});

// Calcul de l'éco-contribution mobilier — barème Ecomaison 2026 (poids estimé à la
// dimension, cf. services/eco-contribution-2026.js). Pour le bouton « Calculer depuis
// les dimensions » du devis. Renvoie le total TTC (le « dont XX € » client) + le
// détail, sans rien écrire : Virginie reporte le montant dans la case si elle veut.
app.post('/api/eco-contribution/calcul', requireAuth, async (req, res) => {
  try {
    const body = req.body || {};
    const pieces = Array.isArray(body.pieces) ? body.pieces : [];
    const out = eco2026.calculer(pieces, { tauxTvaPct: body.tauxTvaPct != null ? Number(body.tauxTvaPct) : eco2026.TVA_DEFAUT });
    res.json({ ok: true, ...out });
  } catch (e) {
    logger.error({ err: e.message }, 'échec calcul éco-contribution');
    res.status(500).json({ error: e.message });
  }
});
function pennylaneQuoteUrl(raw, id) {
  return (raw && (raw.public_url || raw.url || (raw.quote && (raw.quote.public_url || raw.quote.url)))) ||
    (id ? `https://app.pennylane.com/app#/estimates/${id}` : 'https://app.pennylane.com');
}

app.post('/api/devis/:id/pennylane', requireAuth, async (req, res) => {
  const devisId = req.params.id;
  const body = req.body || {};
  try {
    if (!process.env.PENNYLANE_API_KEY) return res.status(500).json({ error: 'PENNYLANE_API_KEY non configurée' });

    // 1) Devis + champs
    const dr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.devis.id}/${devisId}`,
      { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (!dr.ok) return res.status(404).json({ error: 'Devis introuvable' });
    const devis = await dr.json();
    const f = devis.fields || {};

    // 2) Idempotence : déjà poussé → on renvoie le lien, pas de doublon.
    if (f[PL_QUOTE_FIELD] && !body.force) {
      return res.json({ ok: true, already: true, quoteId: f[PL_QUOTE_FIELD], number: f[PL_NUM_FIELD] || null,
        openUrl: pennylaneQuoteUrl(null, f[PL_QUOTE_FIELD]) });
    }

    // 3) Lignes Pennylane (mapping par nature + réconciliation TTC)
    //    Le descriptif du devis alimente la description des lignes.
    const contexte = await contextePennylane(f);
    const contenuPourDevis = f[CHAMP_DETAIL]
      ? contenuAnnexe(f, contexte.lignes, contexte.zones, { nouvelleVersion: true }) : null;
    let detailVerifie = null;
    if (f[CHAMP_DETAIL]) {
      detailVerifie = await verifierDetail(f, contexte.lignes);
      // Prépare le PDF avant de créer le document commercial.
      await genererAnnexe(contenuPourDevis);
    }
    const { description: descDevis, libelles } = contexte;
    const built = pennylane.buildInvoiceLines(f, { description: descDevis, libelles });
    const { reconciliation } = built;
    if (!built.lines.length) return res.status(422).json({ error: 'Devis sans montant exploitable — rien à pousser', warnings: built.warnings });
    // Éco-participation « dont » : sortie du prix produit vers une ligne hors CA.
    // Total client inchangé → la réconciliation ci-dessus reste valable.
    const eco = detailVerifie ? pennylane.carveEcoDetail(built.lines, detailVerifie.controle) : pennylane.carveEcoParticipation(built.lines, f[PL_ECO_FIELD]);
    const lines = eco.lines;
    const warnings = [...built.warnings, ...eco.warnings];

    // 4) Résolution client (anti-doublon) — depuis le PROJET (source de vérité), pas
    //    le lien Client du devis qui peut pointer un contact importé sans adresse.
    const clientId = await clientIdPourDevis(f);
    if (!clientId) return res.status(422).json({ error: 'Devis sans client lié' });
    const resolved = await resolvePennylaneCustomer(clientId, body);
    if (resolved.needsCustomerConfirmation) return res.json({ ok: false, ...resolved });
    if (resolved.error) return res.status(422).json({ error: resolved.error });
    const { customerId, customerCreated } = resolved;
    if (!customerId) return res.status(422).json({ error: 'Client Pennylane non résolu' });

    // 5) Devis brouillon (date du jour, échéance +30 j)
    const today = new Date();
    const iso = d => d.toISOString().slice(0, 10);
    const deadline = new Date(today.getTime() + 30 * 86400000);
    // Pennylane refuse une external_reference DÉJÀ utilisée, même sur un devis archivé
    // (« External reference has already been taken »). À la régénération (force), on
    // suffixe la réf. du devis pour la rendre unique — sinon 422.
    const refBase = f['Numéro devis'] || '';
    const stamp = jourMoisHeureFr(today);
    const externalRef = (body.force && refBase) ? `${refBase} (régén. ${stamp})` : refBase;
    const quote = await pennylane.createDraftQuote({ customer_id: customerId, date: iso(today), deadline: iso(deadline), lines, external_reference: externalRef });
    warnings.push(...avertirReference(quote));

    // 6) Persiste les identifiants sur le devis
    await atPatch(TABLES.devis.id, devisId, { [PL_QUOTE_FIELD]: String(quote.id), [PL_NUM_FIELD]: quote.number || '',
      ...(detailVerifie ? { [CHAMP_DETAIL]: JSON.stringify({ ...JSON.parse(f[CHAMP_DETAIL]), pennylane: { quoteId: String(quote.id), annexe: contenuPourDevis.filename, rendu: contenuPourDevis.rendu } }) } : {}),
    });

    let annexe = null;
    try {
      if (!contexte.lignes) throw new Error('Descriptif non chargé');
      const contenu = contenuPourDevis || contenuAnnexe(f, contexte.lignes, contexte.zones);
      annexe = await pennylane.joindreAnnexeDevis(quote.id, await genererAnnexe(contenu), contenu.filename);
    } catch (e) {
      warnings.push(`Le devis est créé, mais l’annexe descriptive n’est pas jointe : ${e.message}. Télécharge le descriptif ou utilise « Joindre le descriptif » sans recréer le devis.`);
    }

    logger.info({ devisId, quoteId: quote.id, customerCreated, reconOk: reconciliation.ok }, 'devis créé dans Pennylane');
    res.json({
      ok: true, quoteId: quote.id, number: quote.number, status: quote.status,
      openUrl: pennylaneQuoteUrl(quote.raw, quote.id),
      customerId, customerCreated, reconciliation, warnings, annexe,
      // Preuve de ce qui est parti : la ligne éco réellement posée (null = aucune).
      eco: eco.ecoLine ? { ttc: eco.ecoTtc, ht: eco.ecoHt } : null,
    });
  } catch (e) {
    logger.error({ err: e.message, devisId }, 'échec push devis Pennylane');
    res.status(500).json({ error: e.message });
  }
});

// Annexe disponible indépendamment de Pennylane, pour relecture et repli manuel.
async function chargerAnnexe(devisId, { genererPdf = true } = {}) {
  const [devis] = await atFetchByIds(TABLES.devis.id, [devisId]);
  if (!devis) throw Object.assign(new Error('Devis introuvable'), { status: 404 });
  const f = devis.fields || {};
  const [lignes, zones] = await Promise.all([
    atFetchByIds(TABLES['lignes-devis'].id, f['Lignes devis'] || []),
    atFetchByIds(TABLES['zones-devis'].id, f['Zones devis'] || []),
  ]);
  await verifierDetail(f, lignes);
  const contenu = contenuAnnexe(f, lignes, zones);
  return { devis, contenu, pdf: genererPdf ? await genererAnnexe(contenu) : null };
}
app.get(['/api/devis/:id/descriptif', '/api/devis/:id/descriptif.pdf'], (req, res, next) => {
  // Aussi sur les refus d'accès : aucun document client dans un cache partagé.
  res.set('Cache-Control', 'private, no-store');
  next();
}, requireAuth, async (req, res) => {
  try {
    const a = await chargerAnnexe(req.params.id);
    res.type('application/pdf').set('Content-Disposition', `attachment; filename="${a.contenu.filename}"`).send(a.pdf);
  } catch (e) { res.status(e.status || 422).json({ error: e.message }); }
});
// Contrôle en lecture seule, y compris après rechargement de la fiche.
app.get('/api/devis/:id/pennylane/annexe', requireAuth, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const a = await chargerAnnexe(req.params.id, { genererPdf: false });
    const quoteId = a.devis.fields[PL_QUOTE_FIELD];
    if (!quoteId) return res.status(422).json({ error: 'Crée d’abord le devis dans Pennylane.' });
    verifierVersionCommerciale(a.devis.fields, a.contenu);
    const annexe = await pennylane.trouverAnnexeDevis(quoteId, a.contenu.filename);
    res.json({ ok: true, jointe: Boolean(annexe), filename: a.contenu.filename, annexe });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});
app.post('/api/devis/:id/pennylane/annexe', requireAuth, async (req, res) => {
  try {
    const a = await chargerAnnexe(req.params.id);
    const quoteId = a.devis.fields[PL_QUOTE_FIELD];
    if (!quoteId) return res.status(422).json({ error: 'Crée d’abord le devis dans Pennylane.' });
    verifierVersionCommerciale(a.devis.fields, a.contenu);
    const annexe = await pennylane.joindreAnnexeDevis(quoteId, a.pdf, a.contenu.filename);
    res.json({ ok: true, annexe });
  } catch (e) { res.status(e.status || 502).json({ error: e.message + ' — Le descriptif reste téléchargeable dans le cockpit.' }); }
});

// Télécharge le PDF officiel du devis Pennylane (bouton « télécharger »).
app.get('/api/devis/:id/pennylane/pdf', requireAuth, async (req, res) => {
  const devisId = req.params.id;
  try {
    if (!process.env.PENNYLANE_API_KEY) return res.status(500).json({ error: 'PENNYLANE_API_KEY non configurée' });
    const dr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.devis.id}/${devisId}`,
      { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (!dr.ok) return res.status(404).json({ error: 'Devis introuvable' });
    const f = (await dr.json()).fields || {};
    const quoteId = f[PL_QUOTE_FIELD];
    if (!quoteId) return res.status(409).json({ error: 'Ce devis n\'a pas encore été créé dans Pennylane' });
    if (f[CHAMP_DETAIL]) {
      const a = await chargerAnnexe(devisId, { genererPdf: false });
      verifierVersionCommerciale(f, a.contenu);
      if (!await pennylane.trouverAnnexeDevis(quoteId, a.contenu.filename)) return res.status(409).json({ error: 'Joins la version actuelle du descriptif avant de télécharger le devis commercial.' });
    }
    const pdf = await pennylane.fetchQuotePdf(quoteId);
    const fname = `devis-${(f['Numéro devis'] || quoteId).toString().replace(/[^\w.-]+/g, '_')}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
    res.send(pdf);
  } catch (e) {
    logger.error({ err: e.message, devisId }, 'échec PDF Pennylane');
    res.status(502).json({ error: e.message });
  }
});

// Résout le client Pennylane pour une fiche Client Airtable (id stocké > match exact
// > création). Retourne { customerId, customerCreated } ou { needsCustomerConfirmation }.
const PL_ECH_FIELD = 'Pennylane invoice ID';
// Descriptif du devis pour les lignes de facture Pennylane (demande JMG 27/08) :
// le libellé produit reste constant, c'est la DESCRIPTION qui doit reprendre
// celle du devis. Best effort — une facture ne doit jamais échouer sur un
// descriptif manquant, mais buildInvoiceLines remonte alors un avertissement.
// Contexte d'un devis pour Pennylane, lu UNE fois : la description (liste des
// articles) et les libellés de ligne parlants par taux de TVA (« Électroménager »,
// « Mobilier, plan de travail et pose »… — demande JMG du 14/10/2026). Un échec de
// lecture garde l'ancien libellé et une description vide (avertissement en aval).
async function contextePennylane(devisFields) {
  try {
    const zoneIds  = Array.isArray(devisFields['Zones devis'])  ? devisFields['Zones devis']  : [];
    const ligneIds = Array.isArray(devisFields['Lignes devis']) ? devisFields['Lignes devis'] : [];
    const [zones, lignes] = await Promise.all([
      zoneIds.length  ? atFetchByIds(TABLES['zones-devis'].id,  zoneIds)  : Promise.resolve([]),
      ligneIds.length ? atFetchByIds(TABLES['lignes-devis'].id, ligneIds) : Promise.resolve([]),
    ]);
    // JMG 2026-09-23 (choix « liste d'articles propre ») : la description Pennylane
    // liste les articles du devis, un par ligne, sans le bruit des finitions. Header
    // court + liste ; cap Pennylane 1000 → on vise 930, jamais de coupe muette.
    const { texte: lignesTxt } = lignesDevisTexte(lignes, zones, { max: 930 });
    let description = lignesTxt ? `Détail du devis\n\n${lignesTxt}` : '';
    if (devisFields[CHAMP_DETAIL]) {
      const detail = await verifierDetail(devisFields, lignes);
      const annexe = contenuAnnexe(devisFields, lignes, zones);
      const t = detail.controle.totaux;
      // L'annexe porte le détail complet. Ne pas répéter une liste tronquée,
      // ni exposer l'empreinte technique qui reste contrôlée côté serveur.
      description = [
        `Descriptif détaillé joint au devis : ${annexe.numero}`,
        t.remise_lignes_ht > 0 ? `Remises articles : ${t.remise_lignes_ht.toFixed(2)} EUR HT` : '',
        t.remise_globale_ht > 0 ? `Remise globale : ${t.remise_globale_ht.toFixed(2)} EUR HT` : '',
      ].filter(Boolean).join('\n');
    }
    return {
      description,
      libelles: pennylane.libellesParTaux(lignes, devisFields),
      lignes, zones,
    };
  } catch (e) {
    if (devisFields[CHAMP_DETAIL]) throw e;
    logger.warn({ err: e.message }, '[pennylane] descriptif du devis non lu');
    return { description: '', libelles: {} };
  }
}
// Référence déjà prise dans Pennylane (document supprimé ou archivé) : créé sous une
// référence horodatée — on le dit.
const avertirReference = doc => doc && doc.referenceDejaPrise
  ? [`Référence « ${doc.referenceDejaPrise} » déjà prise dans Pennylane (ancien document supprimé ou archivé) : créé sous « ${doc.reference} »`]
  : [];

// Client de FACTURATION d'un devis : celui du PROJET (source de vérité « tout part
// du projet »), repli sur le lien Client du devis. Le lien Client du devis peut
// pointer un contact importé (ex. « Virginie Bothuan ») sans adresse → Pennylane
// refuse alors « Missing required fields » (pas d'adresse de facturation).
async function clientIdPourDevis(f) {
  const projetId = (f['Projet'] || [])[0];
  if (projetId) {
    try {
      const [projet] = await atFetchByIds(TABLES.projets.id, [projetId]);
      const pc = (projet && projet.fields && projet.fields['Client']) || [];
      if (pc[0]) return pc[0];
    } catch (_) { /* repli sur le devis ci-dessous */ }
  }
  return (f['Client'] || [])[0] || null;
}

async function resolvePennylaneCustomer(clientId, body = {}) {
  const [client] = await atFetchByIds(TABLES.clients.id, [clientId]);
  const cf = (client && client.fields) || {};
  const nom = cf['Nom'] || '';
  let customerId = cf[PL_CUST_FIELD] || body.pennylane_customer_id || null;
  let customerCreated = false;
  if (!customerId) {
    const match = await pennylane.findCustomerByName(nom);
    if (match.exact) customerId = match.exact.id;
    else if (match.candidates.length && !body.create_customer) return { needsCustomerConfirmation: true, clientNom: nom, candidates: match.candidates };
    else {
      const billingAddress = adresseFacturation(cf);
      // Pennylane EXIGE une adresse de facturation pour créer un client. Sans elle,
      // l'API renvoie « Missing required fields » : on le DIT clairement à Virginie
      // (avec le nom du client et le geste à faire) au lieu de laisser passer l'erreur brute.
      if (!billingAddress.address) {
        return { error: `Le client « ${nom || '—'} » n'a pas d'adresse de facturation : complète son adresse dans la fiche client, puis relance la génération Pennylane.` };
      }
      const created = await pennylane.createCustomer({
        name: nom, isCompany: !!(cf['Type'] && cf['Type'] !== 'Particulier'), contact: cf['Contact'] || '', email: cf['Email'] || undefined,
        ...billingAddress,
      });
      customerId = created.id; customerCreated = true;
    }
  }
  if (customerId && cf[PL_CUST_FIELD] !== String(customerId)) {
    await atPatch(TABLES.clients.id, clientId, { [PL_CUST_FIELD]: String(customerId) });
  }
  return { customerId: String(customerId), customerCreated };
}

// ──────────────────────────────────────────────────────────────────────────
// ÉCHÉANCES → FACTURES BROUILLON PENNYLANE
// Depuis les échéances du devis (à la commande / livraison / solde), crée une
// FACTURE BROUILLON par échéance dans Pennylane — tout prêt, Virginie envoie
// chacune au bon moment (jamais auto). Montant d'échéance (TTC) réparti au
// prorata des taux de TVA du devis. Idempotent par échéance ; saute celles déjà
// encaissées (déjà facturées ailleurs).
// ──────────────────────────────────────────────────────────────────────────
// Helper partagé (endpoint bouton + génération auto à la signature). `devis` =
// record Airtable ; `customerId` déjà résolu par l'appelant. Retourne { created, results }.
async function createEcheanceDraftInvoicesForDevis(devis, customerId) {
  const f = devis.fields || {};
  const echIds = f['Échéances devis'] || [];
  const echeances = await atFetchByIds(TABLES['echeances-devis'].id, echIds);
  echeances.sort((a, b) => ((a.fields?.Ordre || 0) - (b.fields?.Ordre || 0)));
  const iso = d => d.toISOString().slice(0, 10);
  const today = iso(new Date());
  // Lu UNE fois : le descriptif est celui du devis, identique pour toutes ses échéances.
  const { description: descDevis, libelles } = await contextePennylane(f);
  const results = [];
  for (const e of echeances) {
    const ef = e.fields || {};
    const libelle = ef['Libellé'] || 'Échéance';
    if (ef[PL_ECH_FIELD]) { results.push({ echId: e.id, libelle, already: true, invoiceId: ef[PL_ECH_FIELD] }); continue; }
    if ((ef['Statut'] || '') === 'Encaissé') { results.push({ echId: e.id, libelle, skipped: 'déjà encaissée' }); continue; }
    const builtE = pennylane.buildEcheanceInvoiceLines(f, ef['Montant prévu'], libelle, { description: descDevis, libelles });
    const { reconciliation } = builtE;
    if (!builtE.lines.length) { results.push({ echId: e.id, libelle, error: 'échéance sans montant exploitable', warnings: builtE.warnings }); continue; }
    const ecoE = pennylane.carveEcoParticipation(builtE.lines, ecoTtcPourEcheance(f, ef['Montant prévu']));
    const lines = ecoE.lines;
    const warnings = [...builtE.warnings, ...ecoE.warnings];
    // Échéance de règlement : la date prévue, mais jamais dans le passé (Pennylane refuse) → plancher = aujourd'hui.
    const dueRaw = ef['Date prévue'] || today;
    const dueDate = dueRaw < today ? today : dueRaw;
    const inv = await pennylane.createDraftInvoice({
      customer_id: customerId, date: today, deadline: dueDate, lines,
      external_reference: `${f['Numéro devis'] || ''} · ${libelle}`.trim(),
    });
    warnings.push(...avertirReference(inv));
    await atPatch(TABLES['echeances-devis'].id, e.id, { [PL_ECH_FIELD]: String(inv.id) });
    results.push({ echId: e.id, libelle, invoiceId: inv.id, montant: ef['Montant prévu'], reconciliation, warnings });
  }
  return { created: results.filter(r => r.invoiceId && !r.already).length, results };
}

app.post('/api/devis/:id/echeances-factures', requireAuth, async (req, res) => {
  const devisId = req.params.id;
  const body = req.body || {};
  try {
    if (!process.env.PENNYLANE_API_KEY) return res.status(500).json({ error: 'PENNYLANE_API_KEY non configurée' });
    const dr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.devis.id}/${devisId}`, { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (!dr.ok) return res.status(404).json({ error: 'Devis introuvable' });
    const devis = await dr.json();
    const f = devis.fields || {};
    if (!(f['Échéances devis'] || []).length) return res.status(422).json({ error: 'Ce devis n\'a pas d\'échéances' });
    const clientId = await clientIdPourDevis(f);
    if (!clientId) return res.status(422).json({ error: 'Devis sans client lié' });

    const resolved = await resolvePennylaneCustomer(clientId, body);
    if (resolved.needsCustomerConfirmation) return res.json({ ok: false, ...resolved });
    if (resolved.error) return res.status(422).json({ error: resolved.error });
    const { customerId, customerCreated } = resolved;

    const out = await createEcheanceDraftInvoicesForDevis(devis, customerId);
    logger.info({ devisId, created: out.created, customerCreated }, 'factures échéance Pennylane générées');
    res.json({ ok: true, customerId, customerCreated, ...out });
  } catch (e) {
    logger.error({ err: e.message, devisId }, 'échec factures échéance Pennylane');
    res.status(500).json({ error: e.message });
  }
});

// UNE échéance → sa facture BROUILLON Pennylane (bouton par échéance dans la
// fiche projet : acompte, à la livraison, SOLDE… au moment voulu). Réutilise le
// mapping au prorata TVA. Idempotent (n'en refait pas une sans `force`).
// Le devisId vient du front (l'échéance appartient au devis signé affiché).
app.post('/api/devis/:devisId/echeances/:echId/facture-pennylane', requireAuth, async (req, res) => {
  const { devisId, echId } = req.params;
  const body = req.body || {};
  try {
    if (!process.env.PENNYLANE_API_KEY) return res.status(500).json({ error: 'PENNYLANE_API_KEY non configurée' });
    const dr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.devis.id}/${devisId}`, { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (!dr.ok) return res.status(404).json({ error: 'Devis introuvable' });
    const f = (await dr.json()).fields || {};
    const [ech] = await atFetchByIds(TABLES['echeances-devis'].id, [echId]);
    if (!ech) return res.status(404).json({ error: 'Échéance introuvable' });
    const ef = ech.fields || {};
    const libelle = ef['Libellé'] || 'Échéance';

    // Idempotence : brouillon déjà là → on renvoie le lien, pas de doublon.
    if (ef[PL_ECH_FIELD] && !body.force) {
      return res.json({ ok: true, already: true, invoiceId: ef[PL_ECH_FIELD], libelle,
        openUrl: pennylaneInvoiceUrl(ef[PL_ECH_FIELD]), pdfUrl: `/api/echeances/${echId}/pennylane/pdf` });
    }

    const clientId = await clientIdPourDevis(f);
    if (!clientId) return res.status(422).json({ error: 'Devis sans client lié' });
    const resolved = await resolvePennylaneCustomer(clientId, body);
    if (resolved.needsCustomerConfirmation) return res.json({ ok: false, ...resolved });
    if (resolved.error) return res.status(422).json({ error: resolved.error });
    const { customerId, customerCreated } = resolved;

    const { description: descDevis, libelles } = await contextePennylane(f);
    const builtE = pennylane.buildEcheanceInvoiceLines(f, ef['Montant prévu'], libelle, { description: descDevis, libelles });
    const { reconciliation } = builtE;
    if (!builtE.lines.length) return res.status(422).json({ error: 'Échéance sans montant exploitable', warnings: builtE.warnings });
    const ecoE = pennylane.carveEcoParticipation(builtE.lines, ecoTtcPourEcheance(f, ef['Montant prévu']));
    const lines = ecoE.lines;
    const warnings = [...builtE.warnings, ...ecoE.warnings];

    const iso = d => d.toISOString().slice(0, 10);
    const today = iso(new Date());
    const dueRaw = ef['Date prévue'] || today;
    const dueDate = dueRaw < today ? today : dueRaw;   // Pennylane refuse une échéance passée
    const inv = await pennylane.createDraftInvoice({
      customer_id: customerId, date: today, deadline: dueDate, lines,
      external_reference: `${f['Numéro devis'] || ''} · ${libelle}`.trim(),
    });
    warnings.push(...avertirReference(inv));
    await atPatch(TABLES['echeances-devis'].id, echId, { [PL_ECH_FIELD]: String(inv.id) });

    logger.info({ devisId, echId, invoiceId: inv.id, libelle, customerCreated, reconOk: reconciliation.ok }, 'facture échéance Pennylane générée (bouton unitaire)');
    res.json({ ok: true, invoiceId: inv.id, number: inv.number, libelle,
      openUrl: pennylaneInvoiceUrl(inv.id), pdfUrl: `/api/echeances/${echId}/pennylane/pdf`,
      customerId, customerCreated, reconciliation, warnings });
  } catch (e) {
    logger.error({ err: e.message, devisId, echId }, 'échec facture échéance Pennylane (unitaire)');
    res.status(500).json({ error: e.message });
  }
});

// PDF d'une facture d'échéance Pennylane (par id d'échéance Airtable).
app.get('/api/echeances/:id/pennylane/pdf', requireAuth, async (req, res) => {
  const echId = req.params.id;
  try {
    if (!process.env.PENNYLANE_API_KEY) return res.status(500).json({ error: 'PENNYLANE_API_KEY non configurée' });
    const [ech] = await atFetchByIds(TABLES['echeances-devis'].id, [echId]);
    const invoiceId = ech && ech.fields && ech.fields[PL_ECH_FIELD];
    if (!invoiceId) return res.status(409).json({ error: 'Cette échéance n\'a pas encore de facture Pennylane' });
    const pdf = await pennylane.fetchInvoicePdf(invoiceId);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="facture-${invoiceId}.pdf"`);
    res.send(pdf);
  } catch (e) {
    logger.error({ err: e.message, echId }, 'échec PDF facture échéance');
    res.status(502).json({ error: e.message });
  }
});

// ──────────────────────────────────────────────────────────────────────────
// FACTURE D'ACOMPTE À POURCENTAGE LIBRE → BROUILLON PENNYLANE
// Demande JMG 2026-09-14 : depuis la fiche projet, Virginie saisit un % (défaut
// 30) et génère UNE facture d'acompte BROUILLON dans Pennylane pour ce % du
// Total TTC du devis signé. Client repris/anti-doublon, TVA au prorata des taux
// du devis, réconciliation. Jamais finalisée ni envoyée : elle relit et envoie
// dans Pennylane. Idempotent : un acompte déjà généré n'est pas dupliqué sans
// `force` explicite (on renvoie le lien existant + un avertissement).
// ──────────────────────────────────────────────────────────────────────────
const PL_ACOMPTE_FIELD = 'Pennylane acompte ID';
const PL_ACOMPTE_PCT_FIELD = 'Pennylane acompte %';
function pennylaneInvoiceUrl(id) {
  return id ? `https://app.pennylane.com/app#/invoices/${id}` : 'https://app.pennylane.com';
}

app.post('/api/devis/:id/facture-acompte', requireAuth, async (req, res) => {
  const devisId = req.params.id;
  const body = req.body || {};
  try {
    if (!process.env.PENNYLANE_API_KEY) return res.status(500).json({ error: 'PENNYLANE_API_KEY non configurée' });

    const dr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.devis.id}/${devisId}`,
      { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (!dr.ok) return res.status(404).json({ error: 'Devis introuvable' });
    const devis = await dr.json();
    const f = devis.fields || {};

    // 1) Montant d'acompte (pur, borné) — la saisie de Virginie a la main.
    const pct = body.pct != null ? body.pct : 30;
    const ac = pennylane.calcAcompte(f, pct);
    if (!ac.ok) return res.status(422).json({ error: ac.error });

    // 2) Idempotence : un acompte déjà généré n'est pas redoublé sans `force`.
    //    Regénérer à un % différent est légitime, mais crée un 2e brouillon dans
    //    Pennylane (l'API n'efface pas un brouillon) → on l'annonce, pas de silence.
    if (f[PL_ACOMPTE_FIELD] && !body.force) {
      return res.json({
        ok: true, already: true, invoiceId: f[PL_ACOMPTE_FIELD],
        pct: f[PL_ACOMPTE_PCT_FIELD] != null ? f[PL_ACOMPTE_PCT_FIELD] : null,
        openUrl: pennylaneInvoiceUrl(f[PL_ACOMPTE_FIELD]),
        pdfUrl: `/api/devis/${devisId}/facture-acompte/pdf`,
        warning: `Un brouillon d'acompte existe déjà${f[PL_ACOMPTE_PCT_FIELD] != null ? ` (${f[PL_ACOMPTE_PCT_FIELD]} %)` : ''}. En générer un autre créera un second brouillon dans Pennylane.`,
      });
    }

    // 3) Lignes de facture (prorata TVA du devis) + descriptif repris du devis.
    const { description: descDevis, libelles } = await contextePennylane(f);
    const builtA = pennylane.buildEcheanceInvoiceLines(f, ac.montant, ac.libelle, { description: descDevis, libelles });
    const { reconciliation } = builtA;
    if (!builtA.lines.length) return res.status(422).json({ error: 'Acompte sans montant exploitable — rien à facturer', warnings: builtA.warnings });
    const ecoA = pennylane.carveEcoParticipation(builtA.lines, ecoTtcPourEcheance(f, ac.montant));
    const lines = ecoA.lines;
    const warnings = [...builtA.warnings, ...ecoA.warnings];

    // 4) Client Pennylane (id stocké > match exact > homonyme à trancher > création)
    const clientId = await clientIdPourDevis(f);
    if (!clientId) return res.status(422).json({ error: 'Devis sans client lié' });
    const resolved = await resolvePennylaneCustomer(clientId, body);
    if (resolved.needsCustomerConfirmation) return res.json({ ok: false, ...resolved });
    if (resolved.error) return res.status(422).json({ error: resolved.error });
    const { customerId, customerCreated } = resolved;

    // 5) Facture d'acompte brouillon (échéance à +30 j, jamais dans le passé)
    const iso = d => d.toISOString().slice(0, 10);
    const today = iso(new Date());
    const deadline = iso(new Date(Date.now() + 30 * 86400000));
    const inv = await pennylane.createDraftInvoice({
      customer_id: customerId, date: today, deadline, lines,
      external_reference: `${f['Numéro devis'] || ''} · ${ac.libelle}`.trim(),
    });
    warnings.push(...avertirReference(inv));

    // 6) Persiste l'id + le % sur le devis (idempotence + PDF par devis).
    //    Patch isolé : un champ Airtable absent ne doit pas faire perdre la facture
    //    déjà créée dans Pennylane (cf. règle « un champ inconnu rejette tout le PATCH »).
    try {
      await atPatch(TABLES.devis.id, devisId, { [PL_ACOMPTE_FIELD]: String(inv.id), [PL_ACOMPTE_PCT_FIELD]: ac.pct });
    } catch (e) {
      logger.warn({ err: e.message, devisId, invoiceId: inv.id }, '[facture-acompte] persist id échouée (facture créée dans Pennylane malgré tout)');
      warnings.push('Facture créée dans Pennylane mais son identifiant n\'a pas pu être mémorisé (champ Airtable manquant ?) — lance scripts/setup-facture-acompte-fields.js');
    }

    logger.info({ devisId, invoiceId: inv.id, pct: ac.pct, montant: ac.montant, customerCreated, reconOk: reconciliation.ok }, 'facture acompte Pennylane générée');
    res.json({
      ok: true, invoiceId: inv.id, number: inv.number, status: inv.status,
      pct: ac.pct, montant: ac.montant, totalTtc: ac.totalTtc,
      openUrl: pennylaneInvoiceUrl(inv.id), pdfUrl: `/api/devis/${devisId}/facture-acompte/pdf`,
      customerId, customerCreated, reconciliation, warnings,
    });
  } catch (e) {
    logger.error({ err: e.message, devisId }, 'échec facture acompte Pennylane');
    res.status(500).json({ error: e.message });
  }
});

// PDF de la facture d'acompte Pennylane du devis (bouton « télécharger »).
app.get('/api/devis/:id/facture-acompte/pdf', requireAuth, async (req, res) => {
  const devisId = req.params.id;
  try {
    if (!process.env.PENNYLANE_API_KEY) return res.status(500).json({ error: 'PENNYLANE_API_KEY non configurée' });
    const dr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.devis.id}/${devisId}`,
      { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (!dr.ok) return res.status(404).json({ error: 'Devis introuvable' });
    const f = (await dr.json()).fields || {};
    const invoiceId = f[PL_ACOMPTE_FIELD];
    if (!invoiceId) return res.status(409).json({ error: 'Ce devis n\'a pas encore de facture d\'acompte Pennylane' });
    const pdf = await pennylane.fetchInvoicePdf(invoiceId);
    const fname = `acompte-${(f['Numéro devis'] || invoiceId).toString().replace(/[^\w.-]+/g, '_')}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
    res.send(pdf);
  } catch (e) {
    logger.error({ err: e.message, devisId }, 'échec PDF facture acompte');
    res.status(502).json({ error: e.message });
  }
});

// --- DEVIS : import PDF + parsing Claude + création complète ---
// Param `type` (optionnel) : "Principal" (défaut) ou "Additif".
// En mode Additif : projetId requis, pas de création auto client/projet.
// ──────────────────────────────────────────────────────────────────────────
// Devis express (P-H3) — parsing d'un DEVIS FOURNISSEUR pour pré-remplir un
// devis client. Accès administrateur. Ne crée rien : conserve le prix de vente
// HT, le descriptif et l’éco-participation lus. La création est une étape distincte.
// ──────────────────────────────────────────────────────────────────────────
app.post('/api/devis-fournisseur/parse', requireAdmin, upload.single('pdf'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'PDF requis' });
  if (!validatePdfMagicBytes(req.file.buffer)) return res.status(400).json({ error: 'Fichier non reconnu comme PDF (signature %PDF manquante)' });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: 'ANTHROPIC_API_KEY non configurée' });

  await withKeepAlive(req, res, async () => {
    const t0 = Date.now();
    logger.info(`[devis-fournisseur/parse] START ${nomFichier(req.file)} (${req.file.size} bytes)`);
    const parsed = await parseDevisFournisseurPdf(req.file.buffer);
    logger.info(`[devis-fournisseur/parse] ✓ parsed in ${Date.now() - t0}ms: ${parsed?.fournisseur?.type_detecte || '?'}, total_ht=${parsed?.totaux?.total_ht}`);

    // Le document contient un prix de vente : aucune lecture de grille de marge,
    // aucun supplément forfaitaire déduit. L’éco vient du document ou de la saisie.
    const ecoDocument = parsed?.totaux?.eco_ht;
    const ecopart = { categorie: parsed?.categorie_suggeree || null,
      montant_ht: ecoDocument != null ? Number(ecoDocument) : 0, source: ecoDocument != null ? 'document' : 'aucune' };

    // Éco-contribution des tablettes / panneaux : on renvoie les pièces lues telles
    // quelles (dimensions + matériau). Le CALCUL se fait côté client via l'endpoint
    // /api/eco-contribution/calcul (barème Ecomaison 2026, source UNIQUE) — plus de
    // grille répliquée ni de moteur séparé ici. Sans montant explicite du document,
    // l'écran reporte automatiquement le calcul complet dans l'éco du devis.
    // Le choix « déjà incluse / à ajouter » garde l'éco comptée une seule fois.
    let ecoPieces = [];
    try {
      const pieces = Array.isArray(parsed?.pieces_eco_contribution) ? parsed.pieces_eco_contribution : [];
      ecoPieces = pieces.map(pc => ({
        designation: pc.designation,
        quantite: pc.quantite,
        longueur_mm: pc.longueur_mm,
        hauteur_mm: pc.hauteur_mm,
        epaisseur_mm: pc.epaisseur_mm,
        materiau: pc.materiau,
      }));
    } catch (e) { logger.warn(`[devis-fournisseur/parse] pièces éco non lues: ${e.message}`); }

    const totalHt = Number(parsed?.totaux?.total_ht) || null;
    let prixClientHt = null;
    try {
      const { calculPrixImport } = await import('./public/v3/assets/js/core/devis-prix.mjs');
      prixClientHt = calculPrixImport({ montantDocumentHt: totalHt, ecoHt: ecopart.montant_ht, ecoIncluse: parsed?.totaux?.eco_incluse }).prixClientHt;
    } catch { /* le formulaire demandera de confirmer le traitement de l’éco */ }

    return {
      ok: true,
      parsed,
      source: { nom: nomFichier(req.file), empreinte: computeImportHash(req.file.buffer) },
      enrichissement: {
        ecopart,
        eco_pieces: ecoPieces,
        suggestion: { prix_vente_document_ht: totalHt, prix_client_ht: prixClientHt },
      },
    };
  });
});


// Associe un fournisseur parsé à une ligne de la grille des marges.
// Match tolérant : type détecté OU nom, insensible casse/accents, par inclusion.
function matchMargeFournisseur(records, fournisseur) {
  if (!Array.isArray(records) || !records.length || !fournisseur) return null;
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  const needles = [norm(fournisseur.type_detecte), norm(fournisseur.nom)].filter(Boolean);
  for (const rec of records) {
    const f = rec.fields || {};
    if (f.Actif === false) continue;
    const hay = norm(f.Fournisseur);
    if (!hay) continue;
    if (needles.some((n) => n && (hay.includes(n) || n.includes(hay)))) {
      const coef = Number(f.Coefficient);
      return { nom: f.Fournisseur, coefficient: Number.isFinite(coef) && coef > 0 ? coef : null };
    }
  }
  return null;
}

// Associe une catégorie suggérée à une ligne de la grille éco-participation.
function matchEcoParticipation(records, categorie) {
  if (!Array.isArray(records) || !records.length || !categorie) return null;
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  const needle = norm(categorie);
  for (const rec of records) {
    const f = rec.fields || {};
    if (f.Actif === false) continue;
    if (norm(f['Catégorie']) === needle) {
      return { categorie: f['Catégorie'], montant: Number(f['Montant HT']) || 0 };
    }
  }
  return null;
}

app.post('/api/devis/import', requireAuth, upload.single('pdf'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'PDF requis' });
  if (!validatePdfMagicBytes(req.file.buffer)) return res.status(400).json({ error: 'Fichier non reconnu comme PDF (signature %PDF manquante)' });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: 'ANTHROPIC_API_KEY non configurée' });

  const projetId = req.body.projetId || null;
  const clientId = req.body.clientId || null;
  const typeDevis = req.body.type === 'Additif' ? 'Additif' : 'Principal';
  if (typeDevis === 'Additif' && !projetId) {
    return res.status(400).json({ error: 'Devis additif : projetId requis (le projet doit déjà exister)' });
  }

  // Anti-doublon — empreinte du PDF calculée AVANT le parsing (voir services/devis-idempotency).
  // Si l'utilisatrice annule/ferme puis recommence avec le MÊME fichier, on retrouvera le
  // devis déjà créé et on renverra celui-ci au lieu d'en créer un second.
  const importHash = computeImportHash(req.file.buffer);

  // RC Pro 2026 — withKeepAlive : envoie 1 byte toutes les 20s pendant que Claude
  // analyse le PDF (peut prendre 60-120s avec Sonnet 4.5 vision). Sans ça, Cloudflare
  // coupe à 100s sans byte reçu → HTTP 524.
  await withKeepAlive(req, res, async () => {
    // 0. Dédup : ce PDF a-t-il déjà été importé ? Court-circuite tout (pas de re-parsing,
    //    pas de nouveau record). Dégrade proprement si le champ n'existe pas encore en base
    //    (déploiement avant migration) : on log et on continue sans dédup.
    let hashFieldAvailable = true;
    try {
      const dejaImporte = await atFetchFiltered(TABLES.devis.id, buildHashFilterFormula(importHash));
      if (dejaImporte.length > 0) {
        const rec = dejaImporte[0];
        logger.info(`[devis/import] DÉDUP — PDF déjà importé, renvoie devis existant ${rec.id} (${rec.fields?.['Numéro devis'] || '?'})`);
        return {
          ok: true,
          deduplicated: true,
          devis: { id: rec.id },
          devisId: rec.id,
          numero_devis: rec.fields?.['Numéro devis'] || null,
          message: 'Ce devis a déjà été importé (doublon évité).'
        };
      }
    } catch (e) {
      hashFieldAvailable = false;
      logger.warn(`[devis/import] dédup indisponible (champ « ${DEVIS_IMPORT_HASH_FIELD} » manquant ?) — import sans anti-doublon : ${e.message}`);
    }

    // Lire les champs avant toute création : un déploiement sans migration ne
    // doit pas créer un devis incomplet, ni perdre silencieusement l'ordre.
    const controleWinner = new URLSearchParams({ maxRecords: '1' });
    for (const f of FIELDS_WINNER) controleWinner.append('fields[]', f.name);
    try { await atFetchAll(TABLES['lignes-devis'].id, controleWinner.toString()); }
    catch (e) {
      logger.warn({ err: e.message }, '[devis/import] Champs Winner indisponibles ; vérifier scripts/setup-winner-fields.js');
      throw new Error('Import Winner indisponible : les champs Winner doivent être vérifiés par l’administrateur. Aucun devis créé.');
    }
    const t0 = Date.now();
    logger.info(`[devis/import] START parsing ${nomFichier(req.file)} (${req.file.size} bytes, type=${typeDevis}, projetId=${projetId||'auto'})`);
    const parsed = await parseDevisPdf(req.file.buffer);
    parsed.lignes = preparerLignesWinner(parsed.lignes || []);
    const tParse = Date.now() - t0;
    logger.info(`[devis/import] ✓ parsed in ${tParse}ms: ${parsed.lignes?.length || 0} lignes, ${parsed.zones?.length || 0} zones, ${parsed.echeances?.length || 0} échéances`);

    // 1. Création du Devis (header)
    const devisFields = {
      'Numéro devis': parsed.metadata?.numero_devis || `AUTO-${Date.now()}`,
      'Type devis': typeDevis,
      'Milieu': parsed.metadata?.milieu || null,
      'Date devis': parsed.metadata?.date_devis || null,
      "Valable jusqu'au": parsed.metadata?.valable_jusquau || null,
      'Statut': 'Brouillon',
      'Adresse facturation': parsed.adresses?.facturation || '',
      'Adresse livraison': parsed.adresses?.livraison || '',
      'Total HT articles': parsed.totaux?.total_lignes_ht || null,
      'Remise pourcentage': parsed.totaux?.remise_pourcentage ? parsed.totaux.remise_pourcentage / 100 : null,
      'Montant remise': parsed.totaux?.montant_remise || null,
      'Total HT après remise': parsed.totaux?.total_apres_remise || null,
      'Livraison HT': parsed.totaux?.livraison_ht || null,
      'Livraison TVA taux': parsed.totaux?.livraison_tva_taux || null,
      'Pose HT': parsed.totaux?.pose_ht || null,
      'Pose TVA taux': parsed.totaux?.pose_tva_taux || null,
      'Eco-participation mobilier': parsed.totaux?.eco_participation_mobilier || null,
      'Eco-participation électroménager': parsed.totaux?.eco_participation_electromenager || null,
      'Total HT final': parsed.totaux?.total_ht_final || null,
      'TVA taux 1 pourcentage': parsed.totaux?.tva_taux_1_pourcentage || null,
      'TVA taux 1 base': parsed.totaux?.tva_taux_1_base || null,
      'TVA taux 1 montant': parsed.totaux?.tva_taux_1_montant || null,
      'TVA taux 2 pourcentage': parsed.totaux?.tva_taux_2_pourcentage || null,
      'TVA taux 2 base': parsed.totaux?.tva_taux_2_base || null,
      'TVA taux 2 montant': parsed.totaux?.tva_taux_2_montant || null,
      'Total TTC': parsed.totaux?.total_ttc || null,
      'Alertes parsing': parsed.alertes_parsing || '',
      // Empreinte anti-doublon (voir dédup en tête de route). null si le champ n'existe
      // pas encore en base → nettoyé juste après, l'import reste possible.
      [DEVIS_IMPORT_HASH_FIELD]: hashFieldAvailable ? importHash : null
    };
    // --- Résolution Client (par nom normalisé) ---
    // En mode Additif : on récupère le client du projet existant, pas de création auto.
    let resolvedClientId = clientId;
    if (typeDevis === 'Additif' && projetId && !resolvedClientId) {
      try {
        const pr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${projetId}`,
          { headers: { Authorization: `Bearer ${AT_KEY}` } });
        if (pr.ok) {
          const pd = (await pr.json()).fields || {};
          if (Array.isArray(pd['Client']) && pd['Client'][0]) resolvedClientId = pd['Client'][0];
        }
      } catch (e) { /* non bloquant */ }
    }
    if (typeDevis !== 'Additif' && !resolvedClientId && parsed.client?.nom) {
      const nomNorm = String(parsed.client.nom).trim().toUpperCase().replace(/\s+/g,' ');
      const allClients = await atFetchAll(TABLES.clients.id);
      const match = allClients.find(c => (c.fields?.Nom||'').trim().toUpperCase().replace(/\s+/g,' ') === nomNorm);
      if (match) {
        resolvedClientId = match.id;
        logPII(`[devis/import] client existant matché: ${match.fields.Nom}`);
      } else {
        const c = parsed.client;
        const adresseLignes = [c.adresse, [c.cp, c.ville].filter(Boolean).join(' ')].filter(Boolean).join('\n');
        const cf = { Nom: c.nom, Type: 'Particulier' };
        if (c.civilite || c.prenom) cf.Contact = [c.civilite, c.prenom].filter(Boolean).join(' ');
        if (c.email) cf.Email = c.email;
        if (c.telephone_portable || c.telephone_domicile) cf['Téléphone'] = c.telephone_portable || c.telephone_domicile;
        if (adresseLignes) cf.Adresse = adresseLignes;
        cf.Notes = 'Créé automatiquement via import devis';
        const nc = await atCreate(TABLES.clients.id, cf);
        resolvedClientId = nc.id;
        logPII(`[devis/import] nouveau client créé: ${c.nom}`);
      }
    }

    // --- Résolution Projet (création auto si aucun) ---
    let resolvedProjetId = projetId;
    if (!resolvedProjetId && resolvedClientId) {
      const ref = `${parsed.client?.nom || 'Projet'} · ${parsed.metadata?.milieu || ''}`.trim();
      const pf = {
        'Référence': ref,
        'Client': [resolvedClientId],
        'Statut': 'Devis',
        'Description': `Projet créé automatiquement depuis le devis ${parsed.metadata?.numero_devis || ''}`
      };
      if (parsed.totaux?.total_ht_final) pf['Budget HT'] = parsed.totaux.total_ht_final;
      const np = await atCreate(TABLES.projets.id, pf);
      resolvedProjetId = np.id;
      logger.info(`[devis/import] projet créé: ${ref}`);
    }

    if (resolvedProjetId) devisFields['Projet'] = [resolvedProjetId];
    if (resolvedClientId) devisFields['Client'] = [resolvedClientId];

    // Nettoyage des null
    Object.keys(devisFields).forEach(k => { if (devisFields[k] === null || devisFields[k] === '') delete devisFields[k]; });

    const devisRec = await atCreate(TABLES.devis.id, devisFields);
    const devisId = devisRec.id;

    // 2. Création des Zones
    const zoneIdByName = {};
    if (Array.isArray(parsed.zones)) {
      for (const z of parsed.zones) {
        const zoneFields = {
          'Nom zone': z.nom || `Zone ${z.ordre || ''}`,
          'Devis': [devisId],
          'Ordre': z.ordre || null,
          'Marque': z.marque || '',
          'Modèle': z.modele || '',
          'Porte épaisseur': z.porte_epaisseur || '',
          'Modularité': z.modularite || '',
          'Exécution façade': z.execution_facade || '',
          'Coloris façade': z.coloris_facade || '',
          'Chant façade': z.chant_facade || '',
          'Coloris caisson': z.coloris_caisson || '',
          'Exécution côté finition': z.execution_cote_finition || '',
          'Coloris côté finition': z.coloris_cote_finition || '',
          'Type de gorge': z.type_gorge || '',
          'Exécution gorges': z.execution_gorges || '',
          'Finition gorges': z.finition_gorges || '',
          'Profondeur': z.profondeur || '',
          'Option ouverture': z.option_ouverture || '',
          'Profondeur élément bas angle': z.profondeur_element_bas_angle || '',
          'Finition socle': z.finition_socle || '',
          'Coloris joues panneaux': z.coloris_joues_panneaux || '',
          'Finition étagères': z.finition_etageres || ''
        };
        Object.keys(zoneFields).forEach(k => { if (zoneFields[k] === null || zoneFields[k] === '') delete zoneFields[k]; });
        const zr = await atCreate(TABLES['zones-devis'].id, zoneFields);
        zoneIdByName[z.nom] = zr.id;
      }
    }

    // 3. Création des Lignes (en batch 10)
    if (Array.isArray(parsed.lignes)) {
      const lignesBatch = parsed.lignes.map(l => {
        const f = {
          ...champsWinner(l),
          'Position': String(l.position ?? ''),
          'Devis': [devisId],
          'Position parent': l.position_parent || '',
          'Catégorie': l.categorie || null,
          'Code produit': l.code_produit || '',
          'Désignation': l.designation || '',
          'Largeur mm': l.largeur_mm || null,
          'Hauteur mm': l.hauteur_mm || null,
          'Profondeur mm': l.profondeur_mm || null,
          'Sens': l.sens || null,
          'Côté visible': l.cote_visible || null,
          'Quantité': l.quantite ?? null,
          'Unité': l.unite || null,
          'TVA pourcentage': l.tva_pourcentage || null,
          'Montant HT': l.montant_ht ?? null,
          'Eco-participation': l.eco_participation ?? null,
          'Coût final': l.cout_final ?? null,
          'Modèle override': l.modele_override || '',
          'Exécution façade override': l.execution_facade_override || '',
          'Coloris façade override': l.coloris_facade_override || '',
          'Coloris côté finition override': l.coloris_cote_finition_override || '',
          'Alertes': l.alertes || '',
          'Notes': l.notes || ''
        };
        if (l.zone_nom && zoneIdByName[l.zone_nom]) f['Zone'] = [zoneIdByName[l.zone_nom]];
        Object.keys(f).forEach(k => { if (f[k] === null || f[k] === '') delete f[k]; });
        return f;
      });
      await atCreateBatch(TABLES['lignes-devis'].id, lignesBatch);
    }

    // 4. Création des Échéances
    // Les PDF Winner ne contiennent pas de dates absolues — on dérive via libellé + datePose
    // (fix bug Morales, cf. docs/refonte-v3-2026-05-20/bug-morales-echeances.md).
    if (Array.isArray(parsed.echeances)) {
      // Lookup date pose si projet existant (sinon null → fallback date devis)
      let datePose = null;
      if (resolvedProjetId) {
        try {
          const r = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${resolvedProjetId}`, {
            headers: { Authorization: `Bearer ${AT_KEY}` }
          });
          if (r.ok) {
            const pRec = await r.json();
            datePose = pRec?.fields?.['Date pose prévue'] || null;
          }
        } catch (e) {
          logger.warn({ err: e.message, projetId: resolvedProjetId }, 'lookup date pose échec, fallback date devis pour échéances');
        }
      }

      const echeancesEnrichies = enrichEcheancesAvecDates(
        parsed.echeances,
        parsed.metadata?.date_devis || null,
        datePose
      );

      const echeancesBatch = echeancesEnrichies.map(e => {
        const f = {
          'Libellé': e.libelle || '',
          'Devis': [devisId],
          'Ordre': e.ordre || null,
          'Montant prévu': e.montant_prevu || null,
          'Date prévue': e.date_prevue || null,
          'Statut': 'À encaisser'
        };
        Object.keys(f).forEach(k => { if (f[k] === null || f[k] === '') delete f[k]; });
        return f;
      });
      if (echeancesBatch.length) await atCreateBatch(TABLES['echeances-devis'].id, echeancesBatch);
    }

    const tTotal = Date.now() - t0;
    logger.info(`[devis/import] DONE in ${tTotal}ms — devisId=${devisId}, ${parsed.lignes?.length||0} lignes, ${parsed.zones?.length||0} zones`);

    return {
      ok: true,
      devisId,
      duration_ms: tTotal,
      parsed_summary: {
        numero: parsed.metadata?.numero_devis,
        total_ttc: parsed.totaux?.total_ttc,
        lignes: parsed.lignes?.length || 0,
        zones: parsed.zones?.length || 0,
        echeances: parsed.echeances?.length || 0
      }
    };
  });
});

// --- DEVIS : signature → génération commandes fournisseurs + tâches ---
// Le routage catégorie → fournisseur vit désormais dans services/fournisseur-grille.js
// (grille éditable + « jamais de silence »), remplaçant l'ancien mapping figé.

// Tableau BC, lignes structurées, rétro-planning, numéro : services/commande-bc.js
// (une seule forme de BC pour la signature et pour « Créer la commande »).

app.post('/api/devis/:id/sign', requireAuth, async (req, res) => {
  const devisId = req.params.id;
  try {
    // 1. Récup devis + lignes
    const devisUrl = `https://api.airtable.com/v0/${BASE_ID}/${TABLES.devis.id}/${devisId}`;
    const dr = await fetch(devisUrl, { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (!dr.ok) throw new Error('Devis introuvable');
    const devis = await dr.json();
    const dv = devis.fields || {};
    const projetId = Array.isArray(dv['Projet']) ? dv['Projet'][0] : null;
    const numero = dv['Numéro devis'] || devisId;

    if (dv.Statut === 'Signé') return res.status(400).json({ error: 'Déjà signé' });
    if (dv[CHAMP_DETAIL]) {
      const a = await chargerAnnexe(devisId, { genererPdf: false });
      if (dv[PL_QUOTE_FIELD]) verifierVersionCommerciale(dv, a.contenu);
      if (!dv[PL_QUOTE_FIELD] || !await pennylane.trouverAnnexeDevis(dv[PL_QUOTE_FIELD], a.contenu.filename)) return res.status(409).json({ error: 'Crée le devis dans Pennylane et joins sa version actuelle du descriptif avant de confirmer la signature.' });
    }

    // 1bis. Récup nom client + date pose + artisans contractuels via projet
    // Convention numéro commande : `<NOMCLIENT> · <TYPE> · <num devis>-<idx>` — scan visuel rapide.
    // Date pose : sert au rétro-planning des commandes (date envoi = date pose - 105 jours / 3,5 mois).
    // Artisans contractuels : pour la tâche "Notifier artisans — devis signé".
    let clientNom = '';
    let datePose = null;
    let artisansContractuelsNoms = [];
    if (projetId) {
      try {
        const pr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${projetId}`, { headers: { Authorization: `Bearer ${AT_KEY}` } });
        if (pr.ok) {
          const pjson = await pr.json();
          const pfields = pjson.fields || {};
          datePose = pfields['Date pose prévue'] || null;
          const clientIds = Array.isArray(pfields.Client) ? pfields.Client : [];
          if (clientIds.length) {
            const cr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.clients.id}/${clientIds[0]}`, { headers: { Authorization: `Bearer ${AT_KEY}` } });
            if (cr.ok) {
              const cjson = await cr.json();
              clientNom = (cjson.fields?.Nom || '').toUpperCase().trim();
            }
          }
          // Récup artisans contractuels du projet (pour la tâche de notif post-signature)
          const artisanIds = Array.isArray(pfields.Artisans) ? pfields.Artisans : [];
          if (artisanIds.length) {
            try {
              const artisans = await atFetchByIds(TABLES.artisans.id, artisanIds);
              artisansContractuelsNoms = artisans
                .filter(a => a.fields?.Contractuel === true)
                .map(a => a.fields?.Nom || '?');
            } catch(e) { /* non bloquant */ }
          }
        }
      } catch(e) { /* fallback silencieux : pas de nom client → format legacy */ }
    }
    // Rétro-planning : date envoi prévue commandes = date pose - 105 jours (3,5 mois).
    // Si la date calculée est dans le passé, on fallback à today (le BC sort tout de suite).
    const dateEnvoiCommande = dateEnvoiDepuisPose(datePose, new Date().toISOString().slice(0, 10));

    // 2. Récup les lignes du devis (par IDs liés depuis le devis, évite le scan complet de la table)
    const ligneIds = dv['Lignes devis'] || [];
    const lignes = await atFetchByIds(TABLES['lignes-devis'].id, ligneIds);

    // 3. Routage des lignes vers des commandes fournisseurs via la GRILLE (JMG 2026-09-14).
    // Règle 9·58 : AUCUNE ligne n'est jetée en silence. Une ligne dont la catégorie
    // n'est pas reconnue part dans une commande « À classer » VISIBLE (avec la raison) ;
    // le rattachement fournisseur n'est posé que s'il est certain (un seul candidat).
    const fournisseursGrille = await atFetchAll(TABLES.fournisseurs.id).catch(() => []);
    // 3a. Lignes au fournisseur CONNU (Devis express électroménager, 14/10/2026 :
    // Findis) → SON bon de commande, avant la grille par famille : un mitigeur
    // acheté chez FINDIS part chez Findis, pas chez le fournisseur de plans de
    // travail. Montant du BC = prix d'achat + éco (ce que le fournisseur facture),
    // pour que le contrôle de sa facture compare des choses comparables. Les
    // lignes sans fournisseur (Winner) gardent exactement le chemin d'avant.
    const parFournisseur = new Map();
    const lignesGrille = [];
    for (const l of lignes) {
      const fid = (l.fields?.Fournisseur || [])[0];
      const fiche = fid && fournisseursGrille.find(f => f.id === fid);
      if (fiche && !l.fields?.['Ordre Winner']) {
        if (!parFournisseur.has(fid)) parFournisseur.set(fid, { fiche, lignes: [] });
        parFournisseur.get(fid).lignes.push(l);
      } else lignesGrille.push(l);
    }
    const groupesFournisseur = [...parFournisseur.entries()].map(([fid, { fiche, lignes: ls }]) => {
      const nom = String(fiche.fields?.Nom || 'Fournisseur');
      const auPrixAchat = ls.every(l => Number(l.fields?.['Prix achat HT']) > 0);
      const montant = Math.round(ls.reduce((t, l) => t + (auPrixAchat
        ? Number(l.fields['Prix achat HT']) + (Number(l.fields?.['Eco-participation']) || 0)
        : (Number(l.fields?.['Montant HT']) || 0)), 0) * 100) / 100;
      return {
        canon: null, type: nom, ref: nom.toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 20),
        commande: true, grille: false, aClasser: false, parFournisseur: true, auPrixAchat,
        lignes: ls, montant, fournisseurId: fid, fournisseurNom: nom, raison: null, candidats: [],
      };
    });
    // Aucun BC anticipé vide : seules les lignes réellement commandées créent un bon.
    const groupes = [...groupesFournisseur, ...routeCommandesGrille(lignesGrille, fournisseursGrille)];

    // 4. Création des commandes fournisseurs (Sprint v3.1 — BC structurés et modifiables)
    // Pour chaque groupe, on peuple les champs structurés (Contremarque, Contact Tanguy,
    // Référence courte, Lignes BC JSON) + les Notes texte ASCII pour rétrocompatibilité.
    const commandesCreees = [];
    const aClasserCreees = [];   // groupes non reconnus → à router à la main (jamais tus)
    const sansCommande = [];     // Dépose : reportée, sans BC fournisseur
    const membres = await equipeActive();
    const contact = membres.find(m => m.login === req.session.user)?.nom || '';
    let idx = 1;
    let zonesCommande = [];
    try {
      zonesCommande = await atFetchByIds(TABLES['zones-devis'].id, dv['Zones devis'] || []);
    } catch (e) { /* Les lignes restent commandables sans en-tête de modèle. */ }

    for (const g of groupes) {
      const type = g.type;
      const montant = g.montant;
      // Dépose : pas de commande fournisseur, mais on la REPORTE (jamais tue). Le
      // Divers, lui, part en « À classer » depuis le 14/10/2026 (décision JMG).
      if (!g.commande) { sansCommande.push({ type: g.canon, montant, lignes: g.lignes.length }); continue; }
      if (!g.lignes.length) continue;
      const numCmd = numeroBc({ clientNom, type, numeroDevis: numero, idx });
      const lignesType = g.lignes;
      const { texte: tableauTexte } = buildBcTableau(lignesType);
      // En-tête de note : jamais de silence. On dit explicitement à Virginie le
      // fournisseur retenu, OU pourquoi il n'a pas pu l'être (À classer, ambiguïté,
      // absent de la grille) — pour qu'elle route à la main en connaissance de cause.
      const enteteNote = [];
      if (g.aClasser) enteteNote.push(`⚠️ À CLASSER — ${g.raison || `catégorie « ${g.categorieBrute || '—'} » non reconnue`}. Rattacher au bon fournisseur / BC à la main.`);
      else if (g.parFournisseur) enteteNote.push(`Fournisseur (devis) : ${g.fournisseurNom}.${g.auPrixAchat ? ' Montant HT = prix d\'achat + éco-participation, à rapprocher de sa facture.' : ''}`);
      else if (g.fournisseurId) enteteNote.push(`Fournisseur (grille) : ${g.fournisseurNom}.`);
      else if (g.raison) enteteNote.push(`⚠️ Fournisseur à choisir — ${g.raison}.`);
      const notesPrefill = (enteteNote.length ? enteteNote.join('\n') + '\n\n' : '') +
        `[Auto-généré depuis devis ${numero} signé le ${dateFr(new Date())}]\n\nContenu prévisionnel (à valider/ajuster avant envoi au fournisseur, SANS MONTANTS) :\n\n${tableauTexte}`;
      const cf = champsCommande({
        numCmd, groupe: g, notes: notesPrefill, clientNom, projetId, contact,
        dateEnvoi: dateEnvoiCommande, modele: modeleDepuisLignes(g.lignes, zonesCommande),
        today: new Date().toISOString().slice(0, 10),
      });
      const c = await atCreate(TABLES.commandes.id, cf);
      commandesCreees.push({ id: c.id, type, montant, numero: numCmd, fournisseur: g.fournisseurNom || null, aClasser: !!g.aClasser });
      if (g.aClasser) aClasserCreees.push({ id: c.id, numero: numCmd, categorie: g.categorieBrute, lignes: lignesType.length });
      idx++;
    }

    // 5. Création des tâches de suivi (Sprint v3.2 — workflow signature complet)
    const today = new Date().toISOString().slice(0,10);
    const plus7 = new Date(Date.now()+7*86400000).toISOString().slice(0,10);
    const plus60 = new Date(Date.now()+60*86400000).toISOString().slice(0,10);
    const dateEnvoiTxt = dateEnvoiCommande ? ` (date envoi prévue : ${dateEnvoiCommande})` : '';
    const artisansNoms = artisansContractuelsNoms.length
      ? artisansContractuelsNoms.join(', ')
      : 'aucun artisan contractuel rattaché — vérifier la fiche projet';
    const tachesFields = [
      { 'Titre': `Envoyer facture acompte — ${numero}`, 'Assignée à': 'Virginie', 'Priorité': 'Haute', 'Statut': 'À faire', 'Échéance': today, 'Description': `BC signé ${numero}. Générer et envoyer facture acompte (30%) au client.` },
      { 'Titre': `Envoyer commandes fournisseurs — ${numero}`, 'Assignée à': 'Virginie', 'Priorité': 'Haute', 'Statut': 'À faire', 'Échéance': plus7, 'Description': `${commandesCreees.length} commande(s) à envoyer${dateEnvoiTxt} : ${commandesCreees.map(c=>c.type).join(', ')}.` },
      // Workflow JMG 2026-05-21 : à signature, notifier les artisans contractuels que leur devis est OK
      // et qu'ils peuvent émettre leurs factures, en annonçant le rappel planning à 2 mois.
      { 'Titre': `Notifier artisans contractuels — devis ${numero} signé`, 'Assignée à': 'Virginie', 'Priorité': 'Haute', 'Statut': 'À faire', 'Échéance': today, 'Description': `Devis client ${numero} signé. Prévenir ${artisansNoms} : devis artisan OK → peuvent envoyer leurs factures. Annoncer que nous reviendrons dans 2 mois pour la planification chantier exacte.` },
      // Rappel planification chantier auto à J+60 — workflow découverte → signature → ... → planning à 2 mois.
      { 'Titre': `Planifier chantier — devis ${numero}`, 'Assignée à': 'Sébastien', 'Priorité': 'Moyenne', 'Statut': 'À faire', 'Échéance': plus60, 'Description': `Définir le planning exact du chantier (équipe + dates intervention) pour le BC ${numero}. Recontacter les artisans contractuels pour caler leurs créneaux.` },
    ];
    // Jamais de silence : si des lignes n'ont pas pu être classées, on ouvre une
    // tâche explicite pour que Virginie les route (plutôt que de les perdre).
    if (aClasserCreees.length) {
      tachesFields.push({
        'Titre': `Router ${aClasserCreees.length} commande(s) « À classer » — ${numero}`,
        'Assignée à': 'Virginie', 'Priorité': 'Haute', 'Statut': 'À faire', 'Échéance': today,
        'Description': `Des lignes du devis ${numero} n'ont pas de fournisseur déductible (Divers hors catalogue, ou catégorie non reconnue). BC créés « À classer » : ${aClasserCreees.map(a => `${a.numero} (${a.categorie || '—'}, ${a.lignes} ligne(s))`).join(' ; ')}. Rattache chacun au bon fournisseur / BC.`,
      });
    }
    for (const t of tachesFields) {
      if (!membres.some(m => m.nom === t['Assignée à'])) delete t['Assignée à'];
      if (projetId) t['Projet'] = [projetId];
    }
    await atCreateBatch(TABLES.taches.id, tachesFields);

    // 6. MAJ du statut devis + projet
    // À la signature : Statut → Commandes ET Phase commerciale → Signé (P2 — la signature
    // du devis force la phase commerciale, le pipeline ne doit pas rester sur Découverte/Dessin).
    await atPatch(TABLES.devis.id, devisId, { 'Statut': 'Signé' });
    if (projetId) {
      try { await atPatch(TABLES.projets.id, projetId, { 'Statut': 'Commandes', 'Phase commerciale': 'Signé' }); } catch(e){}
    }

    // 7. Étape 2 Pennylane : à la signature, générer les factures BROUILLON d'échéance
    // (tout prêt ; Virginie envoie chacune au bon moment). NON BLOQUANT : un échec
    // Pennylane ne doit jamais faire échouer la signature. Homonyme client ambigu → sauté
    // (pas de doublon auto), l'utilisatrice les générera via le bouton après avoir tranché.
    let facturesEcheances = null;
    if (process.env.PENNYLANE_API_KEY && (dv['Échéances devis'] || []).length) {
      try {
        const clientId = await clientIdPourDevis(dv);
        if (clientId) {
          const resolved = await resolvePennylaneCustomer(clientId, {});
          if (resolved.needsCustomerConfirmation) {
            facturesEcheances = { skipped: 'client Pennylane ambigu — à générer via le bouton après confirmation' };
          } else if (resolved.error) {
            facturesEcheances = { skipped: resolved.error };
          } else {
            const out = await createEcheanceDraftInvoicesForDevis(devis, resolved.customerId);
            facturesEcheances = { created: out.created, customerCreated: resolved.customerCreated };
          }
        }
      } catch (e) {
        logger.warn({ err: e.message, devisId }, '[devis/sign] génération factures échéance Pennylane échouée (non bloquant)');
        facturesEcheances = { error: e.message };
      }
    }

    res.json({
      ok: true,
      commandes_creees: commandesCreees.length,
      taches_creees: tachesFields.length,
      detail: commandesCreees,
      a_classer: aClasserCreees.length,          // lignes non reconnues → BC « À classer » (jamais perdues)
      sans_commande: sansCommande,               // Dépose : reportée, sans BC fournisseur
      factures_echeances: facturesEcheances,
    });
  } catch (e) {
    logger.error('[devis/sign] error:', e);
    res.status(500).json({ error: e.message });
  }
});

// --- DEVIS EXPRESS : création du devis client (P-H4) ---
// Le Devis express s'arrêtait au chiffrage : le bouton « Créer le devis client »
// était désactivé depuis l'origine. Cette route ferme la chaîne
// devis fournisseur → prix client → DEVIS CLIENT, lequel alimente ensuite la
// signature (bons de commande), les échéances et les brouillons Pennylane.
//
// Rattachement (choix JMG 27/08) : un projet existant, ou un client dont le
// projet est créé à la volée — même logique que l'import de devis Winner.
//
// requireAuth et non requireAdmin : le Devis express est ouvert à toute
// l'équipe, et le devis créé part en BROUILLON. À restreindre si Virginie
// préfère que seule elle puisse créer des devis.
// ── Devis express : briques partagées (fournisseur ET électroménager) ──────
// Projet du devis : existant, ou créé à la volée pour le client choisi (choix
// JMG 27/08). Renvoie { erreur: {status, message} } plutôt que de lever.
async function projetPourDevisExpress({ projetId, clientId, libelle, budgetHt, description, devisId }) {
  if (projetId) {
    const [p] = await atFetchByIds(TABLES.projets.id, [projetId]);
    if (!p) return { erreur: { status: 404, message: 'Projet introuvable' } };
    return { projetId, clientId: (p.fields?.Client || [])[0] || clientId || null, projet: p, projetCree: false };
  }
  const [c] = await atFetchByIds(TABLES.clients.id, [clientId]);
  if (!c) return { erreur: { status: 404, message: 'Client introuvable' } };
  const np = await atCreate(TABLES.projets.id, {
    'Référence': referenceProjet(c.fields?.Nom, libelle),
    'Client': [clientId],
    ...(devisId ? { Devis: [devisId] } : {}),
    'Statut': 'Devis',
    'Description': description || 'Projet créé depuis le Devis express',
    'Budget HT': Math.round(Number(budgetHt) * 100) / 100,
  });
  logger.info({ projetId: np.id }, '[devis-express] projet créé');
  return { projetId: np.id, clientId, projet: np, projetCree: true };
}

// Type du nouveau devis : « Additif » si le projet a déjà un devis principal en
// vie (non refusé). Avant, le Devis express posait TOUJOURS « Principal » : le
// projet LAGO s'est retrouvé avec deux devis principaux (EXP-2026-002, 13/10).
async function typeDevisParDefaut(projet) {
  const ids = projet?.fields?.Devis || [];
  if (!ids.length) return 'Principal';
  const devis = await atFetchByIds(TABLES.devis.id, ids);
  const principalVivant = devis.some(d => (d.fields?.['Type devis'] || 'Principal') === 'Principal' && d.fields?.Statut !== 'Refusé');
  return principalVivant ? 'Additif' : 'Principal';
}

// Numéro séquentiel EXP-AAAA-NNN, calculé sur les numéros RÉELLEMENT présents
// (et non sur un compteur, qui rendrait un numéro déjà pris après une suppression).
async function prochainNumeroExpress() {
  const tousDevis = await atFetchAll(TABLES.devis.id);
  return numeroDevisExpress(tousDevis.map(d => d.fields?.['Numéro devis']), new Date().getFullYear());
}

// Création de lignes tolérante aux champs pas encore migrés (« Prix achat HT »,
// « Fournisseur » : scripts/setup-prix-achat-fields.js). Airtable refuse le lot
// entier sur un champ inconnu : on retire CE champ et on recommence, et on le DIT.
async function atCreateBatchTolerant(tableId, records) {
  let restants = records.map(r => ({ ...r }));
  const ignores = [];
  for (let i = 0; i < 6; i++) {
    try {
      return { records: await atCreateBatch(tableId, restants), ignores };
    } catch (e) {
      const m = /Unknown field name:\s*"([^"]+)"/i.exec(e.message || '');
      if (!m || !restants.some(r => m[1] in r)) throw e;
      restants = restants.map(r => { const c = { ...r }; delete c[m[1]]; return c; });
      ignores.push(m[1]);
    }
  }
  return { records: await atCreateBatch(tableId, restants), ignores };
}
const avertirChampsIgnores = ignores => ignores.length
  ? [`Champ(s) absent(s) d'Airtable, non enregistré(s) : ${ignores.join(', ')} — lancer scripts/setup-prix-achat-fields.js`]
  : [];

require('./services/devis-detail-routes')(app, { requireAdmin, TABLES, atFetchAll, atFetchByIds, atFetchFiltered, atCreate, atCreateBatch, atPatch, projetPourDevisExpress, typeDevisParDefaut, todayISO });

app.post('/api/devis-express/creer-devis', requireAdmin, async (req, res) => {
  const b = req.body || {};
  const { projetId, clientId, designation, tvaTaux, ecoHt, origine, famille, prixAchatHt } = b;
  let prixClientHt = b.prixClientHt;
  try {
    if (!projetId && !clientId) return res.status(400).json({ error: 'projetId ou clientId requis' });

    if (b.montantDocumentHt !== undefined) {
      const { calculPrixImport } = await import('./public/v3/assets/js/core/devis-prix.mjs');
      try { prixClientHt = calculPrixImport({ montantDocumentHt: b.montantDocumentHt, ecoHt: ecoHt ?? 0, ecoIncluse: b.ecoIncluse }).prixClientHt; }
      catch (e) { return res.status(422).json({ error: e.message }); }
    }

    if (!(Number(prixClientHt) > 0)) return res.status(422).json({ error: 'Prix client HT requis' });
    // 1. Projet : existant, ou créé à la volée pour le client choisi.
    const pr = await projetPourDevisExpress({ projetId, clientId, libelle: designation, budgetHt: prixClientHt });
    if (pr.erreur) return res.status(pr.erreur.status).json({ error: pr.erreur.message });
    const typeDevis = ['Principal', 'Additif'].includes(b.typeDevis) ? b.typeDevis : await typeDevisParDefaut(pr.projet);

    // 2. Numéro + 3. champs du devis et ligne unique.
    const numero = await prochainNumeroExpress();
    const { fields, ligne, coherence, avertissements } = construireDevisClient({
      numero,
      designation,
      descriptif: b.descriptif,
      prixClientHt: Number(prixClientHt),
      tvaTaux: Number(tvaTaux),
      ecoHt: Number(ecoHt) || 0,
      dateDevis: todayISO(),
      origine,
      typeDevis,
      categorie: famille || '',
      prixAchatHt: Number(prixAchatHt) || null,
    });
    // Un devis dont le TTC ne se retrouve pas depuis les bases casserait la
    // facturation des semaines plus tard, sans bruit. On refuse tout de suite.
    if (!coherence.ok) {
      return res.status(422).json({ error: 'Totaux incohérents — devis non créé', avertissements, coherence });
    }

    fields['Projet'] = [pr.projetId];
    if (pr.clientId) fields['Client'] = [pr.clientId];
    Object.keys(fields).forEach(k => { if (fields[k] === null || fields[k] === '') delete fields[k]; });

    const devisRec = await atCreate(TABLES.devis.id, fields);

    // 4. Ligne du devis. Non bloquant : un devis sans sa ligne reste exploitable
    //    (les totaux sont sur le devis), mais l'échec est DIT, pas avalé.
    let ligneCreee = true;
    try {
      const lf = { ...ligne, 'Devis': [devisRec.id] };
      Object.keys(lf).forEach(k => { if (lf[k] === null || lf[k] === '') delete lf[k]; });
      const { ignores } = await atCreateBatchTolerant(TABLES['lignes-devis'].id, [lf]);
      avertissements.push(...avertirChampsIgnores(ignores));
    } catch (e) {
      ligneCreee = false;
      avertissements.push('La ligne du devis n\'a pas pu être créée : ' + e.message);
      logger.warn({ err: e.message, devisId: devisRec.id }, '[devis-express] ligne non créée');
    }

    logger.info({ devisId: devisRec.id, numero, projetCree: pr.projetCree, typeDevis }, '[devis-express] devis client créé');
    res.json({
      ok: true,
      devisId: devisRec.id,
      numero,
      projetId: pr.projetId,
      projetCree: pr.projetCree,
      typeDevis,
      ligneCreee,
      avertissements,
    });
  } catch (e) {
    logger.error({ err: e.message }, '[devis-express] création KO');
    res.status(500).json({ error: e.message });
  }
});

// ── Devis express ÉLECTROMÉNAGER (projets FINDIS) — demande JMG 14/10/2026 ──
// 1) /lire : PDF imprimé depuis FINDIS (lu par son TEXTE, exact) ou captures
//    d'écran (lues par l'IA premium). Ne crée rien : renvoie les articles à cocher.
// 2) /creer-devis : un devis client, une ligne par article retenu, avec prix
//    d'achat et fournisseur Findis → marge par partie + BC Findis à la signature.
const uploadFindis = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 8 },
  fileFilter: (req, file, cb) => {
    if (/^(application\/pdf|image\/(png|jpeg|webp|gif))$/.test(file.mimetype)) cb(null, true);
    else cb(new Error('Seuls les PDF et les images (PNG, JPEG, WebP) sont acceptés'));
  },
});

app.post('/api/devis-express/findis/lire', requireAdmin, (req, res, next) => {
  uploadFindis.array('fichiers', 8)(req, res, err => {
    if (err) return res.status(400).json({ error: err.message });
    next();
  });
}, async (req, res) => {
  // Noms accentués réparés (busboy les décode en latin1 : « nÂ° ») — même module que la PR #119.
  const fichiers = (req.files || []).map(f => ({ ...f, originalname: nomFichier(f) }));
  if (!fichiers.length) return res.status(400).json({ error: 'Dépose le PDF du projet FINDIS ou ses captures d\'écran' });
  await withKeepAlive(req, res, async () => {
    const t0 = Date.now();
    const lu = await lireProjetFindis(fichiers);
    const { articles, alertes, comparatifs } = normaliserArticles(lu, { nbFichiers: fichiers.length });
    let fournisseurFindis = null;
    try { fournisseurFindis = await fournisseurParNom('Findis'); } catch (e) { /* dit plus bas */ }
    logger.info({ fichiers: fichiers.length, articles: articles.length, lectures: lu.lectures, ms: Date.now() - t0 }, '[findis/lire] projet lu');
    return {
      ok: true,
      projetFindis: lu.projet_findis || null,
      articles,
      comparatifs,
      lectures: lu.lectures,
      alertes: [
        ...alertes,
        ...lu.alertes,
        ...(fournisseurFindis ? [] : ['Aucune fiche « Findis » dans les Fournisseurs : les lignes partiront sans fournisseur (ajoute-la dans Admin).']),
      ],
    };
  });
});

// Fiche Fournisseurs par nom (casse et accents ignorés).
async function fournisseurParNom(nom) {
  const cible = String(nom).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  const tous = await atFetchAll(TABLES.fournisseurs.id);
  return tous.find(f => String(f.fields?.Nom || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim() === cible) || null;
}

// Contrôle serveur des articles renvoyés par l'écran (jamais cru sur parole).
const FAMILLES_ELECTRO = ['Électroménager', 'Robinetterie', 'Luminaire'];
function articlesValidesElectro(liste) {
  const erreurs = [];
  const articles = (Array.isArray(liste) ? liste : []).map((a, i) => {
    const n = v => (v == null || v === '' ? null : Number(v));
    const art = {
      reference: String(a.reference || '').slice(0, 60),
      marque: String(a.marque || '').slice(0, 80),
      libelle: String(a.libelle || '').slice(0, 200),
      typeFindis: String(a.typeFindis || '').slice(0, 120),
      famille: FAMILLES_ELECTRO.includes(a.famille) ? a.famille : 'Électroménager',
      quantite: Math.round(n(a.quantite) || 0),
      venteTtcUnit: n(a.venteTtcUnit),
      achatHtUnit: n(a.achatHtUnit),
      promoHtUnit: n(a.promoHtUnit),
      promoRetenue: !!a.promoRetenue,
      achatRetenuHtUnit: n(a.achatRetenuHtUnit),
      ecoHtUnit: n(a.ecoHtUnit) || 0,
      notes: Array.isArray(a.notes) ? a.notes.map(x => String(x).slice(0, 200)).slice(0, 8) : [],
    };
    const nom = art.reference || art.libelle || `article ${i + 1}`;
    if (!(art.quantite >= 1)) erreurs.push(`${nom} : quantité invalide`);
    if (!(art.venteTtcUnit > 0)) erreurs.push(`${nom} : prix de vente invalide`);
    if (!(art.achatRetenuHtUnit >= 0)) erreurs.push(`${nom} : prix d'achat invalide`);
    if (!(art.ecoHtUnit >= 0)) erreurs.push(`${nom} : éco-participation invalide`);
    return art;
  });
  if (!articles.length) erreurs.push('Aucun article retenu');
  return { articles, erreurs };
}

app.post('/api/devis-express/findis/creer-devis', requireAdmin, async (req, res) => {
  const b = req.body || {};
  try {
    if (!b.projetId && !b.clientId) return res.status(400).json({ error: 'projetId ou clientId requis' });
    const { articles, erreurs } = articlesValidesElectro(b.articles);
    if (erreurs.length) return res.status(422).json({ error: erreurs.join(' · ') });
    const tvaTaux = [5.5, 10, 20].includes(Number(b.tvaTaux)) ? Number(b.tvaTaux) : 20;

    const libelle = articles.length === 1 ? `${articles[0].marque} ${articles[0].libelle}`.trim() : 'Électroménager';
    const totalTtc = articles.reduce((t, a) => t + a.venteTtcUnit * a.quantite, 0);
    const pr = await projetPourDevisExpress({
      projetId: b.projetId, clientId: b.clientId, libelle,
      budgetHt: totalTtc / (1 + tvaTaux / 100), description: 'Projet créé depuis le Devis express électroménager',
    });
    if (pr.erreur) return res.status(pr.erreur.status).json({ error: pr.erreur.message });
    const typeDevis = ['Principal', 'Additif'].includes(b.typeDevis) ? b.typeDevis : await typeDevisParDefaut(pr.projet);
    const findis = await fournisseurParNom('Findis').catch(() => null);

    const numero = await prochainNumeroExpress();
    const r = construireDevisElectro({
      numero, articles, tvaTaux, dateDevis: todayISO(), typeDevis,
      projetFindis: String(b.projetFindis || '').replace(/\D/g, '').slice(0, 12),
      fournisseurId: findis ? findis.id : null,
    });
    if (!r.coherence.ok) return res.status(422).json({ error: 'Totaux incohérents — devis non créé', avertissements: r.avertissements, coherence: r.coherence });

    const avertissements = [...r.avertissements];
    if (!findis) avertissements.push('Aucune fiche « Findis » dans les Fournisseurs : lignes sans fournisseur, le BC passera par la grille.');
    // Double compte possible : l'électroménager figure parfois déjà dans le devis
    // Winner du projet (ex. SMEG du 678/1/1). On le DIT, on ne bloque pas.
    try {
      const autres = pr.projet?.fields?.Devis || [];
      if (autres.length) {
        const devisAutres = await atFetchByIds(TABLES.devis.id, autres);
        const vivants = devisAutres.filter(d => d.fields?.Statut !== 'Refusé');
        const lignesIds = vivants.flatMap(d => d.fields?.['Lignes devis'] || []);
        const lignesAutres = lignesIds.length ? await atFetchByIds(TABLES['lignes-devis'].id, lignesIds) : [];
        const electro = lignesAutres.filter(l => /lectro/i.test(l.fields?.['Catégorie'] || '') && !(l.fields?.Fournisseur || []).length);
        if (electro.length) {
          const num = vivants.filter(d => (d.fields?.['Lignes devis'] || []).some(id => electro.some(l => l.id === id))).map(d => d.fields?.['Numéro devis']).join(', ');
          avertissements.push(`Le devis ${num} de ce projet contient déjà ${electro.length} ligne(s) d'électroménager : vérifie qu'il n'est pas compté deux fois.`);
        }
      }
    } catch (e) { logger.warn({ err: e.message }, '[findis/creer-devis] contrôle double compte impossible'); }

    const fields = { ...r.fields, 'Projet': [pr.projetId], ...(pr.clientId ? { 'Client': [pr.clientId] } : {}) };
    Object.keys(fields).forEach(k => { if (fields[k] === null || fields[k] === '') delete fields[k]; });
    const devisRec = await atCreate(TABLES.devis.id, fields);

    const lignes = r.lignes.map(l => {
      const lf = { ...l, 'Devis': [devisRec.id] };
      Object.keys(lf).forEach(k => { if (lf[k] === null || lf[k] === '') delete lf[k]; });
      return lf;
    });
    let lignesCreees = 0;
    try {
      const { records, ignores } = await atCreateBatchTolerant(TABLES['lignes-devis'].id, lignes);
      lignesCreees = records.length;
      avertissements.push(...avertirChampsIgnores(ignores));
    } catch (e) {
      avertissements.push(`Les lignes du devis n'ont pas pu être créées : ${e.message}`);
      logger.warn({ err: e.message, devisId: devisRec.id }, '[findis/creer-devis] lignes non créées');
    }

    logger.info({ devisId: devisRec.id, numero, lignes: lignesCreees, typeDevis, projetFindis: b.projetFindis }, '[findis/creer-devis] devis électroménager créé');
    res.json({
      ok: true, devisId: devisRec.id, numero, projetId: pr.projetId, projetCree: pr.projetCree,
      typeDevis, lignesCreees, totaux: r.totaux, avertissements,
    });
  } catch (e) {
    logger.error({ err: e.message }, '[findis/creer-devis] création KO');
    res.status(500).json({ error: e.message });
  }
});

// --- DEVIS : artefacts générés par une signature (BC + tâches) ---
// Retour Virginie 2026-08 (dossier MORALES) : « certaines commandes apparaissent
// en double ». Cause : un devis signé génère 4 BC + les tâches de suivi ; le
// repasser à « Refusé » via le PATCH générique n'a AUCUN effet de bord, donc ces
// artefacts survivent et se cumulent avec ceux du devis réellement accepté.
// Ces deux routes permettent de les retrouver et de les supprimer À LA COCHE.
// Rien n'est jamais supprimé automatiquement : un BC confirmé par un AR existe
// pour de vrai chez le fournisseur, même si le devis client a été refusé.
app.get('/api/devis/:id/generes', requireAuth, async (req, res) => {
  const devisId = req.params.id;
  try {
    const devis = (await atFetchByIds(TABLES.devis.id, [devisId]))[0];
    if (!devis) return res.status(404).json({ error: 'Devis introuvable' });
    const dv = devis.fields || {};
    const numero = dv['Numéro devis'] || '';
    const projetId = (dv['Projet'] || [])[0] || null;

    // Sans numéro de devis, aucun rattachement fiable n'est possible : on le DIT
    // plutôt que de renvoyer une liste vide qui ferait croire qu'il n'y a rien.
    if (!numero) {
      return res.json({
        ok: true, numero: '', statut: dv.Statut || '', rien: true,
        indetermine: 'Ce devis n\'a pas de numéro : impossible de retrouver ce que sa signature a généré.',
        commandes: [], taches: [], echeancesFacturees: [],
        totalSupprimables: 0, totalSuggere: 0, aRisque: 0,
      });
    }

    let commandes = [], taches = [];
    if (projetId) {
      const projet = (await atFetchByIds(TABLES.projets.id, [projetId]))[0];
      const cmdIds = projet?.fields?.['Commandes'] || [];
      const tacheIds = projet?.fields?.['Tâches'] || [];
      [commandes, taches] = await Promise.all([
        cmdIds.length ? atFetchByIds(TABLES.commandes.id, cmdIds) : [],
        tacheIds.length ? atFetchByIds(TABLES.taches.id, tacheIds) : [],
      ]);
    }

    // Échéances du devis + repérage de celles déjà facturées (Pennylane ou
    // facture client FC-…). On ne les supprime jamais : une facture émise se
    // traite en compta. On les remonte pour que l'écran le dise.
    const echIds = dv['Échéances devis'] || [];
    const echeancesRaw = echIds.length ? await atFetchByIds(TABLES['echeances-devis'].id, echIds) : [];
    let facturesClients = [];
    if (echeancesRaw.length) {
      try { facturesClients = await atFetchAll(TABLES['factures-clients'].id); }
      catch (e) { logger.warn({ err: e.message, devisId }, '[devis/generes] factures clients KO'); }
    }
    const echeances = echeancesRaw.map(e => {
      const fc = facturesClients.find(f => (f.fields?.['Échéance liée'] || []).includes(e.id));
      return {
        id: e.id,
        libelle: e.fields?.['Libellé'] || '',
        montantPrevu: e.fields?.['Montant prévu'] || 0,
        facturePennylaneId: e.fields?.[PL_ECH_FIELD] || null,
        numeroFacture: fc?.fields?.['Numéro'] || null,
      };
    });

    const resume = resumeGeneres({
      numero,
      commandes: commandes.map(c => ({
        id: c.id,
        numero: c.fields?.['Numéro'] || '',
        type: c.fields?.['Référence courte'] || c.fields?.['Type'] || '',
        statut: c.fields?.['Statut'] || '',
        montantHT: c.fields?.['Montant HT'] || 0,
        montantAR: c.fields?.['Montant AR'] || 0,
        factureRecue: !!c.fields?.['Facture reçue'],
        notes: c.fields?.['Notes'] || '',
      })),
      taches: taches.map(t => ({
        id: t.id,
        titre: t.fields?.['Titre'] || '',
        statut: t.fields?.['Statut'] || '',
        assigneeA: t.fields?.['Assignée à'] || '',
        echeance: t.fields?.['Échéance'] || '',
        description: t.fields?.['Description'] || '',
      })),
      echeances,
    });

    res.json({ ok: true, statut: dv.Statut || '', ...resume });
  } catch (e) {
    logger.error({ err: e.message, devisId }, '[devis/generes] error');
    res.status(500).json({ error: e.message });
  }
});

// Suppression des artefacts COCHÉS. requireAdmin : aligné sur l'ACL commandes
// (DELETE: admin). Les ids reçus sont re-vérifiés côté serveur contre la
// détection — un id qui n'appartient pas à ce devis est REJETÉ, pas supprimé.
app.post('/api/devis/:id/generes/supprimer', requireAuth, requireAdmin, async (req, res) => {
  const devisId = req.params.id;
  const { commandeIds = [], tacheIds = [] } = req.body || {};
  try {
    const devis = (await atFetchByIds(TABLES.devis.id, [devisId]))[0];
    if (!devis) return res.status(404).json({ error: 'Devis introuvable' });
    const dv = devis.fields || {};
    const numero = dv['Numéro devis'] || '';
    if (!numero) return res.status(400).json({ error: 'Devis sans numéro : rattachement impossible' });
    const projetId = (dv['Projet'] || [])[0] || null;
    if (!projetId) return res.status(400).json({ error: 'Devis sans projet' });

    const projet = (await atFetchByIds(TABLES.projets.id, [projetId]))[0];
    const cmdIdsProjet = projet?.fields?.['Commandes'] || [];
    const tacheIdsProjet = projet?.fields?.['Tâches'] || [];
    const [commandes, taches] = await Promise.all([
      cmdIdsProjet.length ? atFetchByIds(TABLES.commandes.id, cmdIdsProjet) : [],
      tacheIdsProjet.length ? atFetchByIds(TABLES.taches.id, tacheIdsProjet) : [],
    ]);

    const cmdDetectees = commandesGenereesPar(commandes.map(c => ({
      id: c.id,
      numero: c.fields?.['Numéro'] || '',
      statut: c.fields?.['Statut'] || '',
      montantAR: c.fields?.['Montant AR'] || 0,
      factureRecue: !!c.fields?.['Facture reçue'],
      notes: c.fields?.['Notes'] || '',
    })), numero);
    const tchDetectees = tachesGenereesPar(taches.map(t => ({
      id: t.id,
      titre: t.fields?.['Titre'] || '',
      statut: t.fields?.['Statut'] || '',
      description: t.fields?.['Description'] || '',
    })), numero);

    const cmdFiltre = filtrerIdsAutorises(commandeIds, cmdDetectees);
    const tchFiltre = filtrerIdsAutorises(tacheIds, tchDetectees);

    const supprimes = { commandes: [], taches: [] };
    const echecs = [];
    for (const id of cmdFiltre.autorises) {
      try { await atDelete(TABLES.commandes.id, id); supprimes.commandes.push(id); }
      catch (e) { echecs.push({ id, table: 'commandes', erreur: e.message }); }
    }
    for (const id of tchFiltre.autorises) {
      try { await atDelete(TABLES.taches.id, id); supprimes.taches.push(id); }
      catch (e) { echecs.push({ id, table: 'taches', erreur: e.message }); }
    }

    logger.info({
      devisId, numero,
      commandesSupprimees: supprimes.commandes.length,
      tachesSupprimees: supprimes.taches.length,
      rejetes: cmdFiltre.rejetes.length + tchFiltre.rejetes.length,
      echecs: echecs.length,
    }, '[devis/generes/supprimer] nettoyage');

    res.json({
      ok: true,
      supprimes,
      total: supprimes.commandes.length + supprimes.taches.length,
      rejetes: [...cmdFiltre.rejetes, ...tchFiltre.rejetes],
      echecs,
    });
  } catch (e) {
    logger.error({ err: e.message, devisId }, '[devis/generes/supprimer] error');
    res.status(500).json({ error: e.message });
  }
});

// --- DEVIS SIGNÉ : lignes restées sans bon de commande (retour Virginie 14/10/2026) ---
// Devis 650/1/1 (meuble LAGO) : ses 3 lignes, classées « Divers » à l'import, ne
// sont parties dans aucun BC à la signature (Divers = pas de BC automatique), et
// rien ne le disait. Le seul BC (« Plan de travail », vide par conception) supprimé,
// il n'existait aucun moyen de refaire la commande d'un devis déjà signé. Ces deux
// routes montrent ces lignes et les mettent dans un BC — même forme qu'à la signature.
const CATEGORIES_COMMANDE_MANUELLE = [...Object.keys(CANON_BC), 'À classer'];

// BC du devis = BC du projet que la signature (ou ce bouton) a générés pour CE
// numéro de devis — même détection que le nettoyage des artefacts (Notes, Numéro).
async function bcDuDevis(dv) {
  const numero = dv['Numéro devis'] || '';
  const projetId = (dv['Projet'] || [])[0] || null;
  if (!numero || !projetId) return { numero, projetId, projet: null, commandes: [] };
  const projet = (await atFetchByIds(TABLES.projets.id, [projetId]))[0] || null;
  const cmdIds = projet?.fields?.['Commandes'] || [];
  const toutes = cmdIds.length ? await atFetchByIds(TABLES.commandes.id, cmdIds) : [];
  const commandes = toutes.filter(c =>
    estAutoGenerePar(c.fields?.['Notes'], numero) || matchNumero(c.fields?.['Numéro'], numero));
  return { numero, projetId, projet, commandes };
}

app.get('/api/devis/:id/lignes-sans-commande', requireAuth, async (req, res) => {
  const devisId = req.params.id;
  try {
    const devis = (await atFetchByIds(TABLES.devis.id, [devisId]))[0];
    if (!devis) return res.status(404).json({ error: 'Devis introuvable' });
    const dv = devis.fields || {};
    // Avant signature, les commandes n'existent pas encore : rien à comparer.
    if (dv.Statut !== 'Signé') return res.json({ ok: true, signe: false, lignes: [], commandes: 0 });
    const { numero, commandes } = await bcDuDevis(dv);
    if (!numero) {
      return res.json({ ok: true, signe: true, lignes: [], commandes: 0,
        indetermine: 'Ce devis n\'a pas de numéro : impossible de retrouver ses bons de commande.' });
    }
    const lignes = await atFetchByIds(TABLES['lignes-devis'].id, dv['Lignes devis'] || []);
    const r = lignesSansCommande(lignes, commandes.map(c => c.fields?.['Lignes BC']));
    res.json({ ok: true, signe: true, numero, commandes: commandes.length, categories: CATEGORIES_COMMANDE_MANUELLE, ...r });
  } catch (e) {
    logger.error({ err: e.message, devisId }, '[devis/lignes-sans-commande] error');
    res.status(500).json({ error: e.message });
  }
});

// Crée UN bon de commande avec les lignes cochées. requireAdmin : aligné sur l'ACL
// commandes (POST: admin). Les lignes sont re-vérifiées côté serveur : une ligne
// déjà portée par un BC du devis, ou étrangère au devis, est REFUSÉE (pas de doublon).
app.post('/api/devis/:id/commande-lignes', requireAuth, requireAdmin, async (req, res) => {
  const devisId = req.params.id;
  const { ligneIds = [], categorie } = req.body || {};
  try {
    if (!Array.isArray(ligneIds) || !ligneIds.length) return res.status(400).json({ error: 'Coche au moins une ligne' });
    if (!CATEGORIES_COMMANDE_MANUELLE.includes(categorie)) {
      return res.status(400).json({ error: `Famille de commande inconnue : « ${categorie || ''} »` });
    }
    const devis = (await atFetchByIds(TABLES.devis.id, [devisId]))[0];
    if (!devis) return res.status(404).json({ error: 'Devis introuvable' });
    const dv = devis.fields || {};
    if (dv.Statut !== 'Signé') {
      return res.status(409).json({ error: 'Ce devis n\'est pas signé : ses commandes se créent à la signature.' });
    }
    const { numero, projetId, projet, commandes } = await bcDuDevis(dv);
    if (!numero) return res.status(409).json({ error: 'Ce devis n\'a pas de numéro : impossible de rattacher une commande.' });

    const lignesDevis = await atFetchByIds(TABLES['lignes-devis'].id, dv['Lignes devis'] || []);
    const { lignes: libres } = lignesSansCommande(lignesDevis, commandes.map(c => c.fields?.['Lignes BC']));
    const libresIds = new Set(libres.map(l => l.id));
    const refusees = ligneIds.filter(id => !libresIds.has(id));
    if (refusees.length) {
      return res.status(409).json({ error: `${refusees.length} ligne(s) déjà dans un bon de commande, ou hors de ce devis — recharge la fiche`, refusees });
    }
    const choisies = ordonnerLignes(lignesDevis.filter(l => ligneIds.includes(l.id)));

    // Famille choisie par Virginie → fournisseur depuis la grille, posé seulement
    // s'il est certain (un seul candidat), comme à la signature.
    const fournisseurs = await atFetchAll(TABLES.fournisseurs.id).catch(() => []);
    const groupes = routeCommandesGrille(
      choisies.map(l => ({ ...l, fields: { ...l.fields, 'Catégorie': categorie, 'Section Winner': categorie } })), fournisseurs);
    if (groupes.length !== 1) return res.status(409).json({ error: 'Ces lignes concernent plusieurs fournisseurs ou marques. Sélectionne les lignes d’un seul fournisseur pour créer son bon de commande.' });
    const [groupe] = groupes;
    groupe.lignes = choisies;

    // Contexte du BC : nom client (contremarque), date de pose (rétro-planning), modèle.
    let clientNom = '';
    const clientId = (projet?.fields?.Client || [])[0];
    if (clientId) {
      const c = (await atFetchByIds(TABLES.clients.id, [clientId]))[0];
      clientNom = (c?.fields?.Nom || '').toUpperCase().trim();
    }
    const today = new Date().toISOString().slice(0, 10);
    const dateEnvoi = dateEnvoiDepuisPose(projet?.fields?.['Date pose prévue'] || null, today);
    let modele = null;
    if (groupe.canon === 'Mobilier') {
      const zoneIds = Array.isArray(dv['Zones devis']) ? dv['Zones devis'] : [];
      const zones = (await atFetchByIds(TABLES['zones-devis'].id, zoneIds).catch(() => []))
        .sort((a, b) => (a.fields?.Ordre ?? 999) - (b.fields?.Ordre ?? 999));
      modele = modeleDepuisLignes(choisies, zones);
    }

    const idx = prochainIndexBc(commandes.map(c => c.fields?.['Numéro']), numero);
    const numCmd = numeroBc({ clientNom, type: groupe.type, numeroDevis: numero, idx });
    const enTete = groupe.aClasser
      ? '⚠️ À CLASSER — rattacher au bon fournisseur / BC à la main.'
      : groupe.fournisseurId ? `Fournisseur (${groupe.parFournisseur ? 'devis' : 'grille'}) : ${groupe.fournisseurNom}.`
      : groupe.raison ? `⚠️ Fournisseur à choisir — ${groupe.raison}.` : '';
    const { texte: tableauTexte } = buildBcTableau(choisies);
    const notes = (enTete ? enTete + '\n\n' : '') +
      `[Auto-généré depuis devis ${numero} — lignes ajoutées le ${dateFr(new Date())} depuis la fiche devis]\n\n` +
      `Contenu prévisionnel (à valider/ajuster avant envoi au fournisseur, SANS MONTANTS) :\n\n${tableauTexte}`;

    const contact = (await equipeActive()).find(m => m.login === req.session.user)?.nom || '';
    const cf = champsCommande({ contact, numCmd, groupe: { ...groupe, lignes: choisies }, notes, clientNom, projetId, dateEnvoi, modele, today });
    const rec = await atCreate(TABLES.commandes.id, cf);
    logger.info({ devisId, commandeId: rec.id, numero: numCmd, lignes: choisies.length, categorie, user: req.session?.user }, '[devis/commande-lignes] BC créé depuis la fiche devis');
    res.json({ ok: true, commande: { id: rec.id, numero: numCmd, lignes: choisies.length, fournisseur: groupe.fournisseurNom || null } });
  } catch (e) {
    logger.error({ err: e.message, devisId }, '[devis/commande-lignes] error');
    res.status(500).json({ error: e.message });
  }
});

// --- PLAUD : parsing d'une transcription (R1 = découverte / R2 = chantier) ---
app.post('/api/plaud/parse', requireAuth, async (req, res) => {
  const { transcript, projetId, clientId, type_reunion, niveau } = req.body || {};
  if (!transcript) return res.status(400).json({ error: 'transcript requis' });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: 'ANTHROPIC_API_KEY non configurée' });

  // withKeepAlive — Claude parse Plaud peut prendre 30-60s → idem fix devis/import
  await withKeepAlive(req, res, async () => {
    const parsed = await parsePlaudTranscript(transcript);
    // Si niveau non fourni : R1 si Type réunion = Découverte/Présentation devis, R2 sinon.
    const typeR = type_reunion || 'Découverte';
    const niveauResolu = (niveau === 'R1' || niveau === 'R2')
      ? niveau
      : (typeR === 'Découverte' || typeR === 'Présentation devis' ? 'R1' : 'R2');
    const fields = {
      'Titre': parsed.titre || 'Réunion Plaud',
      'Type réunion': typeR,
      'Niveau': niveauResolu,
      'Date heure': parsed.date_heure || null,
      'Lieu': parsed.lieu || '',
      'Transcription brute': transcript,
      'Synthèse': parsed.synthese || '',
      'Contexte': parsed.contexte || '',
      'Points de douleur': parsed.points_douleur || '',
      'Attentes': parsed.attentes || '',
      'Autres informations': parsed.autres_informations || '',
      'Tâches identifiées': parsed.taches_identifiees || '',
      'Statut traitement': 'Structuré'
    };
    if (projetId) fields['Projet'] = [projetId];
    if (clientId) fields['Client'] = [clientId];
    Object.keys(fields).forEach(k => { if (fields[k] === null || fields[k] === '') delete fields[k]; });

    const rec = await atCreate(TABLES['reunions-plaud'].id, fields);

    // Sprint 2 — créer auto les tâches depuis prochaines_actions[]
    const tachesCreees = [];
    if (Array.isArray(parsed.prochaines_actions) && projetId) {
      // Récupère nom client pour préfixer le titre (cf. demande JMG)
      let clientNom = '';
      if (clientId) {
        try {
          const cr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.clients.id}/${clientId}`, {
            headers: { Authorization: `Bearer ${AT_KEY}` }
          });
          if (cr.ok) clientNom = (await cr.json()).fields?.Nom || '';
        } catch (e) { /* fallback silencieux */ }
      }
      const nomsActifs = new Set((await equipeActive()).map(m => m.nom));
      for (const action of parsed.prochaines_actions) {
        if (!action.titre) continue;
        const titre = clientNom && !action.titre.includes('[')
          ? `[${clientNom}] / ${action.titre}`
          : action.titre;
        try {
          const t = await atCreate(TABLES.taches.id, {
            'Titre': titre,
            'Statut': 'À faire',
            'Priorité': 'Moyenne',
            ...(nomsActifs.has(action.assignee_suggere) ? { 'Assignée à': action.assignee_suggere } : {}),
            'Échéance': action.date_souhaitee || null,
            'Description': action.notes || `Tâche générée auto depuis Plaud R1 (type: ${action.type || 'autre'})`,
            'Projet': [projetId],
          });
          tachesCreees.push({ id: t.id, titre });
        } catch (e) {
          logger.warn({ err: e.message, action }, 'plaud: création tâche auto échouée');
        }
      }
      if (tachesCreees.length) {
        logger.info({ projetId, count: tachesCreees.length }, 'plaud: tâches auto créées depuis prochaines_actions');
      }
    }

    // P-E (2026-06-24) — relance client auto J+7 après la découverte (réunion R1).
    // Idempotent : on ne recrée pas si une relance « suite découverte » existe déjà sur le projet.
    let relanceTache = null;
    if (niveauResolu === 'R1' && projetId) {
      try {
        const pr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${projetId}`, { headers: { Authorization: `Bearer ${AT_KEY}` } });
        const projet = pr.ok ? await pr.json() : null;
        const tacheIds = projet?.fields?.['Tâches'] || [];
        const cliId = (projet?.fields?.Client || [])[0] || clientId;
        let cliNom = '';
        if (cliId) {
          try {
            const cr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.clients.id}/${cliId}`, { headers: { Authorization: `Bearer ${AT_KEY}` } });
            if (cr.ok) cliNom = (await cr.json()).fields?.Nom || '';
          } catch (e) { /* fallback silencieux */ }
        }
        let dejaRelance = false;
        if (tacheIds.length) {
          const existing = await atFetchByIds(TABLES.taches.id, tacheIds);
          dejaRelance = existing.some(t => /relance-decouverte|relance.*d[ée]couverte/i.test((t.fields?.Titre || '') + ' ' + (t.fields?.Description || '')));
        }
        if (!dejaRelance) {
          const titre = cliNom ? `[${cliNom}] / Relancer le client (suite découverte)` : 'Relancer le client (suite découverte)';
          const t = await atCreate(TABLES.taches.id, {
            'Titre': titre,
            'Statut': 'À faire',
            'Priorité': 'Moyenne',
            'Assignée à': 'Virginie',
            'Échéance': addDays(todayISO(), 7),
            'Description': `[relance-decouverte] Relance commerciale automatique 7 jours après la découverte. Reprendre contact avec le client pour faire avancer le projet.`,
            'Projet': [projetId],
          });
          relanceTache = { id: t.id, titre };
          logger.info({ projetId, tacheId: t.id }, '[plaud] relance découverte J+7 créée (P-E)');
        }
      } catch (e) {
        logger.warn({ err: e.message, projetId }, '[plaud] création relance découverte échouée (P-E)');
      }
    }

    return { ok: true, record: rec, parsed, niveau: niveauResolu, tachesCreees, relanceTache };
  });
});

// --- DEVIS ARTISAN : import PDF + parsing + création record ---
app.post('/api/artisan-devis/import', requireAuth, upload.single('pdf'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'PDF requis' });
  if (!validatePdfMagicBytes(req.file.buffer)) return res.status(400).json({ error: 'Fichier non reconnu comme PDF (signature %PDF manquante)' });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: 'ANTHROPIC_API_KEY non configurée' });

  const projetId = req.body.projetId || null;
  const artisanId = req.body.artisanId || null; // optionnel — sinon on match par nom d'entreprise

  // withKeepAlive — parser un PDF artisan via Claude peut prendre 60-120s
  await withKeepAlive(req, res, async () => {
    logger.info(`[artisan-devis/import] parsing ${nomFichier(req.file)} (${req.file.size} bytes)`);
    const parsed = await parseArtisanDevisPdf(req.file.buffer);
    logger.info(`[artisan-devis/import] ✓ parsed: ${parsed.artisan?.entreprise} / ${euros(parsed.totaux?.total_ht)}`);

    // Résolution artisan : si pas fourni, match par nom d'entreprise
    let resolvedArtisanId = artisanId;
    if (!resolvedArtisanId && parsed.artisan?.entreprise) {
      const nomNorm = String(parsed.artisan.entreprise).trim().toUpperCase();
      const allArtisans = await atFetchAll(TABLES.artisans.id);
      const match = allArtisans.find(a => (a.fields?.Nom || '').trim().toUpperCase().includes(nomNorm) ||
                                            nomNorm.includes((a.fields?.Nom || '').trim().toUpperCase()));
      if (match) {
        resolvedArtisanId = match.id;
        logPII(`[artisan-devis/import] artisan matché: ${match.fields.Nom}`);
      } else {
        // #4 — Pas de match → CRÉER l'artisan. Sinon le devis n'est lié à personne,
        // projet.Artisans reste vide et le compteur/calcul reste à 0 (bug signalé).
        const artisanFields = { Nom: String(parsed.artisan.entreprise).trim() };
        if (parsed.artisan?.email) artisanFields.Email = parsed.artisan.email;
        if (parsed.artisan?.telephone) artisanFields['Téléphone'] = parsed.artisan.telephone;
        const createdArtisan = await atCreate(TABLES.artisans.id, artisanFields);
        resolvedArtisanId = createdArtisan.id;
        logPII(`[artisan-devis/import] artisan CRÉÉ (non matché): ${artisanFields.Nom}`);
      }
    }

    const montantHT = Number(parsed.totaux?.total_ht) || 0;
    const montantTTC = Number(parsed.totaux?.total_ttc) || 0;
    const retrocom = Math.round(montantHT * 0.05 * 100) / 100;

    // Adresse chantier : concat si multi-lignes
    const adresseChantier = parsed.chantier?.adresse || parsed.client?.adresse_facturation || '';

    const fields = {
      'Numéro devis': parsed.metadata?.numero_devis || `AUTO-${Date.now()}`,
      'Date devis': parsed.metadata?.date_devis || null,
      'Montant HT': montantHT || null,
      'Montant TTC': montantTTC || null,
      'Rétro-commission HT': retrocom || null,
      'Statut': 'À valider',
      'Description travaux': parsed.description_travaux || '',
      'Adresse chantier': adresseChantier,
      'Notes': parsed.alertes_parsing || ''
    };
    if (projetId) fields['Projet'] = [projetId];
    if (resolvedArtisanId) fields['Artisan'] = [resolvedArtisanId];

    // Nettoyage null/empty
    Object.keys(fields).forEach(k => { if (fields[k] === null || fields[k] === '') delete fields[k]; });

    const rec = await atCreate(TABLES['devis-artisans'].id, fields);
    const recordId = rec.id;

    // Upload du PDF original en attachment
    try {
      await atUploadAttachment(recordId, DA_FIELDS.pdfOriginal, req.file.buffer, nomFichier(req.file) || 'devis-artisan.pdf');
      logger.info(`[artisan-devis/import] PDF attaché au record ${recordId}`);
    } catch (e) {
      logger.warn(`[artisan-devis/import] upload PDF échoué (record créé quand même): ${e.message}`);
    }

    // Auto-ajouter l'artisan à la liste Artisans du projet (si match + projet défini)
    if (resolvedArtisanId && projetId) {
      try {
        const pr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${projetId}`,
          { headers: { Authorization: `Bearer ${AT_KEY}` } });
        if (pr.ok) {
          const projetData = await pr.json();
          const current = Array.isArray(projetData.fields?.Artisans) ? projetData.fields.Artisans : [];
          if (!current.includes(resolvedArtisanId)) {
            await atPatch(TABLES.projets.id, projetId, { Artisans: [...current, resolvedArtisanId] });
            logger.info(`[artisan-devis/import] artisan ${resolvedArtisanId} ajouté au projet ${projetId}`);
          }
        }
      } catch (e) {
        logger.warn(`[artisan-devis/import] ajout artisan au projet échoué: ${e.message}`);
      }
    }

    return {
      ok: true,
      recordId,
      artisan_matched: !!resolvedArtisanId,
      artisan_name: parsed.artisan?.entreprise,
      parsed_summary: {
        numero: parsed.metadata?.numero_devis,
        montant_ht: montantHT,
        montant_ttc: montantTTC,
        retrocommission: retrocom
      }
    };
  });
});

// --- Génération Fiche de mission : logique mutualisée ---
// Prend projetId + artisanId, trouve un devis artisan lié (optionnel) pour enrichir,
// génère le PDF, l'attache au projet (Fiches de mission) et au devis artisan s'il existe,
// retourne { ficheUrl, mailto, artisanEmail, artisanNom }.
async function generateAndAttachFicheMission(projetId, artisanId) {
  if (!projetId) throw new Error('projetId requis');
  if (!artisanId) throw new Error('artisanId requis');

  // 1. Projet + client
  const pr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${projetId}`,
    { headers: { Authorization: `Bearer ${AT_KEY}` } });
  if (!pr.ok) throw new Error('Projet introuvable');
  const projet = (await pr.json()).fields || {};
  const projetRef = projet['Référence'] || '—';
  let clientNom = '—';
  const clientId = Array.isArray(projet['Client']) ? projet['Client'][0] : null;
  if (clientId) {
    const cr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.clients.id}/${clientId}`,
      { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (cr.ok) clientNom = ((await cr.json()).fields || {}).Nom || '—';
  }

  // 2. Artisan
  const ar = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.artisans.id}/${artisanId}`,
    { headers: { Authorization: `Bearer ${AT_KEY}` } });
  if (!ar.ok) throw new Error('Artisan introuvable');
  const artisan = (await ar.json()).fields || {};

  // 3. Devis artisan lié (si existe) — le plus récent
  const allDA = await atFetchAll(TABLES['devis-artisans'].id);
  const daRec = allDA.find(d =>
    Array.isArray(d.fields?.Projet) && d.fields.Projet.includes(projetId) &&
    Array.isArray(d.fields?.Artisan) && d.fields.Artisan.includes(artisanId)
  );
  const da = daRec?.fields || {};

  // 4. Données pour la fiche (adresse chantier : fallback vers projet si devis absent)
  const adresseChantier = da['Adresse chantier']
    || projet['Adresse chantier']
    || (projet['Description'] || '').split('\n').slice(0,2).join('\n')
    || '—';

  const pdfBuffer = await generateFicheMission({
    projetRef,
    clientNom,
    adresseChantier,
    artisanNom: artisan.Nom || '—',
    artisanContact: artisan['Contact principal'] || '',
    artisanEmail: artisan.Email || '',
    artisanSpecialite: artisan['Spécialité'] || '',
    numeroDevis: da['Numéro devis'] || '',
    dateDevis: da['Date devis'] || null,
    dateDemarrage: da['Date démarrage prévue'] || projet['Date pose prévue'] || null,
    descriptionTravaux: da['Description travaux'] || '',
    notes: da['Notes'] || ''
  });

  const safeName = (artisan.Nom || 'artisan').replace(/[^A-Za-z0-9-_]/g, '_');
  const filename = `Fiche-mission-${projetRef.replace(/[^A-Za-z0-9-_]/g, '_')}-${safeName}.pdf`;

  // 5. Upload sur Projet.Fiches de mission (accumule)
  let ficheUrl = null;
  try {
    const up = await atUploadAttachment(projetId, 'fldOVKxE25bT4zDfa', pdfBuffer, filename);
    // Airtable renvoie l'attachment — on re-fetch pour l'URL fraîche
    const pf = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${projetId}`,
      { headers: { Authorization: `Bearer ${AT_KEY}` } });
    const pfdata = pf.ok ? (await pf.json()).fields : {};
    const list = pfdata['Fiches de mission'] || [];
    // Prendre le plus récent par filename
    const match = list.find(a => a.filename === filename) || list[list.length - 1];
    ficheUrl = match?.url || null;
  } catch (e) {
    logger.warn(`[fiche-mission] upload projet.Fiches échoué: ${e.message}`);
  }

  // 6. Si devis artisan existe : y attacher aussi + passer statut "Fiche envoyée"
  if (daRec) {
    try { await atUploadAttachment(daRec.id, DA_FIELDS.ficheMission, pdfBuffer, filename); } catch(e) {}
    try { await atPatch(TABLES['devis-artisans'].id, daRec.id, { 'Statut': 'Fiche envoyée' }); } catch(e) {}
  }

  // 7. Construire le mailto
  const subject = `[Tanguy Design] Fiche de mission — ${projetRef}`;
  const firstName = (artisan['Contact principal'] || artisan.Nom || '').split(/[/\n]/)[0].trim();
  const bodyLines = [
    `Bonjour ${firstName},`,
    ``,
    `Le chantier « ${projetRef} » vous est confié. Vous trouverez en pièce jointe la fiche de mission avec les informations principales (adresse, client, contact).`,
    ``,
    `Chantier : ${adresseChantier}`,
    `Client : ${clientNom}`,
    ``,
    `${ficheUrl ? `Fiche de mission PDF : ${ficheUrl}` : '(voir pièce jointe)'}`,
    ``,
    `Pour toute question, n'hésitez pas à nous revenir.`,
    ``,
    `Cordialement,`,
    `L'équipe Tanguy Design`
  ].join('\n');
  const mailto = `mailto:${encodeURIComponent(artisan.Email || '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(bodyLines)}`;

  return {
    ok: true,
    ficheUrl,
    mailto,
    artisanEmail: artisan.Email || null,
    artisanNom: artisan.Nom || null,
    hasDevis: !!daRec
  };
}

// (Grand nettoyage 2026-06-07 : POST /api/fiche-mission supprimé — appelé uniquement
// par le cockpit v2 archivé. La génération passe par /api/artisan-devis/:id/fiche-mission.)

// --- DEVIS ARTISAN : génère la Fiche (résout projet+artisan depuis le devis) ---
app.post('/api/artisan-devis/:id/fiche-mission', requireAuth, async (req, res) => {
  const recordId = req.params.id;
  try {
    const daUrl = `https://api.airtable.com/v0/${BASE_ID}/${TABLES['devis-artisans'].id}/${recordId}`;
    const dar = await fetch(daUrl, { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (!dar.ok) throw new Error('Devis artisan introuvable');
    const f = (await dar.json()).fields || {};
    const projetId = Array.isArray(f['Projet']) ? f['Projet'][0] : null;
    const artisanId = Array.isArray(f['Artisan']) ? f['Artisan'][0] : null;
    if (!projetId) return res.status(400).json({ error: 'Devis sans projet lié' });
    if (!artisanId) return res.status(400).json({ error: 'Devis sans artisan lié' });
    const result = await generateAndAttachFicheMission(projetId, artisanId);
    res.json(result);
  } catch (e) {
    logger.error('[artisan-devis/fiche-mission] error:', e);
    res.status(500).json({ error: e.message });
  }
});

// --- COMMANDES : détail enrichi + rendu HTML imprimable (Sprint v3.1 BC types) ---
app.get('/api/commandes/:id', requireAuth, async (req, res) => {
  const cmdId = req.params.id;
  try {
    const cr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.commandes.id}/${cmdId}`, {
      headers: { Authorization: `Bearer ${AT_KEY}` }
    });
    if (!cr.ok) {
      if (cr.status === 404) return res.status(404).json({ error: 'Commande introuvable' });
      throw new Error(`commande lookup: ${cr.status}`);
    }
    const commande = await cr.json();

    const projetId = (commande.fields?.Projet || [])[0];
    const fournisseurId = (commande.fields?.Fournisseur || [])[0];

    let projet = null, client = null, fournisseur = null;
    if (projetId) {
      try {
        const pr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${projetId}`, {
          headers: { Authorization: `Bearer ${AT_KEY}` }
        });
        if (pr.ok) {
          projet = await pr.json();
          const clientId = (projet.fields?.Client || [])[0];
          if (clientId) {
            const cr2 = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.clients.id}/${clientId}`, {
              headers: { Authorization: `Bearer ${AT_KEY}` }
            });
            if (cr2.ok) client = await cr2.json();
          }
        }
      } catch (e) { /* best effort */ }
    }
    if (fournisseurId) {
      try {
        const fr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.fournisseurs.id}/${fournisseurId}`, {
          headers: { Authorization: `Bearer ${AT_KEY}` }
        });
        if (fr.ok) fournisseur = await fr.json();
      } catch (e) { /* best effort */ }
    }

    // Décoder Lignes BC JSON
    let lignes = [];
    try {
      const raw = commande.fields?.['Lignes BC'];
      if (raw) lignes = JSON.parse(raw);
    } catch (e) {
      logger.warn({ err: e.message, cmdId }, 'commandes: Lignes BC JSON invalide');
    }

    res.json({ ok: true, commande, projet, client, fournisseur, lignes });
  } catch (e) {
    logger.error({ err: e.message, cmdId }, '[commandes/:id] error');
    res.status(500).json({ error: e.message });
  }
});

// PATCH lignes BC structurées (édition v3)
app.patch('/api/commandes/:id/lignes', requireAuth, async (req, res) => {
  const cmdId = req.params.id;
  const { lignes } = req.body || {};
  if (!Array.isArray(lignes)) return res.status(400).json({ error: 'lignes array requis' });
  try {
    await atPatch(TABLES.commandes.id, cmdId, { 'Lignes BC': JSON.stringify(lignes, null, 2) });
    res.json({ ok: true });
  } catch (e) {
    logger.error({ err: e.message, cmdId }, '[commandes/lignes] error');
    res.status(500).json({ error: e.message });
  }
});

// Rendu HTML d'un BC (format calé sur PDF Tanguy)
app.get('/api/commandes/:id/render', requireAuth, async (req, res) => {
  const cmdId = req.params.id;
  try {
    // Réutilise la logique GET /api/commandes/:id
    const cr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.commandes.id}/${cmdId}`, {
      headers: { Authorization: `Bearer ${AT_KEY}` }
    });
    if (!cr.ok) return res.status(404).json({ error: 'Commande introuvable' });
    const commande = await cr.json();
    const cf = commande.fields || {};

    const fournisseurId = (cf.Fournisseur || [])[0];
    let fournisseur = null;
    if (fournisseurId) {
      try {
        const fr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.fournisseurs.id}/${fournisseurId}`, {
          headers: { Authorization: `Bearer ${AT_KEY}` }
        });
        if (fr.ok) fournisseur = (await fr.json()).fields;
      } catch (e) { /* */ }
    }

    let lignes = [];
    try { if (cf['Lignes BC']) lignes = JSON.parse(cf['Lignes BC']); } catch (e) { /* */ }

    const html = renderBcHtml({ commande: cf, fournisseur, lignes });
    res.json({ ok: true, html });
  } catch (e) {
    logger.error({ err: e.message, cmdId }, '[commandes/render] error');
    res.status(500).json({ error: e.message });
  }
});

// Sprint v3.9 — Génère + sert le PDF d'un BC (téléchargement direct).
// JMG 2026-05-21 : "Quand je clique sur Envoyer Mail, le mail généré ne va pas.
// Il faudrait mieux un PDF ou en tout cas un doc propre".
app.get('/api/commandes/:id/pdf', requireAuth, async (req, res) => {
  const cmdId = req.params.id;
  try {
    const cr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.commandes.id}/${cmdId}`, {
      headers: { Authorization: `Bearer ${AT_KEY}` },
    });
    if (!cr.ok) return res.status(404).json({ error: 'Commande introuvable' });
    const commande = await cr.json();
    const cf = commande.fields || {};

    const fournisseurId = (cf.Fournisseur || [])[0];
    let fournisseur = null;
    if (fournisseurId) {
      try {
        const fr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.fournisseurs.id}/${fournisseurId}`, {
          headers: { Authorization: `Bearer ${AT_KEY}` },
        });
        if (fr.ok) fournisseur = await fr.json();
      } catch (e) { /* non bloquant */ }
    }

    let lignes = [];
    try { if (cf['Lignes BC']) lignes = JSON.parse(cf['Lignes BC']); } catch (e) { /* */ }

    const pdfBuffer = await generateBcPdf({ commande: cf, fournisseur, lignes });
    const safeNumero = (cf['Numéro'] || cmdId).replace(/[^a-zA-Z0-9-_.]/g, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="BC_${safeNumero}.pdf"`);
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.send(pdfBuffer);
  } catch (e) {
    logger.error({ err: e.message, cmdId }, '[commandes/pdf] error');
    res.status(500).json({ error: e.message });
  }
});

// Helper rendu HTML BC (format Tanguy)
function renderBcHtml({ commande, fournisseur, lignes }) {
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  const dateCreaFr = dateFr(commande['Date création'], '—');
  const refCourte = commande['Référence courte'] || (fournisseur?.Nom || '').toUpperCase().slice(0, 12);
  const contremarque = commande['Contremarque'] || '';
  const numero = commande['Numéro'] || '';
  const numDevis = numero.match(/\d+\/\d+\/\d+/)?.[0] || '';

  // Format Winner : ligne 1 = Code en gras, ligne 2 = Description, ligne 3 = dimensions L/H/P,
  // ligne 4 = notes (italique rouge si présentes).
  const lignesHtml = (Array.isArray(lignes) && lignes.length > 0)
    ? lignes.map(l => {
        const descHtml = l.description ? esc(l.description).replace(/\n/g, '<br>') : '';
        // Dimensions sur leur propre ligne si disponibles
        const dims = [];
        if (l.largeurMm)    dims.push(`L: ${l.largeurMm}`);
        if (l.hauteurMm)    dims.push(`H: ${l.hauteurMm}`);
        if (l.profondeurMm) dims.push(`P: ${l.profondeurMm}`);
        const dimsHtml = dims.length ? '<br>' + esc(dims.join(', ')) : '';
        const contexte = [l.section || l.categorie, l.marque ? `Marque : ${l.marque}` : '', l.fournisseur ? `Fournisseur : ${l.fournisseur}` : ''].filter(Boolean).join(' · ');
        const contexteHtml = contexte ? '<br><small>' + esc(contexte) + '</small>' : '';
        const notesHtml = l.notes ? '<br><em style="color:#c44">' + esc(l.notes).replace(/\n/g, '<br>') + '</em>' : '';
        const qteTxt = l.quantite != null
          ? l.quantite.toLocaleString('fr-FR', { minimumFractionDigits: 4 }) + (l.unite ? ' ' + l.unite : '')
          : '';
        return `
      <tr>
        <td>${esc(l.pos)}</td>
        <td><strong>${esc(l.code || '')}</strong>${descHtml ? '<br>' + descHtml : ''}${dimsHtml}${contexteHtml}${notesHtml}</td>
        <td style="text-align:center">${esc(l.sens || '')}</td>
        <td style="text-align:center">${esc(l.coteVisible || '')}</td>
        <td style="text-align:right">${esc(qteTxt)}</td>
      </tr>`;
      }).join('')
    : '<tr><td colspan="5" style="text-align:center;color:#999">Aucune ligne définie. Édite la commande pour ajouter les détails.</td></tr>';

  return `
<style>
  .bc-doc { font-family: Helvetica, Arial, sans-serif; color: #222; max-width: 760px; margin: 0 auto; padding: 24px; font-size: 13px; }
  .bc-doc h1 { font-size: 32px; font-weight: 700; margin: 16px 0 8px; }
  .bc-doc .bc-head { font-size: 12px; margin-bottom: 24px; }
  .bc-doc .bc-head strong { font-size: 14px; }
  .bc-doc .bc-top { display: flex; justify-content: space-between; align-items: flex-start; margin: 24px 0; }
  .bc-doc .bc-box { border: 1px solid #000; padding: 32px 48px; }
  .bc-doc .bc-cmd-title { font-size: 36px; font-weight: 700; }
  .bc-doc .bc-fournisseur-ref { font-style: italic; font-weight: 600; font-size: 18px; margin-bottom: 8px; }
  .bc-doc .bc-contact { font-size: 12px; line-height: 1.6; }
  .bc-doc .bc-contact span.label { display: inline-block; min-width: 90px; }
  .bc-doc .bc-meta { margin: 24px 0; font-size: 13px; }
  .bc-doc .bc-meta dt { display: inline-block; min-width: 180px; font-weight: 700; font-style: italic; }
  .bc-doc .bc-meta dd { display: inline; margin: 0; }
  .bc-doc .bc-meta .row { margin: 4px 0; }
  .bc-doc .bc-modele { border: 1px solid #aaa; padding: 8px 12px; margin: 16px 0; font-style: italic; }
  .bc-doc .bc-detail { font-size: 12px; margin: 16px 0; padding: 0 24px; }
  .bc-doc .bc-detail h3 { font-style: italic; font-weight: 700; font-size: 13px; margin-bottom: 6px; }
  .bc-doc .bc-detail dl { display: grid; grid-template-columns: 220px 1fr; gap: 2px 12px; font-style: italic; }
  .bc-doc table.bc-lignes { width: 100%; border-collapse: collapse; margin: 24px 0; font-size: 12px; }
  .bc-doc table.bc-lignes th { background: #f0f0f0; padding: 6px 8px; border: 1px solid #888; text-align: left; }
  .bc-doc table.bc-lignes td { padding: 6px 8px; border: 1px solid #888; vertical-align: top; }
  .bc-doc .bc-livraison { margin-top: 32px; font-size: 12px; }
  .bc-doc .bc-livraison .row { margin: 4px 0; }
  .bc-doc .bc-livraison strong { display: inline-block; min-width: 150px; }
  .bc-doc .bc-footer { margin-top: 48px; padding-top: 12px; border-top: 1px solid #888; text-align: center; font-style: italic; font-size: 11px; color: #555; }
</style>
<div class="bc-doc">
  <div class="bc-head">
    <strong>TANGUY DESIGN</strong><br>
    <em>4 Rue Louis Blériot . ZA Toul Garros</em><br>
    <em>56400 AURAY</em><br>
    <em>Tél. :0297562853</em><br>
    Email : admin@tanguydesign.com<br>
    Site : www.tanguydesign.com
  </div>

  <div class="bc-top">
    <div class="bc-box"><div class="bc-cmd-title">Commande</div></div>
    <div>
      <div class="bc-fournisseur-ref">${esc(refCourte)}</div>
      <div>Fournisseur : <strong>${esc(fournisseur?.Nom || 'À rattacher')}</strong></div>
      <div class="bc-contact">
        <div><strong>Téléphone</strong> : ${esc(fournisseur?.Téléphone || '')}</div>
        <div><strong>Fax</strong> : ${esc(fournisseur?.Fax || '')}</div>
        <div><strong>E-Mail</strong> : ${esc(fournisseur?.Email || '')}</div>
      </div>
    </div>
  </div>

  <div class="bc-meta">
    <div class="row"><span class="label" style="display:inline-block;min-width:90px">Contact</span> : ${esc(commande['Contact Tanguy'] || 'Tanguy Design')}</div>
    <div class="row"><span class="label" style="display:inline-block;min-width:90px">N° client</span> : </div>
  </div>

  <div class="bc-meta">
    <div class="row"><dt>Numéro de commande</dt> : ${esc(numero)}</div>
    <div class="row"><dt>Date de commande</dt> : ${esc(dateCreaFr)}</div>
    <div class="row"><dt>Livraison souhaitée</dt> : ${esc(commande['Livraison semaine'] || '')}</div>
    <div class="row"><dt>Contremarque</dt> : <strong>${esc(contremarque)}</strong></div>
  </div>

  ${commande['Modèle choisi'] ? `
  <div style="font-style:italic;margin:16px 0 4px"><strong>Choix du modèle :</strong></div>
  <div class="bc-modele">${esc(commande['Modèle choisi']).replace(/\n/g, '<br>')}</div>
  ` : ''}

  ${commande['Détails modèle'] ? `
  <div class="bc-detail">
    <h3>Détail :</h3>
    ${commande['Détails modèle'].split('\n').map(l => {
      const [k, ...rest] = l.split(' : ');
      const v = rest.join(' : ');
      return v ? `<div><em>${esc(k)}</em> : <strong>${esc(v)}</strong></div>` : `<div>${esc(l)}</div>`;
    }).join('')}
  </div>
  ` : ''}

  <table class="bc-lignes">
    <thead>
      <tr>
        <th style="width:50px">Pos</th>
        <th>Désignation</th>
        <th style="width:50px;text-align:center">Sens</th>
        <th style="width:60px;text-align:center">Coté visible</th>
        <th style="width:100px;text-align:right">Quantité</th>
      </tr>
    </thead>
    <tbody>
      ${lignesHtml}
    </tbody>
  </table>

  <div class="bc-livraison">
    <div class="row"><strong>Adresse de Livraison</strong> : TANGUY DESIGN</div>
    <div class="row" style="padding-left:152px">4 Rue Louis Blériot</div>
    <div class="row" style="padding-left:152px">ZA Toul Garros</div>
    <div class="row" style="padding-left:152px">56400 AURAY</div>
    <div class="row"><strong>Téléphone</strong> : 0297562853</div>
    <div class="row"><strong>Téléphone Mobile</strong> : 0608034200</div>
    <div class="row"><strong>Fax</strong> : </div>
  </div>

  <div class="bc-footer">
    Numéro de TVA<br>
    FR83334475068<br>
    Siret : 33447506800022<br>
    Email : admin@tanguydesign.com<br>
    Site : www.tanguydesign.com<br>
    <span style="font-size:10px;color:#888;display:block;margin-top:12px">Réf. : ${esc(numDevis)} &nbsp;&nbsp; Imprimé : ${esc(dateFr(new Date()))}</span>
  </div>
</div>
`.trim();
}

// --- PROJET ATTACHMENTS : upload + suppression dans les 3 zones ---
// Chantier fichiers volumineux (2026-07, incident Virginie : fichiers design
// > 5 Mo rejetés par un 500 muet) :
//  - ≤ 5 Mo  → chemin historique INCHANGÉ : upload direct via l'API content
//              Airtable (atUploadAttachment), zéro régression.
//  - 5-100 Mo → relais Scaleway Object Storage (bucket tanguy-transfert) :
//              PUT S3 → URL présignée GET 15 min → PATCH Airtable {url, filename}
//              (Airtable ingère lui-même le fichier) → re-lecture du record pour
//              vérifier l'ingestion → DeleteObject S3 (best effort loggé).
//  - > 100 Mo → 413 JSON propre (LIMIT_FILE_SIZE multer intercepté ci-dessous).
// Si les env S3 (S3_TRANSFERT_BUCKET / AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY)
// sont absentes, les > 5 Mo reçoivent un 413 JSON clair avec consigne SwissTransfer
// — jamais de 500 muet.
const AIRTABLE_DIRECT_LIMIT = 5 * 1024 * 1024;    // limite API upload direct Airtable
const UPLOAD_MAX_BYTES = 100 * 1024 * 1024;       // plafond cockpit (relais S3)
const uploadAny = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: UPLOAD_MAX_BYTES }
});

function toMo(bytes) { return (bytes / 1024 / 1024).toFixed(1).replace('.', ','); }

// Wrapper du middleware multer : transforme LIMIT_FILE_SIZE en 413 JSON lisible
// (avant : erreur multer non gérée → 500 HTML muet côté client).
function uploadSingleWithLimit(fieldName) {
  const mw = uploadAny.single(fieldName);
  return (req, res, next) => {
    mw(req, res, (err) => {
      if (err && err.code === 'LIMIT_FILE_SIZE') {
        const declared = Number(req.headers['content-length']) || 0;
        const approx = declared ? ` (~${toMo(declared)} Mo reçus)` : '';
        logger.warn({ path: req.path, contentLength: declared }, '[projets/upload] fichier > 100 Mo refusé');
        return res.status(413).json({
          error: `Fichier trop volumineux${approx} — la limite est de ${toMo(UPLOAD_MAX_BYTES)} Mo. Pour un fichier plus gros, envoyez-le à jmg@958.fr via SwissTransfer.`,
          limitMo: 100,
        });
      }
      if (err) {
        logger.error('[projets/upload] multer error:', err);
        return res.status(400).json({ error: err.message || 'upload invalide' });
      }
      next();
    });
  };
}

// Vérifie par re-lecture du record que l'attachment relayé a bien été ingéré par
// Airtable (URL re-hébergée *.airtableusercontent.com, plus l'URL S3 présignée).
// Poll toutes les 3 s, 10 essais max (~30 s).
async function waitAirtableIngestion(projetId, fieldName, filename, s3Host) {
  for (let i = 0; i < 10; i++) {
    await new Promise(r => setTimeout(r, i === 0 ? 1500 : 3000));
    const r = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${projetId}`,
      { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (!r.ok) continue;
    const atts = ((await r.json()).fields?.[fieldName]) || [];
    const mine = atts.filter(a => a.filename === filename);
    if (mine.some(a => a.id && a.url && !a.url.includes(s3Host))) return true;
  }
  return false;
}

app.post('/api/projets/:id/attachments', requireAuth, uploadSingleWithLimit('file'), async (req, res) => {
  const projetId = req.params.id;
  const field = req.body.field;
  if (!req.file) return res.status(400).json({ error: 'file requis' });
  if (!(field in PROJET_ATTACHMENT_FIELDS)) {
    return res.status(400).json({ error: `field invalide (attendu: ${Object.keys(PROJET_ATTACHMENT_FIELDS).join(', ')})` });
  }
  const size = req.file.size;
  const filename = nomFichier(req.file);

  // ── Chemin historique (≤ 5 Mo) : upload direct Airtable, INCHANGÉ ──
  if (size <= AIRTABLE_DIRECT_LIMIT) {
    try {
      const fieldId = await resolveProjetFieldId(field);
      const ct = req.file.mimetype || 'application/octet-stream';
      await atUploadAttachment(projetId, fieldId, req.file.buffer, filename, ct);
      res.json({ ok: true, filename });
    } catch (e) {
      logger.error('[projets/upload] error:', e);
      res.status(500).json({ error: e.message });
    }
    return;
  }

  // ── Chemin relais S3 (5-100 Mo) ──
  if (!s3Transfert.isConfigured()) {
    logger.warn({ size, field }, '[projets/upload] fichier > 5 Mo refusé (relais S3 non configuré)');
    return res.status(413).json({
      error: `Ce fichier fait ${toMo(size)} Mo — le dépôt direct est limité à 5 Mo pour l'instant ; envoyez-le à jmg@958.fr via SwissTransfer.`,
      limitMo: 5,
    });
  }
  let s3Key = null;
  try {
    await resolveProjetFieldId(field); // vérifie que le champ existe côté Airtable
    const ct = req.file.mimetype || 'application/octet-stream';
    logger.info({ projetId, field, filename, sizeMo: toMo(size) }, '[projets/upload] relais S3 : PUT bucket transfert');
    const { key, url } = await s3Transfert.uploadToTransfert(req.file.buffer, filename, ct);
    s3Key = key;

    // PATCH du champ attachment : on préserve les pièces existantes (un PATCH
    // d'attachment REMPLACE la liste — il faut renvoyer les ids existants).
    const pr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${projetId}`,
      { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (!pr.ok) throw new Error('projet introuvable');
    const existing = ((await pr.json()).fields?.[field]) || [];
    const next = existing.map(a => ({ id: a.id })).concat([{ url, filename }]);
    await atPatch(TABLES.projets.id, projetId, { [field]: next });

    // Vérification : Airtable a re-hébergé le fichier (URL airtableusercontent).
    const s3Host = new URL(url).host;
    const ingested = await waitAirtableIngestion(projetId, field, filename, s3Host);

    // Nettoyage du bucket transfert (best effort loggé).
    if (ingested) {
      s3Transfert.deleteFromTransfert(key).catch(e =>
        logger.warn({ key, err: e.message }, '[projets/upload] DeleteObject S3 échoué (best effort) — prévoir lifecycle bucket'));
    } else {
      // Ingestion pas encore visible : on garde l'objet jusqu'à expiration de
      // l'URL présignée (15 min) puis suppression différée best effort.
      logger.warn({ projetId, field, filename, key }, '[projets/upload] ingestion Airtable non confirmée après ~30 s — suppression S3 différée à 16 min');
      const t = setTimeout(() => {
        s3Transfert.deleteFromTransfert(key).catch(e =>
          logger.warn({ key, err: e.message }, '[projets/upload] DeleteObject S3 différé échoué (best effort)'));
      }, 16 * 60 * 1000);
      if (typeof t.unref === 'function') t.unref(); // ne bloque pas l'arrêt du process
    }

    res.json({ ok: true, filename, relayed: true, ingested });
  } catch (e) {
    logger.error('[projets/upload] relais S3 error:', e);
    // Nettoyage best effort si l'objet a été poussé avant l'échec.
    if (s3Key) {
      s3Transfert.deleteFromTransfert(s3Key).catch(() => logger.warn({ key: s3Key }, '[projets/upload] cleanup S3 après échec impossible'));
    }
    res.status(500).json({ error: `Envoi du fichier volumineux échoué : ${e.message}. Réessayez, ou envoyez-le à jmg@958.fr via SwissTransfer.` });
  }
});

app.post('/api/projets/:id/journal', requireAuth, async (req, res) => {
  const projetId = req.params.id;
  const text = (req.body?.text || '').trim();
  if (!text) return res.status(400).json({ error: 'text requis' });
  try {
    const pr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${projetId}`,
      { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (!pr.ok) throw new Error('projet introuvable');
    const current = ((await pr.json()).fields?.['Journal chantier']) || '';
    const stamp = horodatageJournal(new Date());
    const author = req.session.user ? req.session.user.charAt(0).toUpperCase() + req.session.user.slice(1) : 'Équipe';
    const entry = `[${stamp} — ${author}] ${text}`;
    const next = entry + (current ? '\n' + current : ''); // plus récent en haut
    await atPatch(TABLES.projets.id, projetId, { 'Journal chantier': next });
    res.json({ ok: true, entry });
  } catch (e) {
    logger.error('[projets/journal] error:', e);
    res.status(500).json({ error: e.message });
  }
});

// Sprint v3.8 — Suppression d'une entrée journal par contenu exact.
// JMG 2026-05-21 : "On doit pouvoir supprimer une entrée dans le journal chantier".
// Le journal est stocké en texte multiligne, on identifie l'entrée à supprimer
// par son contenu exact (l'UI envoie la ligne complète).
app.delete('/api/projets/:id/journal', requireAuth, async (req, res) => {
  const projetId = req.params.id;
  const entryToDelete = (req.body?.entry || '').trim();
  if (!entryToDelete) return res.status(400).json({ error: 'entry requis' });
  try {
    const pr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${projetId}`,
      { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (!pr.ok) throw new Error('projet introuvable');
    const current = ((await pr.json()).fields?.['Journal chantier']) || '';
    const lines = current.split('\n');
    const idx = lines.findIndex(l => l.trim() === entryToDelete);
    if (idx === -1) return res.status(404).json({ error: 'Entrée introuvable dans le journal' });
    lines.splice(idx, 1);
    const next = lines.join('\n');
    await atPatch(TABLES.projets.id, projetId, { 'Journal chantier': next });
    logger.info({ projetId, entry: entryToDelete.slice(0, 60) }, 'journal entry deleted');
    res.json({ ok: true, removed: entryToDelete });
  } catch (e) {
    logger.error('[projets/journal] DELETE error:', e);
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/projets/:id/attachments', requireAuth, async (req, res) => {
  const projetId = req.params.id;
  const { field, attachmentId } = req.body || {};
  if (!field || !attachmentId) return res.status(400).json({ error: 'field + attachmentId requis' });
  if (!(field in PROJET_ATTACHMENT_FIELDS)) {
    return res.status(400).json({ error: `field invalide (attendu: ${Object.keys(PROJET_ATTACHMENT_FIELDS).join(', ')})` });
  }
  try {
    // Vérifie que le champ existe côté Airtable (résout le fieldId au passage pour cache).
    await resolveProjetFieldId(field);
    const r = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${projetId}`,
      { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (!r.ok) throw new Error('projet introuvable');
    const current = ((await r.json()).fields?.[field]) || [];
    const next = current.filter(a => a.id !== attachmentId);
    if (next.length === current.length) return res.status(404).json({ error: 'attachment introuvable' });
    await atPatch(TABLES.projets.id, projetId, { [field]: next });
    res.json({ ok: true });
  } catch (e) {
    logger.error('[projets/delete-attachment] error:', e);
    res.status(500).json({ error: e.message });
  }
});

// --- Helper pour log ---
function euros(n) {
  if (n == null || isNaN(n)) return '—';
  return Number(n).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
}

// Notifications SAV durables ; aucune Map locale, mêmes routes que le cockpit validé.
const { AirtableNotificationStore, createRouter: createSavRouter } = require('./services/sav-notifications');
app.use('/api/sav', createSavRouter({
  requireAuth, logger, findUser: usersStore.findUser,
  secret: process.env.SAV_WEBHOOK_SECRET || '',
  store: new AirtableNotificationStore({ token: process.env.AIRTABLE_KEY, base: process.env.AIRTABLE_BASE_ID }),
}));

// --- SAV : proxy vers webhook n8n du cockpit central 9·58 ----------------
// Le cockpit central ouvre les tickets dans Airtable TICKETS_TBL et alimente
// la zone Pilotage. Auth via header X-958-Secret. Configurable par env vars.
// RC Pro 2026 : retirer le default hardcodé pour éviter d'exposer l'URL n8n
// dans le repo public. Si SAV_WEBHOOK_URL absent : le proxy SAV refuse l'envoi.
const SAV_WEBHOOK_URL    = process.env.SAV_WEBHOOK_URL    || '';
const SAV_WEBHOOK_SECRET = process.env.SAV_WEBHOOK_SECRET || '';
const SAV_CLIENT_SLUG    = process.env.SAV_CLIENT_SLUG    || 'tanguy';
const SAV_COCKPIT_SOURCE = process.env.SAV_COCKPIT_SOURCE || 'Cockpit Tanguy Design';
const SAV_ABONNEMENT     = process.env.SAV_ABONNEMENT     || 'Build';
// Sprint v3.23 — Standard inter-cockpits : chaque cockpit déclare son URL de
// callback dans le payload initial. n8n la stocke dans le ticket et l'appelle
// à la résolution. Convention : <cockpit-domain>/api/sav/callback.
// PUBLIC_BASE_URL peut être set en env (sinon construit depuis le domain Scaleway).
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || 'https://tanguydesign.958.fr';
const SAV_CALLBACK_URL = `${PUBLIC_BASE_URL}/api/sav/callback`;

// (Grand nettoyage 2026-06-07 : POST /api/sav/submit supprimé — appelé uniquement par
// le cockpit v2 archivé. Le v3 passe par POST /api/support/feedback, qui forwarde au
// webhook 9·58 avec le même callback_url. /api/sav/callback et les notifications restent.)

// ════════════════════════════════════════════════════════════════════════════
// Sprint v5 — Automatisation Virginie (2026-06)
// Facturation clients + relances impayés · Factures fournisseurs + règlements ·
// Trésorerie hebdo + export expert-comptable · RH (salariés, absences, heures,
// paie) · Retards livraison + relances fournisseurs · Dossier chantier.
// Données financières et RH : admin only (RGPD + confidentialité paie).
// ════════════════════════════════════════════════════════════════════════════

function todayISO() { return new Date().toISOString().slice(0, 10); }

// Normalise un record Airtable "Factures clients" pour les routes v5.
function normFactureClient(r) {
  const f = r.fields || {};
  const ttc = Number(f['Montant TTC']) || 0;
  const regle = Number(f['Montant réglé']) || 0;
  return {
    id: r.id,
    numero: f['Numéro'] || '',
    statut: f['Statut'] || 'Brouillon',
    type: f['Type'] || '',
    dateEmission: f['Date émission'] || null,
    dateEcheance: f['Date échéance'] || null,
    montantHT: Number(f['Montant HT']) || 0,
    montantTTC: ttc,
    montantRegle: regle,
    montantRestant: Math.max(0, Math.round((ttc - regle) * 100) / 100),
    niveauRelance: Number(f['Niveau relance']) || 0,
    dateDerniereRelance: f['Date dernière relance'] || null,
    clientIds: f['Client'] || [],
    projetIds: f['Projet'] || [],
    echeanceIds: f['Échéance liée'] || [],
  };
}

// Type de facture dérivé du libellé d'échéance Winner (même sémantique que
// services/echeances-helper.js deriveDateEcheance).
function typeFactureDepuisLibelle(libelle) {
  const l = String(libelle || '').toLowerCase();
  if (/commande|acompte|signature/.test(l)) return 'Acompte';
  if (/solde|fin|pose|r[ée]cep/.test(l)) return 'Solde';
  return 'Intermédiaire';
}

// --- Facturation clients -----------------------------------------------------

// POST /api/factures-clients/from-echeance — crée la facture depuis une échéance devis.
// Numérotation FC-YYYY-NNN séquentielle. Refuse si l'échéance est déjà facturée.
app.post('/api/factures-clients/from-echeance', requireAdmin, async (req, res) => {
  const { echeanceId } = req.body || {};
  if (!echeanceId) return res.status(400).json({ error: 'echeanceId requis' });
  try {
    const [echRecords, factures] = await Promise.all([
      atFetchByIds(TABLES['echeances-devis'].id, [echeanceId]),
      atFetchAll(TABLES['factures-clients'].id),
    ]);
    const ech = echRecords[0];
    if (!ech) return res.status(404).json({ error: 'échéance introuvable' });
    const dejaFacturee = factures.some(f => (f.fields['Échéance liée'] || []).includes(echeanceId));
    if (dejaFacturee) return res.status(409).json({ error: 'Cette échéance a déjà une facture liée' });

    // Remonte devis → projet + client pour lier la facture.
    const devisId = (ech.fields['Devis'] || [])[0];
    let projetIds = [], clientIds = [];
    const devis = devisId ? (await atFetchByIds(TABLES.devis.id, [devisId]))[0] : null;
    if (devis?.fields.Statut !== 'Signé') {
      return res.status(409).json({ error: 'Le devis doit être signé avant de facturer ses échéances.' });
    }
    projetIds = devis.fields['Projet'] || [];
    clientIds = devis.fields['Client'] || [];

    const year = todayISO().slice(0, 4);
    const seq = factures.filter(f => String(f.fields['Numéro'] || '').startsWith(`FC-${year}-`)).length + 1;
    const numero = `FC-${year}-${String(seq).padStart(3, '0')}`;
    const montant = Number(ech.fields['Montant prévu']) || 0;

    const created = await atCreate(TABLES['factures-clients'].id, {
      'Numéro': numero,
      'Projet': projetIds,
      'Client': clientIds,
      'Échéance liée': [echeanceId],
      'Type': typeFactureDepuisLibelle(ech.fields['Libellé']),
      'Date émission': todayISO(),
      'Date échéance': ech.fields['Date prévue'] || addDays(todayISO(), 30),
      'Montant TTC': montant,
      'Montant réglé': 0,
      'Statut': 'Brouillon',
      'Niveau relance': 0,
      'Notes': `Créée depuis l'échéance "${ech.fields['Libellé'] || '?'}" (montant repris TTC). Compléter HT/TVA si besoin.`,
    });
    logger.info({ numero, echeanceId, montant }, '[factures-clients] créée depuis échéance');
    res.json({ ok: true, facture: { id: created.id, ...created.fields } });
  } catch (e) {
    logger.error('[factures-clients/from-echeance] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/factures-clients/impayes — factures en retard (avec niveau de relance
// suggéré + email mailto prêt) et échéances en retard pas encore facturées.
app.get('/api/factures-clients/impayes', requireAdmin, async (req, res) => {
  try {
    const today = todayISO();
    const [facturesRaw, echeancesRaw] = await Promise.all([
      atFetchAll(TABLES['factures-clients'].id),
      atFetchAll(TABLES['echeances-devis'].id),
    ]);
    const factures = facturesRaw.map(normFactureClient);

    const impayes = factures
      .filter(f => !['Payée', 'Annulée', 'Brouillon'].includes(f.statut))
      .filter(f => f.montantRestant > 0 && f.dateEcheance && f.dateEcheance < today)
      .map(f => ({ ...f, joursRetard: joursRetard(f.dateEcheance, today) }))
      .map(f => ({ ...f, niveauSuggere: niveauRelanceSuggere(f) }))
      .sort((a, b) => b.joursRetard - a.joursRetard);

    // Résolution noms + emails clients (pour le mailto)
    const clientIds = [...new Set(impayes.flatMap(f => f.clientIds))];
    const clients = clientIds.length ? await atFetchByIds(TABLES.clients.id, clientIds) : [];
    const clientById = new Map(clients.map(c => [c.id, c]));
    for (const f of impayes) {
      const c = clientById.get(f.clientIds[0]);
      f.clientNom = c?.fields['Nom'] || '?';
      f.clientEmail = c?.fields['Email'] || '';
      const niveau = f.niveauSuggere || Math.min((f.niveauRelance || 0) + 1, 3);
      const email = buildEmailRelance({
        numero: f.numero, clientNom: f.clientNom, montantRestant: f.montantRestant,
        dateEcheance: f.dateEcheance, niveau,
      });
      f.relance = { niveau, sujet: email.sujet, mailto: buildMailto(f.clientEmail, email.sujet, email.corps) };
    }

    // L'échéancier importé reste prévisionnel jusqu'à la signature du devis.
    // Une date passée sur un devis présenté ne constitue pas un paiement dû.
    const facturees = echeancesFacturees(factures);
    let echeancesAFacturer = echeancesRaw
      .filter(e => (e.fields['Statut'] || '') !== 'Encaissé')
      .filter(e => !facturees.has(e.id))
      .filter(e => e.fields['Date prévue'] && e.fields['Date prévue'] < today)
      .filter(e => (Number(e.fields['Montant prévu']) || 0) - (Number(e.fields['Montant réglé']) || 0) > 0)
      .map(e => ({
        id: e.id,
        libelle: e.fields['Libellé'] || '?',
        datePrevue: e.fields['Date prévue'],
        montant: Number(e.fields['Montant prévu']) || 0,
        joursRetard: joursRetard(e.fields['Date prévue'], today),
        devisId: (e.fields['Devis'] || [])[0] || null,
      }))
      .sort((a, b) => b.joursRetard - a.joursRetard);

    const devisIds = [...new Set(echeancesAFacturer.map(e => e.devisId).filter(Boolean))];
    const devisEch = devisIds.length ? await atFetchByIds(TABLES.devis.id, devisIds) : [];
    const devisById = new Map(devisEch.map(d => [d.id, d.fields]));
    echeancesAFacturer = echeancesAFacturer.filter(e => devisById.get(e.devisId)?.Statut === 'Signé');
    const projetIds = [...new Set(devisEch.flatMap(d => d.fields.Projet || []))];
    const projetsEch = projetIds.length ? await atFetchByIds(TABLES.projets.id, projetIds) : [];
    const projetById = new Map(projetsEch.map(p => [p.id, p.fields]));
    for (const e of echeancesAFacturer) {
      const d = devisById.get(e.devisId);
      e.projetId = d?.Projet?.[0] || null;
      const p = projetById.get(e.projetId);
      e.clientId = p?.Client?.[0] || d?.Client?.[0] || null;
      e.devisNumero = d?.['Numéro devis'] || d?.['Numéro'] || '';
    }
    const clientsManquants = [...new Set(echeancesAFacturer.map(e => e.clientId).filter(id => id && !clientById.has(id)))];
    for (const c of clientsManquants.length ? await atFetchByIds(TABLES.clients.id, clientsManquants) : []) clientById.set(c.id, c);
    for (const e of echeancesAFacturer) e.clientNom = clientById.get(e.clientId)?.fields.Nom || 'Client non renseigné';

    res.json({ ok: true, impayes, echeancesAFacturer });
  } catch (e) {
    logger.error('[factures-clients/impayes] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/factures-clients/:id/relance — enregistre la relance (niveau + date)
// et retourne le mailto prêt à envoyer (email souverain, cf. Sprint v3.17).
app.post('/api/factures-clients/:id/relance', requireAdmin, async (req, res) => {
  try {
    const recs = await atFetchByIds(TABLES['factures-clients'].id, [req.params.id]);
    if (!recs[0]) return res.status(404).json({ error: 'facture introuvable' });
    const f = normFactureClient(recs[0]);
    const today = todayISO();
    f.joursRetard = joursRetard(f.dateEcheance, today);
    const niveau = Math.min(Math.max(Number(req.body?.niveau) || niveauRelanceSuggere(f) || f.niveauRelance + 1, 1), 3);

    const c = f.clientIds.length ? (await atFetchByIds(TABLES.clients.id, [f.clientIds[0]]))[0] : null;
    const clientNom = c?.fields['Nom'] || '?';
    const email = buildEmailRelance({
      numero: f.numero, clientNom, montantRestant: f.montantRestant,
      dateEcheance: f.dateEcheance, niveau,
    });
    await atPatch(TABLES['factures-clients'].id, f.id, {
      'Niveau relance': niveau,
      'Date dernière relance': today,
      'Statut': 'En retard',
    });
    logger.info({ facture: f.numero, niveau }, '[factures-clients] relance enregistrée');
    res.json({ ok: true, niveau, sujet: email.sujet, corps: email.corps, mailto: buildMailto(c?.fields['Email'] || '', email.sujet, email.corps) });
  } catch (e) {
    logger.error('[factures-clients/relance] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/factures-clients/:id/reglement — encaisse un règlement (total ou partiel).
// Synchronise l'échéance devis liée (Statut Encaissé) quand la facture est soldée.
app.post('/api/factures-clients/:id/reglement', requireAdmin, async (req, res) => {
  const { montant, mode, date } = req.body || {};
  const m = Number(montant);
  if (!m || m <= 0) return res.status(400).json({ error: 'montant > 0 requis' });
  try {
    const recs = await atFetchByIds(TABLES['factures-clients'].id, [req.params.id]);
    if (!recs[0]) return res.status(404).json({ error: 'facture introuvable' });
    const f = normFactureClient(recs[0]);
    const nouveauRegle = Math.round((f.montantRegle + m) * 100) / 100;
    const soldee = nouveauRegle >= f.montantTTC - 0.01;
    const dateReglement = date || todayISO();
    await atPatch(TABLES['factures-clients'].id, f.id, {
      'Montant réglé': nouveauRegle,
      'Date règlement': dateReglement,
      ...(mode ? { 'Mode règlement': mode } : {}),
      'Statut': soldee ? 'Payée' : 'Payée partiellement',
    });
    // Sync échéance devis liée (contrôle des encaissements unifié)
    if (soldee && f.echeanceIds.length) {
      await atPatch(TABLES['echeances-devis'].id, f.echeanceIds[0], {
        'Statut': 'Encaissé',
        'Montant réglé': nouveauRegle,
        'Date règlement': dateReglement,
        ...(mode ? { 'Mode règlement': mode } : {}),
      }).catch(err => logger.warn({ err: err.message }, '[reglement] sync échéance échouée'));
    }
    logger.info({ facture: f.numero, montant: m, soldee }, '[factures-clients] règlement enregistré');
    res.json({ ok: true, montantRegle: nouveauRegle, statut: soldee ? 'Payée' : 'Payée partiellement' });
  } catch (e) {
    logger.error('[factures-clients/reglement] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// --- Factures fournisseurs ---------------------------------------------------

// POST /api/factures-fournisseurs/import — upload PDF → parse Claude → contrôle
// automatique vs commande liée (rapprochement) → record "À contrôler".
// withKeepAlive : parse Claude 30-90s (cf. helper ligne ~290, check j.error côté front).
app.post('/api/factures-fournisseurs/import', requireAdmin, upload.single('pdf'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'PDF requis (champ "pdf")' });
  if (!validatePdfMagicBytes(req.file.buffer)) return res.status(400).json({ error: 'Fichier invalide : signature PDF absente' });
  const commandeIdParam = req.body?.commandeId || null;

  await withKeepAlive(req, res, async () => {
    const parsed = await parseFactureFournisseurPdf(req.file.buffer);
    const meta = parsed.metadata || {};
    const totaux = parsed.totaux || {};
    const numero = meta.numero_facture || `FF-${Date.now().toString(36).toUpperCase()}`;

    const [fournisseurs, facturesExistantes, commandes] = await Promise.all([
      atFetchAll(TABLES.fournisseurs.id),
      atFetchAll(TABLES['factures-fournisseurs'].id),
      atFetchAll(TABLES.commandes.id),
    ]);

    // Anti-doublon : même numéro de facture déjà saisi
    const doublon = facturesExistantes.find(x => String(x.fields['Numéro'] || '').trim().toLowerCase() === String(numero).trim().toLowerCase());
    if (doublon) throw new Error(`Facture ${numero} déjà saisie (record ${doublon.id})`);

    // Rapprochement fournisseur par nom (insensible casse, inclusion bidirectionnelle)
    const nomFournisseur = String(parsed.fournisseur?.nom || '').toLowerCase().trim();
    const fournisseur = nomFournisseur ? fournisseurs.find(x => {
      const n = String(x.fields['Nom'] || '').toLowerCase().trim();
      return n && (n.includes(nomFournisseur) || nomFournisseur.includes(n));
    }) : null;

    // Rapprochement commande : param explicite > référence BC > contremarque
    let commande = commandeIdParam ? commandes.find(x => x.id === commandeIdParam) : null;
    if (!commande && meta.reference_commande) {
      const ref = String(meta.reference_commande).toLowerCase().trim();
      commande = commandes.find(x => String(x.fields['Numéro'] || '').toLowerCase().trim() === ref
        || String(x.fields['Référence courte'] || '').toLowerCase().trim() === ref);
    }
    if (!commande && meta.contremarque) {
      const cm = String(meta.contremarque).toLowerCase().trim();
      commande = commandes.find(x => String(x.fields['Contremarque'] || '').toLowerCase().trim() === cm);
    }

    // Contrôle automatique (pointage facture ↔ commande)
    const controles = [];
    let ecart = null;
    if (commande) {
      controles.push(`Commande rapprochée : ${commande.fields['Numéro'] || commande.id}`);
      const mtCommande = Number(commande.fields['Montant HT']);
      const mtFacture = Number(totaux.total_ht);
      if (!isNaN(mtCommande) && !isNaN(mtFacture) && mtCommande > 0) {
        ecart = Math.round((mtFacture - mtCommande) * 100) / 100;
        controles.push(Math.abs(ecart) < 1
          ? `✓ Montant HT conforme à la commande (${euros(mtCommande)})`
          : `⚠ Écart HT de ${euros(ecart)} vs commande (facture ${euros(mtFacture)} / commande ${euros(mtCommande)})`);
      }
      const fournCommande = (commande.fields['Fournisseur'] || [])[0];
      if (fournisseur && fournCommande && fournCommande !== fournisseur.id) {
        controles.push('⚠ Le fournisseur de la facture ne correspond pas à celui de la commande');
      }
    } else {
      controles.push('Aucune commande rapprochée automatiquement — vérifier manuellement');
    }
    if (!fournisseur && nomFournisseur) controles.push(`⚠ Fournisseur "${parsed.fournisseur.nom}" introuvable dans la table Fournisseurs`);

    const created = await atCreate(TABLES['factures-fournisseurs'].id, {
      'Numéro': numero,
      ...(fournisseur ? { 'Fournisseur': [fournisseur.id] } : {}),
      ...(commande ? { 'Commande': [commande.id], 'Projet': commande.fields['Projet'] || [] } : {}),
      'Date facture': meta.date_facture || todayISO(),
      'Date échéance': meta.date_echeance || addDays(meta.date_facture || todayISO(), 30),
      'Montant HT': Number(totaux.total_ht) || 0,
      'Montant TVA': Number(totaux.total_tva) || 0,
      'Montant TTC': Number(totaux.total_ttc) || 0,
      'Statut': 'À contrôler',
      'Contrôle': controles.join('\n'),
      ...(ecart != null ? { 'Écart': ecart } : {}),
      'Alertes parsing': parsed.alertes_parsing || '',
      'Notes': parsed.lignes_resume || '',
    });

    // Attache le PDF original (limite 5 MB content API)
    if (req.file.buffer.length <= 5 * 1024 * 1024) {
      await atUploadAttachment(created.id, FF_FIELDS.pdf, req.file.buffer, nomFichier(req.file) || `${numero}.pdf`)
        .catch(err => logger.warn({ err: err.message }, '[factures-fournisseurs] upload PDF échoué'));
    }
    logger.info({ numero, fournisseur: fournisseur?.fields['Nom'], commande: commande?.fields['Numéro'], ecart }, '[factures-fournisseurs] importée');
    return { ok: true, facture: { id: created.id, ...created.fields }, controles, alertes: parsed.alertes_parsing || '' };
  });
});

// GET /api/reglements/a-preparer — factures fournisseurs à payer, groupées par
// semaine d'échéance (préparation des virements du lundi).
app.get('/api/reglements/a-preparer', requireAdmin, async (req, res) => {
  try {
    const today = todayISO();
    const [factures, fournisseurs] = await Promise.all([
      atFetchAll(TABLES['factures-fournisseurs'].id),
      atFetchAll(TABLES.fournisseurs.id),
    ]);
    const fournById = new Map(fournisseurs.map(x => [x.id, x.fields['Nom'] || '?']));
    const aPayer = factures
      .filter(x => ['Validée', 'À payer'].includes(x.fields['Statut'] || ''))
      .map(x => ({
        id: x.id,
        numero: x.fields['Numéro'] || '?',
        fournisseur: fournById.get((x.fields['Fournisseur'] || [])[0]) || '?',
        dateEcheance: x.fields['Date échéance'] || null,
        montantTTC: Number(x.fields['Montant TTC']) || 0,
        statut: x.fields['Statut'],
        enRetard: !!(x.fields['Date échéance'] && x.fields['Date échéance'] < today),
        semaine: x.fields['Date échéance'] ? mondayOf(x.fields['Date échéance']) : null,
      }))
      .sort((a, b) => String(a.dateEcheance || '9999').localeCompare(String(b.dateEcheance || '9999')));

    const parSemaine = {};
    for (const f of aPayer) {
      const key = f.semaine || 'sans-date';
      (parSemaine[key] = parSemaine[key] || { factures: [], total: 0 }).factures.push(f);
      parSemaine[key].total = Math.round((parSemaine[key].total + f.montantTTC) * 100) / 100;
    }
    res.json({ ok: true, aPayer, parSemaine, total: Math.round(aPayer.reduce((s, f) => s + f.montantTTC, 0) * 100) / 100 });
  } catch (e) {
    logger.error('[reglements/a-preparer] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/factures-fournisseurs/:id/payer — marque payée (date + mode).
app.post('/api/factures-fournisseurs/:id/payer', requireAdmin, async (req, res) => {
  try {
    await atPatch(TABLES['factures-fournisseurs'].id, req.params.id, {
      'Statut': 'Payée',
      'Date paiement': req.body?.date || todayISO(),
      ...(req.body?.mode ? { 'Mode paiement': req.body.mode } : {}),
    });
    res.json({ ok: true });
  } catch (e) {
    logger.error('[factures-fournisseurs/payer] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// --- Trésorerie ----------------------------------------------------------------

// GET /api/tresorerie/plan?semaines=12 — plan de trésorerie hebdomadaire.
// Entrées = factures clients non soldées + échéances devis non encaissées non
// facturées (dédup via echeancesFacturees). Sorties = factures fournisseurs dues.
app.get('/api/tresorerie/plan', requireAdmin, async (req, res) => {
  try {
    const nbSemaines = Math.min(Math.max(parseInt(req.query.semaines, 10) || 12, 4), 26);
    const today = todayISO();
    const [facturesCliRaw, echeancesRaw, facturesFournRaw, fournisseurs] = await Promise.all([
      atFetchAll(TABLES['factures-clients'].id),
      atFetchAll(TABLES['echeances-devis'].id),
      atFetchAll(TABLES['factures-fournisseurs'].id),
      atFetchAll(TABLES.fournisseurs.id),
    ]);
    const facturesCli = facturesCliRaw.map(normFactureClient);
    const fournById = new Map(fournisseurs.map(x => [x.id, x.fields['Nom'] || '?']));

    const entrees = [];
    for (const f of facturesCli) {
      if (['Payée', 'Annulée'].includes(f.statut) || f.montantRestant <= 0) continue;
      entrees.push({ date: f.dateEcheance || f.dateEmission, montant: f.montantRestant, label: `Facture ${f.numero}`, kind: 'facture-client', id: f.id });
    }
    const facturees = echeancesFacturees(facturesCli);
    const devisIds = [...new Set(echeancesRaw.flatMap(e => e.fields.Devis || []))];
    const devisEch = devisIds.length ? await atFetchByIds(TABLES.devis.id, devisIds) : [];
    const signes = new Set(devisEch.filter(d => d.fields.Statut === 'Signé').map(d => d.id));
    for (const e of echeancesRaw) {
      if (!signes.has(e.fields.Devis?.[0])) continue;
      if ((e.fields['Statut'] || '') === 'Encaissé' || facturees.has(e.id)) continue;
      const restant = (Number(e.fields['Montant prévu']) || 0) - (Number(e.fields['Montant réglé']) || 0);
      if (restant <= 0) continue;
      entrees.push({ date: e.fields['Date prévue'] || null, montant: Math.round(restant * 100) / 100, label: `Échéance ${e.fields['Libellé'] || '?'}`, kind: 'echeance', id: e.id });
    }
    const sorties = [];
    for (const x of facturesFournRaw) {
      const statut = x.fields['Statut'] || '';
      if (['Payée', 'Avoir reçu'].includes(statut)) continue;
      const ttc = Number(x.fields['Montant TTC']) || 0;
      if (ttc <= 0) continue;
      sorties.push({
        date: x.fields['Date échéance'] || x.fields['Date facture'] || null,
        montant: ttc,
        label: `${x.fields['Numéro'] || '?'} — ${fournById.get((x.fields['Fournisseur'] || [])[0]) || '?'}${statut === 'Litige' ? ' (litige)' : ''}`,
        kind: 'facture-fournisseur', id: x.id,
      });
    }
    const plan = buildPlanTresorerie({ entrees, sorties, today, nbSemaines });
    res.json({ ok: true, today, nbSemaines, ...plan });
  } catch (e) {
    logger.error('[tresorerie/plan] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/tresorerie/export-compta?mois=YYYY-MM[&format=json] — pièces du mois
// (ventes + achats) pour l'expert-comptable. CSV Excel FR par défaut.
app.get('/api/tresorerie/export-compta', requireAdmin, async (req, res) => {
  const mois = String(req.query.mois || '').trim();
  if (!/^\d{4}-\d{2}$/.test(mois)) return res.status(400).json({ error: 'mois=YYYY-MM requis' });
  try {
    const [facturesCliRaw, facturesFournRaw, clients, fournisseurs] = await Promise.all([
      atFetchAll(TABLES['factures-clients'].id),
      atFetchAll(TABLES['factures-fournisseurs'].id),
      atFetchAll(TABLES.clients.id),
      atFetchAll(TABLES.fournisseurs.id),
    ]);
    const clientById = new Map(clients.map(x => [x.id, x.fields['Nom'] || '?']));
    const fournById = new Map(fournisseurs.map(x => [x.id, x.fields['Nom'] || '?']));

    const rows = [];
    for (const r of facturesCliRaw) {
      const f = r.fields || {};
      if ((f['Date émission'] || '').slice(0, 7) !== mois) continue;
      if ((f['Statut'] || '') === 'Annulée') continue;
      rows.push({
        sens: 'Vente', numero: f['Numéro'] || '?', tiers: clientById.get((f['Client'] || [])[0]) || '?',
        date: f['Date émission'] || '', echeance: f['Date échéance'] || '',
        ht: Number(f['Montant HT']) || 0, tva: Number(f['Montant TVA']) || 0, ttc: Number(f['Montant TTC']) || 0,
        regle: Number(f['Montant réglé']) || 0, statut: f['Statut'] || '', mode: f['Mode règlement'] || '',
      });
    }
    for (const r of facturesFournRaw) {
      const f = r.fields || {};
      if ((f['Date facture'] || '').slice(0, 7) !== mois) continue;
      rows.push({
        sens: 'Achat', numero: f['Numéro'] || '?', tiers: fournById.get((f['Fournisseur'] || [])[0]) || '?',
        date: f['Date facture'] || '', echeance: f['Date échéance'] || '',
        ht: Number(f['Montant HT']) || 0, tva: Number(f['Montant TVA']) || 0, ttc: Number(f['Montant TTC']) || 0,
        regle: f['Statut'] === 'Payée' ? (Number(f['Montant TTC']) || 0) : 0, statut: f['Statut'] || '', mode: f['Mode paiement'] || '',
      });
    }
    rows.sort((a, b) => (a.date || '').localeCompare(b.date || ''));

    if (req.query.format === 'json') return res.json({ ok: true, mois, rows });
    const csv = toCsv(rows, [
      { key: 'sens', label: 'Sens' }, { key: 'numero', label: 'Numéro' }, { key: 'tiers', label: 'Tiers' },
      { key: 'date', label: 'Date' }, { key: 'echeance', label: 'Échéance' },
      { key: 'ht', label: 'Montant HT' }, { key: 'tva', label: 'TVA' }, { key: 'ttc', label: 'Montant TTC' },
      { key: 'regle', label: 'Réglé' }, { key: 'statut', label: 'Statut' }, { key: 'mode', label: 'Mode' },
    ]);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="compta-tanguy-design-${mois}.csv"`);
    res.send(csv);
  } catch (e) {
    logger.error('[tresorerie/export-compta] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// --- RH (admin only — données personnelles) ------------------------------------

function normSalarie(r) {
  const f = r.fields || {};
  return {
    id: r.id, nom: f['Nom'] || '?', poste: f['Poste'] || '', typeContrat: f['Type contrat'] || '',
    soldeConges: typeof f['Solde congés'] === 'number' ? f['Solde congés'] : null,
    dateEntree: f['Date entrée'] || null,
    // Paramètres de congés réglés par Virginie sur la fiche du salarié.
    // Absents ou vides = valeurs par défaut (30 j ouvrables, pas de RTT, 0 report).
    joursCpAn: typeof f['Jours CP par an'] === 'number' ? f['Jours CP par an'] : null,
    joursRttAn: typeof f['Jours RTT par an'] === 'number' ? f['Jours RTT par an'] : null,
    reportCp: typeof f['Report CP'] === 'number' ? f['Report CP'] : null,
    heuresPour1Rtt: typeof f['Heures pour 1 RTT'] === 'number' ? f['Heures pour 1 RTT'] : null,
    prochaineVisite: f['Prochaine visite médicale'] || null, actif: !!f['Actif'],
  };
}

// GET /api/rh/paie?mois=YYYY-MM[&format=csv] — éléments de paie mensuels par salarié.
app.get('/api/rh/paie', requireAdmin, async (req, res) => {
  const mois = String(req.query.mois || '').trim();
  if (!/^\d{4}-\d{2}$/.test(mois)) return res.status(400).json({ error: 'mois=YYYY-MM requis' });
  try {
    const [salariesRaw, heuresRaw, absencesRaw] = await Promise.all([
      atFetchAll(TABLES.salaries.id),
      atFetchAll(TABLES['heures-salaries'].id),
      atFetchAll(TABLES.absences.id),
    ]);
    const salaries = salariesRaw.map(normSalarie).filter(s => s.actif);
    const heures = heuresRaw.map(r => ({
      salarieId: (r.fields['Salarié'] || [])[0], semaine: r.fields['Semaine du'] || '',
      heuresNormales: Number(r.fields['Heures normales']) || 0, heuresSupp: Number(r.fields['Heures supp']) || 0,
    }));
    const absences = absencesRaw.map(r => ({
      salarieId: (r.fields['Salarié'] || [])[0], type: r.fields['Type'] || 'Autre',
      dateDebut: r.fields['Date début'] || null, dateFin: r.fields['Date fin'] || null,
      jours: Number(r.fields['Jours ouvrés']) || 0, statut: r.fields['Statut'] || '',
    }));
    const recap = recapPaieMois({ salaries, heures, absences, mois });

    if (req.query.format === 'csv') {
      const csv = toCsv(recap, [
        { key: 'nom', label: 'Salarié' }, { key: 'poste', label: 'Poste' }, { key: 'typeContrat', label: 'Contrat' },
        { key: 'heuresNormales', label: 'Heures normales' }, { key: 'heuresSupp', label: 'Heures supp' },
        { key: 'congesPris', label: 'Congés/RTT pris (j)' }, { key: 'maladie', label: 'Maladie (j)' },
        { key: 'autresAbsences', label: 'Autres absences (j)' },
      ]);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="paie-${mois}.csv"`);
      return res.send(csv);
    }
    res.json({ ok: true, mois, recap });
  } catch (e) {
    logger.error('[rh/paie] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/rh/conges — compteurs de congés payés, RECALCULÉS à chaque appel.
// Remplace le champ Airtable « Solde congés », qui ne faisait que descendre
// (jamais crédité) et affichait −25 pour un salarié au 02/09/2026.
app.get('/api/rh/conges', requireAdmin, async (req, res) => {
  const aujourdhui = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || ''))
    ? String(req.query.date)
    : new Date().toISOString().slice(0, 10);
  try {
    const [salariesRaw, absencesRaw, heuresRaw] = await Promise.all([
      atFetchAll(TABLES.salaries.id),
      atFetchAll(TABLES.absences.id),
      atFetchAll(TABLES['heures-salaries'].id),
    ]);
    const salaries = salariesRaw.map(normSalarie).filter(s => s.actif);
    const absences = absencesRaw.map(r => ({
      id: r.id,
      salarieId: (r.fields['Salarié'] || [])[0],
      libelle: r.fields['Libellé'] || '',
      type: r.fields['Type'] || 'Autre',
      dateDebut: r.fields['Date début'] || null,
      dateFin: r.fields['Date fin'] || null,
      statut: r.fields['Statut'] || '',
    })).filter(a => a.salarieId && a.dateDebut);
    // Heures supplémentaires : elles alimentent les RTT des salariés dont la
    // fiche porte « Heures pour 1 RTT » (cas de l'alternance).
    const heures = heuresRaw.map(r => ({
      salarieId: (r.fields['Salarié'] || [])[0],
      semaine: r.fields['Semaine du'] || '',
      heuresSupp: Number(r.fields['Heures supp']) || 0,
      valide: !!r.fields['Validé'],
    })).filter(h => h.salarieId && h.semaine);
    const compteurs = compteursCongesEquipe({ salaries, absences, heures, aujourdhui });
    res.json({ ok: true, aujourdhui, periode: compteurs[0]?.periode || null, compteurs });
  } catch (e) {
    logger.error('[rh/conges] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/rh/alertes — visites médicales à planifier/dépassées + absences à valider.
app.get('/api/rh/alertes', requireAdmin, async (req, res) => {
  try {
    const [salariesRaw, absencesRaw, heuresRaw] = await Promise.all([
      atFetchAll(TABLES.salaries.id),
      atFetchAll(TABLES.absences.id),
      atFetchAll(TABLES['heures-salaries'].id),
    ]);
    const salaries = salariesRaw.map(normSalarie).filter(s => s.actif);
    const visites = alertesVisitesMedicales(salaries, todayISO(), 60);
    const absencesAValider = absencesRaw
      .filter(r => (r.fields['Statut'] || '') === 'Demandée')
      .map(r => ({ id: r.id, libelle: r.fields['Libellé'] || '?', type: r.fields['Type'] || '?', dateDebut: r.fields['Date début'], dateFin: r.fields['Date fin'], jours: r.fields['Jours ouvrés'] }));
    // Relevés d'heures supp non encore validés : tant qu'ils ne le sont pas, ils
    // ne se convertissent pas en RTT. On ne remonte que ceux qui portent des
    // heures supp (les semaines à 0 supp n'ont rien à valider pour le RTT).
    const heuresAValider = heuresRaw
      .filter(r => !r.fields['Validé'] && (Number(r.fields['Heures supp']) || 0) > 0)
      .map(r => ({ id: r.id, libelle: r.fields['Libellé'] || '?', semaine: r.fields['Semaine du'] || null, heuresSupp: Number(r.fields['Heures supp']) || 0 }));
    res.json({ ok: true, visites, absencesAValider, heuresAValider });
  } catch (e) {
    logger.error('[rh/alertes] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/rh/absences — déclare une absence (libellé + jours ouvrés auto).
app.post('/api/rh/absences', requireAdmin, async (req, res) => {
  const { salarieId, type, dateDebut, dateFin, jours, notes } = req.body || {};
  if (!salarieId || !type || !dateDebut) return res.status(400).json({ error: 'salarieId, type et dateDebut requis' });
  try {
    const sal = (await atFetchByIds(TABLES.salaries.id, [salarieId]))[0];
    if (!sal) return res.status(404).json({ error: 'salarié introuvable' });
    const fin = dateFin || dateDebut;
    const nbJours = Number(jours) > 0 ? Number(jours) : joursOuvres(dateDebut, fin);
    const created = await atCreate(TABLES.absences.id, {
      'Libellé': `${sal.fields['Nom'] || '?'} — ${type} — ${dateDebut}${fin !== dateDebut ? ` → ${fin}` : ''}`,
      'Salarié': [salarieId],
      'Type': type,
      'Date début': dateDebut,
      'Date fin': fin,
      'Jours ouvrés': nbJours,
      'Statut': 'Demandée',
      ...(notes ? { 'Notes': notes } : {}),
    });
    res.json({ ok: true, absence: { id: created.id, ...created.fields } });
  } catch (e) {
    logger.error('[rh/absences] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/rh/absences/:id/decision — valide ou refuse. À la validation d'un
// congé payé / RTT, décrémente le solde de congés du salarié.
app.post('/api/rh/absences/:id/decision', requireAdmin, async (req, res) => {
  const decision = req.body?.decision;
  if (!['Validée', 'Refusée'].includes(decision)) return res.status(400).json({ error: 'decision = Validée | Refusée' });
  try {
    const abs = (await atFetchByIds(TABLES.absences.id, [req.params.id]))[0];
    if (!abs) return res.status(404).json({ error: 'absence introuvable' });
    if ((abs.fields['Statut'] || '') !== 'Demandée') return res.status(409).json({ error: `absence déjà ${abs.fields['Statut']}` });
    await atPatch(TABLES.absences.id, abs.id, { 'Statut': decision });
    // Le solde n'est PLUS décrémenté ici (02/09/2026). Ce compteur ne faisait que
    // descendre — jamais crédité de l'acquisition — et affichait −25 j pour un
    // salarié. Le solde est désormais RECALCULÉ à l'affichage par
    // services/conges-helper (acquis − posés distincts), donc il ne peut plus
    // dériver, et une absence corrigée ou supprimée se répercute d'elle-même.
    logger.info({ absence: abs.fields['Libellé'], decision }, '[rh/absences] décision');
    res.json({ ok: true, decision });
  } catch (e) {
    logger.error('[rh/absences/decision] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/rh/heures/:id/valider — valide (ou dévalide) un relevé d'heures.
// Les heures supp ne se convertissent en RTT qu'une fois VALIDÉES, exactement
// comme les absences ne comptent qu'une fois validées. Sans ce geste, elles
// restaient « en attente » indéfiniment et aucun RTT n'était crédité depuis le
// cockpit (il fallait cocher la case à la main dans Airtable).
app.post('/api/rh/heures/:id/valider', requireAdmin, async (req, res) => {
  const valide = req.body?.valide === undefined ? true : !!req.body.valide;
  try {
    const h = (await atFetchByIds(TABLES['heures-salaries'].id, [req.params.id]))[0];
    if (!h) return res.status(404).json({ error: 'relevé d\'heures introuvable' });
    await atPatch(TABLES['heures-salaries'].id, h.id, { 'Validé': valide });
    logger.info({ heures: h.fields['Libellé'], valide }, '[rh/heures] validation');
    res.json({ ok: true, valide });
  } catch (e) {
    logger.error('[rh/heures/valider] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/rh/heures — saisie hebdo des heures (upsert par salarié + semaine).
app.post('/api/rh/heures', requireAdmin, async (req, res) => {
  const { salarieId, semaine, heuresNormales, heuresSupp, projetId, notes } = req.body || {};
  if (!salarieId || !semaine || !/^\d{4}-\d{2}-\d{2}$/.test(semaine)) {
    return res.status(400).json({ error: 'salarieId et semaine (YYYY-MM-DD) requis' });
  }
  try {
    const lundi = mondayOf(semaine);
    const sal = (await atFetchByIds(TABLES.salaries.id, [salarieId]))[0];
    if (!sal) return res.status(404).json({ error: 'salarié introuvable' });
    const fields = {
      'Heures normales': Number(heuresNormales) || 0,
      'Heures supp': Number(heuresSupp) || 0,
      ...(projetId ? { 'Projet': [projetId] } : {}),
      ...(notes ? { 'Notes': notes } : {}),
    };
    // Upsert : un seul relevé par salarié et par semaine
    const existants = await atFetchAll(TABLES['heures-salaries'].id);
    const existant = existants.find(r => (r.fields['Salarié'] || [])[0] === salarieId && r.fields['Semaine du'] === lundi);
    let rec;
    if (existant) {
      rec = await atPatch(TABLES['heures-salaries'].id, existant.id, fields);
    } else {
      const [y, m, d] = lundi.split('-');
      rec = await atCreate(TABLES['heures-salaries'].id, {
        'Libellé': `${sal.fields['Nom'] || '?'} — semaine du ${d}/${m}`,
        'Salarié': [salarieId],
        'Semaine du': lundi,
        ...fields,
      });
    }
    res.json({ ok: true, heures: { id: rec.id, ...rec.fields }, updated: !!existant });
  } catch (e) {
    logger.error('[rh/heures] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// --- Logistique Tanguy Design ----------------------------------------------------

// GET /api/commandes-retards — commandes dont la livraison prévue est dépassée,
// avec email de relance fournisseur prêt (mailto souverain).
// NB : pas /api/commandes/retards, qui serait avalé par GET /api/commandes/:id.
app.get('/api/commandes-retards', requireAuth, async (req, res) => {
  try {
    const today = todayISO();
    const [commandes, fournisseurs, projets] = await Promise.all([
      atFetchAll(TABLES.commandes.id),
      atFetchAll(TABLES.fournisseurs.id),
      atFetchAll(TABLES.projets.id),
    ]);
    const fournById = new Map(fournisseurs.map(x => [x.id, x.fields]));
    const projetById = new Map(projets.map(x => [x.id, x.fields]));
    const STATUTS_CLOS = /livr|r[ée]cep|reçu|annul|termin/i;

    const retards = commandes
      .filter(c => c.fields['Date livraison prévue'] && c.fields['Date livraison prévue'] < today)
      .filter(c => !STATUTS_CLOS.test(String(c.fields['Statut'] || '')))
      .map(c => {
        const fourn = fournById.get((c.fields['Fournisseur'] || [])[0]) || {};
        const projet = projetById.get((c.fields['Projet'] || [])[0]) || {};
        const email = buildEmailRelanceFournisseur({
          numero: c.fields['Numéro'] || c.id,
          contremarque: c.fields['Contremarque'] || '',
          dateLivraisonPrevue: c.fields['Date livraison prévue'],
          fournisseurNom: fourn['Nom'] || '',
        });
        return {
          id: c.id,
          numero: c.fields['Numéro'] || '?',
          type: c.fields['Type'] || '',
          statut: c.fields['Statut'] || '',
          fournisseur: fourn['Nom'] || '?',
          projetRef: projet['Référence'] || '',
          dateLivraisonPrevue: c.fields['Date livraison prévue'],
          joursRetard: joursRetard(c.fields['Date livraison prévue'], today),
          relance: { sujet: email.sujet, mailto: buildMailto(fourn['Email commande'] || '', email.sujet, email.corps) },
        };
      })
      .sort((a, b) => b.joursRetard - a.joursRetard);
    res.json({ ok: true, retards });
  } catch (e) {
    logger.error('[commandes/retards] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/projets/:id/dossier-chantier — génère la checklist administrative
// avant démarrage chantier (tâches idempotentes, échéance = pose - 30 j).
const DOSSIER_CHANTIER_TACHES = [
  'Dossier chantier — Collecter plans signés + feuille de choix',
  'Dossier chantier — Vérifier autorisations (copropriété / urbanisme)',
  'Dossier chantier — Vérifier encaissement acompte',
  'Dossier chantier — Attestations assurance artisans à jour',
  'Dossier chantier — Confirmer accès chantier / stationnement / étage',
  'Dossier chantier — Transmettre dossier technique aux artisans',
];
app.post('/api/projets/:id/dossier-chantier', requireAuth, async (req, res) => {
  const projetId = req.params.id;
  try {
    const projet = (await atFetchByIds(TABLES.projets.id, [projetId]))[0];
    if (!projet) return res.status(404).json({ error: 'projet introuvable' });
    const tachesIds = projet.fields['Tâches'] || [];
    const existantes = tachesIds.length ? await atFetchByIds(TABLES.taches.id, tachesIds) : [];
    const titresExistants = new Set(existantes.map(t => t.fields['Titre']));
    const echeance = projet.fields['Date pose prévue'] ? addDays(projet.fields['Date pose prévue'], -30) : null;

    const aCreer = DOSSIER_CHANTIER_TACHES.filter(t => !titresExistants.has(t)).map(titre => ({
      'Titre': titre,
      'Projet': [projetId],
      'Statut': 'À faire',
      'Priorité': 'Haute',
      'Assignée à': 'Virginie',
      ...(echeance ? { 'Échéance': echeance } : {}),
      'Description': 'Checklist dossier administratif avant démarrage chantier (générée automatiquement).',
    }));
    const created = aCreer.length ? await atCreateBatch(TABLES.taches.id, aCreer) : [];
    logger.info({ projetId, creees: created.length, dejaPresentes: DOSSIER_CHANTIER_TACHES.length - aCreer.length }, '[dossier-chantier] checklist générée');
    res.json({ ok: true, creees: created.length, dejaPresentes: DOSSIER_CHANTIER_TACHES.length - aCreer.length });
  } catch (e) {
    logger.error('[dossier-chantier] error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// --- Static ---
// Sprint v3.12 — Cutover : la racine sert le cockpit v3.
// Grand nettoyage 2026-06-07 : le cockpit v2 (rollback temporaire) est supprimé —
// routes /v2 + public/index.html + public/assets/js/main.js + public/assets/css.
// /assets reste monté : il sert public/assets/js/login.js (page /login).
app.use('/assets', express.static(path.join(__dirname, 'public', 'assets')));
app.use('/img', express.static(path.join(__dirname, 'public', 'img')));

// /v3/ — démo isolée du pivot client-centric (Sprint 1).
// Pas de redirect /v3 → /v3/ : Cloudflare normalise les URLs en supprimant le trailing
// slash, ce qui crée une boucle ERR_TOO_MANY_REDIRECTS. On sert le même HTML sur les
// deux paths, et tous les <link>/<script> de l'index.html sont en chemin absolu
// (/v3/assets/...) donc OK quel que soit le path d'entrée.
//
// Sprint v3.3 — cache-busting des modules ES :
// Le browser garde les imports ES en cache navigateur (cache-control max-age=14400
// imposé par Cloudflare malgré nos headers). Pour propager les fix immédiatement,
// on append `?v=<GITHUB_SHA>` sur tous les imports relatifs des fichiers .js de /v3/
// ET sur le main.js / styles.css référencés dans index.html. Chaque deploy = nouveau
// SHA = nouvelle URL = browser télécharge frais.
const V3_VERSION = (process.env.GITHUB_SHA || Date.now().toString(36)).slice(0, 12);
const v3IndexHtml = (() => {
  let html = fs.readFileSync(path.join(__dirname, 'public', 'v3', 'index.html'), 'utf8');
  html = html.replace(/src="\/v3\/assets\/js\/main\.js"/g, `src="/v3/assets/js/main.js?v=${V3_VERSION}"`);
  html = html.replace(/href="\/v3\/assets\/css\/styles\.css"/g, `href="/v3/assets/css/styles.css?v=${V3_VERSION}"`);
  return html;
})();
const v3Index = (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.type('html').send(v3IndexHtml);
};

// ================================================================================
// ESPACE POSEUR — accès terrain restreint (documents chantier + photos)
// ================================================================================
const POSEUR_TAG = (login) => `p-${String(login).toLowerCase()}__`; // préfixe fichier = propriété

// Liste des chantiers actifs — champs minimaux, AUCUNE donnée financière.
app.get('/api/poseur/chantiers', requireAuth, requirePoseur, async (req, res) => {
  try {
    const [projets, clients] = await Promise.all([
      atFetchAll(TABLES.projets.id),
      atFetchAll(TABLES.clients.id).catch(() => []),
    ]);
    const clientNom = {};
    for (const c of clients) clientNom[c.id] = c.fields?.Nom || c.fields?.['Nom complet'] || '';
    const chantiers = projets
      .filter(p => p.fields?.Nom && p.fields['Phase commerciale'] !== 'Refus' && !p.fields['Archivé'])
      .map(p => ({
        id: p.id,
        nom: p.fields.Nom,
        ville: p.fields.Ville || p.fields['Ville chantier'] || '',
        adresse: p.fields['Adresse chantier'] || '',
        client: (p.fields.Client || []).map(id => clientNom[id]).filter(Boolean).join(', '),
        phase: p.fields['Phase commerciale'] || '',
      }))
      .sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
    res.json({ chantiers });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Documents d'un chantier (4 catégories). Marque les photos "mine" (supprimables).
app.get('/api/poseur/chantiers/:id', requireAuth, requirePoseur, async (req, res) => {
  try {
    const login = String(req.session.user).toLowerCase();
    const pr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${req.params.id}`,
      { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (!pr.ok) return res.status(404).json({ error: 'chantier introuvable' });
    const f = (await pr.json()).fields || {};
    const mapAtt = (arr, taggable) => (arr || []).map(a => ({
      id: a.id, url: a.url, filename: a.filename, type: a.type,
      thumb: a.thumbnails?.large?.url || a.thumbnails?.small?.url || a.url,
      mine: taggable ? String(a.filename || '').startsWith(POSEUR_TAG(login)) : false,
    }));
    res.json({
      id: req.params.id,
      nom: f.Nom || '',
      adresse: f['Adresse chantier'] || f.Ville || '',
      docs: {
        'Plan 3D':          mapAtt(f['Plan 3D'], false),
        'Plan technique':   mapAtt(f['Plan technique'], false),
        'Documents projet': mapAtt(f['Documents projet'], false),
        'Images':           mapAtt(f['Images'], true),
      },
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Ajout d'une photo (champ Images) — taguée au nom du poseur.
app.post('/api/poseur/chantiers/:id/photos', requireAuth, requirePoseur, uploadImage.single('photo'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'photo requise' });
  try {
    const login = String(req.session.user).toLowerCase();
    const fieldId = await resolveProjetFieldId('Images');
    const safe = (nomFichier(req.file) || 'photo.jpg').replace(/[^\w.\-]+/g, '_').slice(-60);
    const filename = `${POSEUR_TAG(login)}${Date.now()}__${safe}`;
    await atUploadAttachment(req.params.id, fieldId, req.file.buffer, filename, req.file.mimetype);
    logger.info(`[poseur] photo ajoutée par ${login} au chantier ${req.params.id}`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Suppression d'une photo — UNIQUEMENT si ajoutée par ce poseur (ou admin).
app.delete('/api/poseur/chantiers/:id/photos/:attId', requireAuth, requirePoseur, async (req, res) => {
  try {
    const login = String(req.session.user).toLowerCase();
    const pr = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${req.params.id}`,
      { headers: { Authorization: `Bearer ${AT_KEY}` } });
    if (!pr.ok) return res.status(404).json({ error: 'chantier introuvable' });
    const images = (await pr.json()).fields?.['Images'] || [];
    const target = images.find(a => a.id === req.params.attId);
    if (!target) return res.status(404).json({ error: 'photo introuvable' });
    const isAdmin = ADMIN_LOGINS.has(req.session.user);
    if (!isAdmin && !String(target.filename || '').startsWith(POSEUR_TAG(login))) {
      return res.status(403).json({ error: 'Vous ne pouvez supprimer que vos propres photos.' });
    }
    const remaining = images.filter(a => a.id !== req.params.attId).map(a => ({ id: a.id }));
    const patch = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLES.projets.id}/${req.params.id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${AT_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { 'Images': remaining } }),
    });
    if (!patch.ok) { const e = await patch.json().catch(() => ({})); throw new Error(e.error?.message || patch.status); }
    logger.info(`[poseur] photo supprimée par ${login} sur ${req.params.id}`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Page mobile de l'espace poseur (cache-busting du JS comme /login et /v3).
let _poseurHtml = null;
app.get('/poseur', requireAuth, (req, res) => {
  if (!_poseurHtml) {
    _poseurHtml = fs.readFileSync(path.join(__dirname, 'public', 'poseur.html'), 'utf8')
      .replace('src="/assets/js/poseur.js"', `src="/assets/js/poseur.js?v=${V3_VERSION}"`);
  }
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.type('html').send(_poseurHtml);
});

// Sprint v3.12 — La racine sert le cockpit v3 (cutover). Les poseurs → espace dédié.
app.get('/', requireAuth, async (req, res) => {
  if (await isRestrictedPoseur(req)) return res.redirect('/poseur');
  return v3Index(req, res);
});
app.get('/v3',  requireAuth, v3Index);  // alias pour bookmarks existants
app.get('/v3/', requireAuth, v3Index);  // idem

// Middleware qui réécrit tous les imports relatifs des .js de /v3/ avec ?v=VERSION
// pour forcer le browser à télécharger les nouveaux modules à chaque déploiement.
// Doit être placé AVANT express.static pour intercepter.
app.get(/^\/v3\/assets\/js\/.+\.js$/, requireAuth, (req, res, next) => {
  const fp = path.join(__dirname, 'public', req.path);
  if (!fs.existsSync(fp)) return next();
  let js;
  try { js = fs.readFileSync(fp, 'utf8'); }
  catch (e) { return next(); }
  // Réécrit `from './x.js'` → `from './x.js?v=VERSION'`
  js = js.replace(/(\bfrom\s+|\bimport\s+|\bimport\(\s*)(['"])(\.\.?\/[^'"]+\.js)\2/g,
    (m, prefix, q, p) => `${prefix}${q}${p}?v=${V3_VERSION}${q}`);
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.send(js);
});
// V3 est encore en dev rapide : pas de cache long. Le browser doit toujours revalider
// (Cmd+R = ETag → 304 si pas changé, sinon 200 avec nouveau code). Cela évite que les
// users gardent un module ES obsolète après un fix déployé (cas vu 2026-05-21 : champ
// Artisans filtré côté front pas pris en compte parce que projet.js était en cache 4h).
// Le contrôle SAV lit uniquement cette feuille publique, sans exposer les pages ni les données.
app.get('/v3/assets/css/styles.css', (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'v3', 'assets', 'css', 'styles.css'));
});
app.use('/v3',  requireAuth, express.static(path.join(__dirname, 'public', 'v3'), {
  maxAge: 0,
  setHeaders: (res, filePath) => {
    if (/\.(js|css|html)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    }
  },
}));

// Le dernier middleware : l'erreur qu'une route a laissée passer est journalisée et reçoit sa réponse (services/filet.js).
app.use(gestionnaireErreurs(logger));

// Démarrage : sous flag e2e, on remappe d'abord les tables par nom (base de test),
// puis on écoute. En prod (flag absent), resolveTablesByNameIfE2E() est un no-op.
// require.main === module : on n'écoute QUE lancé directement (node server.js).
// Importé par un test (require('./server')), on expose `app` sans ouvrir de port.
if (require.main === module) {
  (async () => {
    try { await resolveTablesByNameIfE2E(); } catch (e) { logger.warn('[e2e] resolve tables KO: ' + e.message); }
    const serveur = app.listen(PORT, () => {
      logger.info(`✅ Tanguy Design — Cockpit v0.3.0 on port ${PORT}`);
      logger.info(`   Users: ${Object.keys(USERS).length} | Airtable: ${BASE_ID ? 'OK' : 'MISSING'} | Claude: ${process.env.ANTHROPIC_API_KEY ? 'OK' : 'MISSING'}`);
    });
    arretPropre(serveur);
  })();
}

// Arrêt propre (13/10/2026). Scaleway envoie SIGTERM quand il remplace ou endort l'instance (déploiement,
// mise en veille à min_scale 0). Node s'arrêtait net : la page en cours de chargement finissait en
// « connection reset by peer » ou en page « EOF » (vu sur cdlink le même jour). Désormais : plus de nouvelle
// connexion, les requêtes en cours se terminent — et leur réponse demande au proxy de fermer la connexion —,
// les connexions au repos se ferment, puis on sort (10 s au plus). Preuve : services/arret-propre.test.js.
function arretPropre(serveur) {
  let enArret = false;
  serveur.prependListener('request', (_req, res) => {
    const writeHead = res.writeHead;
    res.writeHead = function (...args) { if (enArret && !res.headersSent) res.setHeader('Connection', 'close'); return writeHead.apply(this, args); };
  });
  const arreter = (signal) => {
    if (enArret) return;
    enArret = true;
    logger.info(`[arrêt] ${signal} reçu : fin des requêtes en cours`);
    serveur.close(() => { logger.info('[arrêt] terminé'); process.exit(0); });
    serveur.closeIdleConnections();
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on('SIGTERM', () => arreter('SIGTERM'));
  process.on('SIGINT', () => arreter('SIGINT'));
}

app.isAdminLogin = isAdminLogin; // exposé pour les tests d'accès
module.exports = app;
