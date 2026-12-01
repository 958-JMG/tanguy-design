'use strict';
// Passerelle IA — modèle retiré du 30/11/2026 (claude-sonnet-4-5 → 404 sur tous
// les imports PDF). Les essais de bout en bout font tourner le VRAI SDK installé
// contre un faux serveur Anthropic local : aucun appel réseau, aucune clé réelle.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const RETIRES = [
  'claude-sonnet-4-5', 'claude-sonnet-4-5-20250929', 'claude-sonnet-4-20250514',
  'claude-opus-4-1-20250805', 'claude-opus-4-20250514', 'claude-3-7-sonnet-20250219',
  'claude-3-5-sonnet-20241022', 'claude-3-5-haiku-20241022', 'claude-3-haiku-20240307',
];

function chargerAi() {
  delete require.cache[require.resolve('./ai')];
  return require('./ai');
}

test('aucun niveau Anthropic ne vise un modèle retiré', () => {
  const { MODELES } = chargerAi();
  for (const [niveau, id] of Object.entries(MODELES.anthropic)) {
    assert.ok(!RETIRES.includes(id), `${niveau} vise ${id}, retiré`);
  }
  assert.equal(MODELES.anthropic.standard, 'claude-sonnet-5-5');
});

test('niveau standard : Sonnet 5.5 à effort low ; premium et rapide sans effort', () => {
  const { parametresAnthropic } = chargerAi();
  const messages = [{ role: 'user', content: 'x' }];
  const std = parametresAnthropic({ niveau: 'standard', messages, maxTokens: 14000 });
  assert.equal(std.model, 'claude-sonnet-5-5');
  assert.deepEqual(std.output_config, { effort: 'low' });
  assert.equal(std.max_tokens, 14000);
  // Haiku 4.5 refuse le paramètre effort ; Opus 4.7 garde son comportement actuel.
  assert.equal(parametresAnthropic({ niveau: 'rapide', messages }).output_config, undefined);
  assert.equal(parametresAnthropic({ niveau: 'premium', messages }).output_config, undefined);
  // Réglages refusés par Sonnet 5.5 : jamais envoyés.
  for (const champ of ['temperature', 'top_p', 'top_k', 'thinking', 'tool_choice']) {
    assert.equal(champ in std, false, champ);
  }
});

test('réponse qui commence par un bloc thinking : seul le texte est rendu', () => {
  const { lireReponseAnthropic } = chargerAi();
  const r = lireReponseAnthropic({
    model: 'claude-sonnet-5-5', stop_reason: 'end_turn', usage: {},
    content: [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'text', text: '{"ok":true}' }],
  });
  assert.equal(r.texte, '{"ok":true}');
  assert.equal(r.arret, 'end_turn');
});

test('refus du modèle : message clair au lieu de « JSON invalide »', () => {
  const { lireReponseAnthropic } = chargerAi();
  assert.throws(
    () => lireReponseAnthropic({ stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [] }),
    /refusé d'analyser ce document \(cyber\)/,
  );
});

// --- Bout en bout : vrai SDK, faux serveur local ---------------------------------

function fauxServeurAnthropic() {
  const recus = [];
  const message = {
    id: 'msg_local', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
    stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 },
    content: [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'text', text: '{"numero":"D-1"}' }],
  };
  const serveur = http.createServer((req, res) => {
    let corps = '';
    req.on('data', (c) => { corps += c; });
    req.on('end', () => {
      const body = JSON.parse(corps);
      recus.push({ url: req.url, body });
      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(message));
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      ev('message_start', { message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } });
      ev('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } });
      ev('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'sig' } });
      ev('content_block_stop', { index: 0 });
      ev('content_block_start', { index: 1, content_block: { type: 'text', text: '' } });
      ev('content_block_delta', { index: 1, delta: { type: 'text_delta', text: '{"numero":' } });
      ev('content_block_delta', { index: 1, delta: { type: 'text_delta', text: '"D-1"}' } });
      ev('content_block_stop', { index: 1 });
      ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
      ev('message_stop', {});
      res.end();
    });
  });
  return new Promise((ok) => serveur.listen(0, '127.0.0.1', () => ok({ serveur, recus, port: serveur.address().port })));
}

test('bout en bout (SDK installé) : appel simple et lecture longue en flux', async (t) => {
  const { serveur, recus, port } = await fauxServeurAnthropic();
  t.after(() => serveur.close());
  const avant = { url: process.env.ANTHROPIC_BASE_URL, cle: process.env.ANTHROPIC_API_KEY, prov: process.env.AI_PROVIDER };
  t.after(() => {
    for (const [k, v] of [['ANTHROPIC_BASE_URL', avant.url], ['ANTHROPIC_API_KEY', avant.cle], ['AI_PROVIDER', avant.prov]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${port}`;
  process.env.ANTHROPIC_API_KEY = 'cle-factice-essai-local';
  delete process.env.AI_PROVIDER;
  const { completer } = chargerAi();
  const pdf = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0=' } };
  const messages = [{ role: 'user', content: [pdf, { type: 'text', text: 'Extrais.' }] }];

  const simple = await completer({ niveau: 'standard', maxTokens: 8000, messages });
  assert.equal(simple.texte, '{"numero":"D-1"}');

  const flux = await completer({ niveau: 'standard', maxTokens: 14000, lectureLongue: true, system: 'Schéma', messages });
  assert.equal(flux.texte, '{"numero":"D-1"}');
  assert.equal(flux.arret, 'end_turn');

  assert.equal(recus.length, 2);
  for (const { url, body } of recus) {
    assert.equal(url, '/v1/messages');
    assert.equal(body.model, 'claude-sonnet-5-5');
    assert.deepEqual(body.output_config, { effort: 'low' }, 'le SDK 0.30.1 transmet output_config');
    assert.equal('temperature' in body, false);
  }
  assert.equal(recus[1].body.stream, true);
});
