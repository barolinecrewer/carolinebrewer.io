import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = (url) => readFileSync(`dist${url.replace(/\/$/, '')}/index.html`, 'utf8');
const cards = (html) => [...html.matchAll(/class="note-link" href="([^"]+)"/g)].map((match) => match[1]);
const link = (html, rel) => html.match(new RegExp(`rel="${rel}" href="([^"]+)"`))?.[1];
const home = page('/');
const homeCards = cards(home);
assert.match(home, /data-feed-prev/);
assert.match(home, /data-feed-next/);
assert.match(home, /<nav class="feed-nav feed-pagination"[^>]*hidden/);
assert.match(home, /<noscript>[\s\S]*href=\"\/contributions\/\"[\s\S]*<\/noscript>/);
assert.match(home, /data-feed-status[^>]*aria-live="polite"|aria-live="polite"[^>]*data-feed-status/);
assert.equal((home.match(/data-feed-page="\d+"/g) ?? []).length, Math.ceil(homeCards.length / 8));

const cutoff = Date.now() - 90 * 86_400_000;
const notes = new Set();
let previous;
let olderOnLaterPage = false;
let pages = 0;
for (let url = '/contributions'; url; url = link(page(url), 'next')) {
  const html = page(url);
  const next = link(html, 'next');
  const items = cards(html);
  assert.equal(link(html, 'prev'), previous, `Broken back link on ${url}`);
  assert.match(html, /<h1 class="feed-title">Field Notes<\/h1>/);
  assert.doesNotMatch(html, /<script\b/);
  assert.ok(items.length > 0 && items.length <= 12);
  if (next) assert.equal(items.length, 12);
  if (!previous) assert.deepEqual(homeCards.slice(0, 8), items.slice(0, 8));
  for (const item of items) {
    assert.ok(!notes.has(item), `Duplicate card: ${item}`);
    notes.add(item);
  }
  if (previous) {
    olderOnLaterPage ||= [...html.matchAll(/class="note-date">([^<]+)</g)]
      .some((match) => Date.parse(`${match[1]} UTC`) < cutoff);
  }
  previous = url;
  pages++;
}
assert.ok(olderOnLaterPage, 'No Field Notes older than 90 days on later pages');
assert.deepEqual([...new Set(homeCards)], [...notes]);
console.log(`Verified ${notes.size} unique Field Notes across ${pages} static archive pages.`);
