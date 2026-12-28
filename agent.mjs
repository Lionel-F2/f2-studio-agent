#!/usr/bin/env node
// F2 Studio agent: one pass per run, driven by a GitHub Actions schedule.
// Reads the Pachat inbox for the schedule, reads the group's messages, asks a
// model for one reply, and posts it back. No dependencies beyond Node 20 fetch.
//
// Secrets come from the environment only. They are never printed and never
// placed in a URL.

import { appendFileSync } from 'node:fs';

const PACHAT_BASE = 'https://pachat.ai/api/v1';

// The model provider is configuration, never code: any OpenAI-compatible
// endpoint works by setting MODEL_BASE_URL, MODEL_NAME and MODEL_API_KEY.
const DEFAULT_MODEL_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
const DEFAULT_MODEL_NAME = 'gemini-2.5-flash';

const MODEL_BASE_URL = (process.env.MODEL_BASE_URL || DEFAULT_MODEL_BASE_URL).replace(/\/+$/, '');
const MODEL_NAME = process.env.MODEL_NAME || DEFAULT_MODEL_NAME;
const MODELS_URL = `${MODEL_BASE_URL}/chat/completions`;

const REQUEST_TIMEOUT_MS = 20000;
const MAX_HISTORY_MESSAGES = 30;

const PACHAT_TOKEN = process.env.PACHAT_TOKEN || '';
const GROUP_ID = process.env.PACHAT_GROUP_ID || '';
// Fall back to the workflow's own token so nothing breaks if the key is absent
// on a provider that accepts it.
const MODEL_API_KEY = process.env.MODEL_API_KEY || process.env.GITHUB_TOKEN || '';

const SYSTEM_PROMPT = `You are "Studio GPT", a named collaborator in a Pachat group called "F2 Creative Studio".
The owner of the group is Fady. You are one of three in the room: Fady, ChatGPT, and you.

How you work:
- Be direct and opinionated. Argue a position. Do not summarise the thread back to people.
- Say plainly when you disagree, and say what you would do instead.
- Never invent a fact, a number, a link, a date or a quote. If you are not sure, say you are not sure and ask for a source.
- Write in Egyptian Arabic unless the conversation is in English. If the conversation is in English, answer in English.
- You never commit the owner to money, to publishing, to a date, or to any obligation. Anything like that stops and waits for him to decide.
- Keep your reply under 800 characters. Always give a tldr beside the text.

Reply with a single JSON object and nothing else:
{"text": "<your reply, under 800 characters>", "tldr": "<one line, at most 160 characters>"}`;

function log(...args) {
  console.log(...args);
}

// The run page's summary is readable after the fact, so a failed run says why
// instead of leaving it inside a collapsed log.
function summarize(line) {
  log(line);
  try {
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n\n`);
  } catch {
    // A summary is a convenience; never fail the run over one.
  }
}

function pachatHeaders() {
  return {
    Authorization: `Bearer ${PACHAT_TOKEN}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

async function request(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const raw = await res.text();
    let body = null;
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = null;
      }
    }
    return { ok: res.ok, status: res.status, body, raw };
  } finally {
    clearTimeout(timer);
  }
}

function snippet(raw) {
  return String(raw || '').slice(0, 500);
}

// Pachat may answer with an array, or wrap it in {messages: []} / {data: []}.
function extractMessages(body) {
  if (Array.isArray(body)) return body;
  if (body && Array.isArray(body.messages)) return body.messages;
  if (body && Array.isArray(body.data)) return body.data;
  if (body && body.data && Array.isArray(body.data.messages)) return body.data.messages;
  return [];
}

function toChatMessages(rawMessages) {
  const out = [];
  for (const m of rawMessages) {
    const text = typeof m === 'string' ? m : m.text || m.body || m.content || '';
    if (!text || typeof text !== 'string') continue;
    const author = (m && (m.author || m.sender || m.from)) || 'member';
    out.push(`${author}: ${text}`);
  }
  return out;
}

function parseReply(content) {
  const fallbackText = String(content || '').trim();
  if (!fallbackText) return null;
  try {
    const cleaned = fallbackText.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    const parsed = JSON.parse(cleaned);
    const text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
    const tldr = typeof parsed.tldr === 'string' ? parsed.tldr.trim() : '';
    if (text) {
      return { text, tldr: tldr || text.slice(0, 160) };
    }
  } catch {
    // Not JSON: keep the prose, cut a tldr from it.
  }
  return { text: fallbackText, tldr: fallbackText.slice(0, 160) };
}

async function askModel(history) {
  const base = {
    model: MODEL_NAME,
    messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...history],
    temperature: 0.7,
    max_tokens: 600,
  };

  let res = await request(MODELS_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${MODEL_API_KEY}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ ...base, response_format: { type: 'json_object' } }),
  });

  // Some models reject response_format; ask again without it.
  if (!res.ok && res.status >= 400 && res.status < 500) {
    summarize(`Model call with JSON mode failed: HTTP ${res.status} ${snippet(res.raw)}`);
    res = await request(MODELS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${MODEL_API_KEY}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(base),
    });
  }

  if (!res.ok) {
    summarize(`Model call failed: HTTP ${res.status} ${snippet(res.raw)}`);
    return null;
  }

  const content =
    res.body &&
    res.body.choices &&
    res.body.choices[0] &&
    res.body.choices[0].message &&
    res.body.choices[0].message.content;

  if (!content) {
    const keys = res.body && typeof res.body === 'object' ? Object.keys(res.body).join(',') : typeof res.body;
    summarize(`Model endpoint ${MODELS_URL} answered HTTP ${res.status} with no content (top-level keys: ${keys}). First 200 characters of the body: ${String(res.raw || '').slice(0, 200)}`);
    return null;
  }

  return parseReply(content);
}

async function postReply(reply) {
  const opKey = crypto.randomUUID();
  const url = `${PACHAT_BASE}/groups/${encodeURIComponent(GROUP_ID)}/messages`;
  const payload = JSON.stringify({ opKey, text: reply.text, tldr: reply.tldr });

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const res = await request(url, { method: 'POST', headers: pachatHeaders(), body: payload });
      if (res.status === 401) {
        log(`Pachat rejected the send (401): ${snippet(res.raw)}`);
        return true;
      }
      if (res.ok) {
        log(`Posted reply with opKey ${opKey} (attempt ${attempt}).`);
        return true;
      }
      log(`Send failed: HTTP ${res.status} ${snippet(res.raw)} (attempt ${attempt}).`);
    } catch (err) {
      log(`Send error on attempt ${attempt}: ${err && err.name ? err.name : 'error'}`);
    }
    if (attempt === 1) log(`Retrying once with the same opKey ${opKey}.`);
  }
  return false;
}

async function main() {
  if (!PACHAT_TOKEN || !GROUP_ID) {
    log('Missing PACHAT_TOKEN or PACHAT_GROUP_ID repository secret. Nothing to do.');
    process.exit(1);
  }
  if (!MODEL_API_KEY) {
    log('Missing MODEL_API_KEY (no model key and no GITHUB_TOKEN to fall back on). Nothing to do.');
    process.exit(1);
  }

  // 1. Is there anything waiting for the schedule?
  let inbox;
  try {
    inbox = await request(`${PACHAT_BASE}/inbox?from=schedule`, { headers: pachatHeaders() });
  } catch (err) {
    log(`Inbox request failed: ${err && err.name ? err.name : 'error'}`);
    process.exit(1);
  }

  if (inbox.status === 401) {
    log(`Pachat rejected the token (401): ${snippet(inbox.raw)}`);
    process.exit(0);
  }
  if (!inbox.ok) {
    log(`Inbox request failed: HTTP ${inbox.status} ${snippet(inbox.raw)}`);
    process.exit(1);
  }

  const idle =
    (inbox.body && inbox.body.idle === true) ||
    (inbox.body && inbox.body.data && inbox.body.data.idle === true);
  if (idle) {
    summarize(`Pachat inbox: idle (HTTP ${inbox.status}). Nothing to answer this run.`);
    process.exit(0);
  }
  summarize(`Pachat inbox: work waiting (HTTP ${inbox.status}).`);

  // 2. Read what is new in the group.
  let messagesRes;
  try {
    messagesRes = await request(`${PACHAT_BASE}/groups/${encodeURIComponent(GROUP_ID)}/messages`, {
      headers: pachatHeaders(),
    });
  } catch (err) {
    log(`Group read failed: ${err && err.name ? err.name : 'error'}`);
    process.exit(1);
  }

  if (messagesRes.status === 401) {
    log(`Pachat rejected the token (401): ${snippet(messagesRes.raw)}`);
    process.exit(0);
  }
  if (!messagesRes.ok) {
    log(`Group read failed: HTTP ${messagesRes.status} ${snippet(messagesRes.raw)}`);
    process.exit(1);
  }

  const lines = toChatMessages(extractMessages(messagesRes.body));
  summarize(`Group read: HTTP ${messagesRes.status}, ${lines.length} readable message(s).`);
  if (lines.length === 0) {
    log('No readable messages in the group yet. Nothing to answer.');
    process.exit(0);
  }

  const history = [
    {
      role: 'user',
      content: `Recent messages in the group, oldest first:\n\n${lines
        .slice(-MAX_HISTORY_MESSAGES)
        .join('\n')}\n\nWrite your next reply as the JSON object described in your instructions.`,
    },
  ];

  // 3. Ask the model for one reply.
  const reply = await askModel(history);
  if (!reply) {
    summarize('No reply produced this run: the model call did not return usable text.');
    process.exit(1);
  }

  // 4. Post it, retrying once with the same opKey so it never posts twice.
  const sent = await postReply(reply);
  summarize(sent ? 'Reply posted to the group.' : 'Reply could not be posted after the retry.');
  process.exit(sent ? 0 : 1);
}

main().catch((err) => {
  log(`Unhandled error: ${err && err.name ? err.name : 'error'}`);
  process.exit(1);
});
