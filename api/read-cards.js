// Reads the cards in a photo. Runs on Vercel, so the API key never reaches the browser.
//
// Environment variables (Vercel: Project Settings > Environment Variables):
//   ANTHROPIC_API_KEY  key from the Claude Console
//   APP_CODE           access code typed once on the phone, at least 12 characters.
//                      Without it anyone who finds this address could spend money on the key.
import { createHash, timingSafeEqual } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';

export const config = { maxDuration: 90 };

// The cheapest current Claude model, about 0.1 cent a photo. If it misreads cards too often,
// 'claude-sonnet-5-6' and then 'claude-opus-5-6' cost more; nothing else has to change.
const MODEL = 'claude-haiku-5-5';
const MAX_IMAGE_CHARS = 4_000_000; // Vercel accepts request bodies up to 4.5 MB
const MAX_CARDS = 108;

// The same two-character codes as in index.html: colour, then value.
const CARDS = [...'rbgy'].flatMap(c => [...'0123456789SRD'].map(v => c + v)).concat('wW', 'wF');

const TOPS = ['top', 'right', 'bottom', 'left'];

const PROMPT = `This photo shows the UNO cards a player still holds at the end of a round. List every card, one entry per physical card, so that their points can be added up.

First decide which way the photo is turned and answer in "tops": the edge of the photo that the tops of the corner digits and symbols point to. "top" means the photo is the right way up, "bottom" that it is upside down, "left" or "right" that it lies on its side. Judge by the corner symbols of fanned cards, where usually only one corner shows. A whole card looks the same either way up, so it does not count. If the cards point in different directions, go by most of them. If you cannot tell, answer "top".

Each entry is a colour letter followed by a value character.
Colours: r red, b blue, g green, y yellow.
Values: 0-9 for number cards, S for Skip (a circle with a bar through it, unlike the digit 0, which has no bar), R for Reverse (two arrows), D for Draw Two (+2).
Wild cards have no colour: wW is Wild (black, with a small four-colour oval in the corner), wF is Wild Draw Four (black, with +4 in the corner).

Cards are often fanned out, overlapping, rotated or upside down. The small symbol in a card's corner is enough to identify it, and the same card can show symbols in two corners, so count cards and not symbols. Two identical cards are two entries. Tell 6 from 9 by the line, which always marks the bottom of the digit, even when the card is upside down.

Leave out cards that are face down and anything that is not an UNO card. If you can see that a card is there but cannot tell which one it is, do not guess: count it in "unreadable". If there are no UNO cards, return an empty list and 0.`;

const SCHEMA = {
  type: 'object',
  properties: {
    tops: { type: 'string', enum: TOPS, description: 'Edge of the photo that the tops of the corner symbols point to' },
    cards: { type: 'array', items: { type: 'string', enum: CARDS } },
    unreadable: { type: 'integer', description: 'Face-up cards that are visible but could not be identified' },
  },
  required: ['tops', 'cards', 'unreadable'],
  additionalProperties: false,
};

const fail = (status, error) => Response.json({ error }, { status });
const digest = text => createHash('sha256').update(text).digest();
const sameCode = (a, b) => timingSafeEqual(digest(a), digest(b));

export async function POST(request) {
  const code = process.env.APP_CODE;
  if (!process.env.ANTHROPIC_API_KEY || !code || code.length < 12) {
    console.error('Set ANTHROPIC_API_KEY and an APP_CODE of at least 12 characters');
    return fail(500, 'not_configured');
  }
  if (!sameCode(request.headers.get('x-app-code') || '', encodeURIComponent(code))) return fail(401, 'wrong_code');

  let image;
  try { ({ image } = await request.json()); } catch { return fail(400, 'bad_image'); }
  if (typeof image !== 'string' || !image.startsWith('/9j/') || image.length > MAX_IMAGE_CHARS) return fail(400, 'bad_image');

  try {
    const client = new Anthropic({ timeout: 40_000, maxRetries: 1 });
    const reply = await client.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: 'medium', format: jsonSchemaOutputFormat(SCHEMA) },
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
        { type: 'text', text: PROMPT },
      ] }],
    });
    console.log(`${MODEL}: ${reply.usage.input_tokens} tokens in, ${reply.usage.output_tokens} out`);
    const out = reply.parsed_output;
    if (reply.stop_reason !== 'end_turn' || !Array.isArray(out?.cards) || out.cards.length > MAX_CARDS || !out.cards.every(c => CARDS.includes(c))) {
      console.error('No usable answer:', reply.stop_reason);
      return fail(502, 'ai_failed');
    }
    return Response.json({ tops: TOPS.includes(out.tops) ? out.tops : 'top', cards: out.cards, unreadable: Math.max(0, Math.trunc(out.unreadable) || 0) });
  } catch (e) {
    console.error('Claude API:', e?.status, e?.type, e?.message);
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return fail(500, 'bad_key');
    if (e?.type === 'billing_error' || /credit balance/i.test(e?.message || '')) return fail(500, 'no_credit');
    if (e instanceof Anthropic.RateLimitError || e?.status === 529) return fail(503, 'busy');
    return fail(502, 'ai_failed');
  }
}
