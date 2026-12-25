/** AI keys: requests are spread over the keys, a busy key rests, Mistral backs Gemini up, and no key ever shows in an error. */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateText, resetAiKeyState } from '../src/server/ai';

const ok = (text: string) => new Response(JSON.stringify({ choices: [{ message: { content: text } }], candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
const fail = (status: number) => new Response(JSON.stringify({ error: { message: 'nope' } }), { status });
/** A fake network: records which key each call used; `rules` decides the answer per key. */
function net(rules: (key: string, url: string) => Response) {
  const calls: string[] = [];
  const f = (async (url: string, init: any) => {
    const key = init.headers['x-goog-api-key'] ?? String(init.headers.Authorization).replace('Bearer ', '');
    calls.push(key);
    return rules(key, url);
  }) as unknown as typeof fetch;
  return { f, calls };
}

beforeEach(() => { resetAiKeyState(); process.env.GEMINI_API_KEY = ''; process.env.MISTRAL_API_KEY = ''; });

test('requests are spread over the keys: each one starts at the next key', async () => {
  process.env.MISTRAL_API_KEY = 'm1, m2, m3';
  const n = net(() => ok('hi'));
  for (let i = 0; i < 4; i++) await generateText('s', 'i', n.f);
  assert.deepEqual(n.calls, ['m1', 'm2', 'm3', 'm1']);
});

test('requests running at the same time use different keys', async () => {
  process.env.MISTRAL_API_KEY = 'm1,m2,m3';
  const n = net(() => ok('hi'));
  await Promise.all([1, 2, 3].map(() => generateText('s', 'i', n.f)));
  assert.deepEqual([...n.calls].sort(), ['m1', 'm2', 'm3']);
});

test('Gemini is tried first; when it is overloaded Mistral answers, and the busy Gemini key rests', async () => {
  process.env.GEMINI_API_KEY = 'g1'; process.env.MISTRAL_API_KEY = 'm1,m2';
  const n = net((key) => (key.startsWith('g') ? fail(503) : ok('from mistral')));
  assert.equal((await generateText('s', 'i', n.f)).text, 'from mistral');
  assert.deepEqual(n.calls, ['g1', 'm1']);
  await generateText('s', 'i', n.f);
  assert.deepEqual(n.calls, ['g1', 'm1', 'm2'], 'the busy Gemini key rests, so the next request goes straight to Mistral');
});

test('a rate-limited Mistral key rests: the next request skips it, and all keys are still tried when everything is busy', async () => {
  process.env.MISTRAL_API_KEY = 'm1,m2';
  const bad = new Set(['m1']);
  const n = net((key) => (bad.has(key) ? fail(429) : ok('ok')));
  await generateText('s', 'i', n.f);                 // m1 -> 429 -> m2
  assert.deepEqual(n.calls, ['m1', 'm2']);
  n.calls.length = 0;
  await generateText('s', 'i', n.f);                 // turn is m2 anyway
  await generateText('s', 'i', n.f);                 // turn is m1 but it rests: m2 first
  assert.deepEqual(n.calls, ['m2', 'm2']);
  bad.add('m2');
  n.calls.length = 0;
  await assert.rejects(generateText('s', 'i', n.f), /could not be generated/);
  assert.deepEqual([...n.calls].sort(), ['m1', 'm2'], 'resting keys are still a last resort');
});

test('an error never contains a key, and a missing key says so', async () => {
  process.env.MISTRAL_API_KEY = 'secret-key-one,secret-key-two';
  const n = net(() => fail(500));
  await assert.rejects(generateText('s', 'i', n.f), (e: any) => !/secret-key/.test(String(e.message)) && /Mistral key 1/.test(e.message));
  process.env.MISTRAL_API_KEY = '';
  await assert.rejects(generateText('s', 'i', n.f), /No AI key is set/);
});
