import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = (url) => readFileSync(`dist${url.replace(/\/$/, '')}/index.html`, 'utf8');
const cards = (html) => [...html.matchAll(/class="note-link" href="([^"]+)"/g)].map((match) => match[1]);
const link = (html, rel) => html.match(new RegExp(`rel="${rel}" href="([^"]+)"`))?.[1];
const home = page('/');
assert.match(home, /href="\/contributions\/"/);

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
  if (!previous) assert.deepEqual(cards(home), items.slice(0, 8));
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
console.log(`Verified ${notes.size} unique Field Notes across ${pages} static archive pages.`);
