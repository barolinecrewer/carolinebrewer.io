import { expect, test } from 'bun:test';
import { fetchFieldNotes } from './github.ts';

test('keeps releases after a full events page without exceeding the anonymous request budget', async () => {
  const fetchLive = globalThis.fetch;
  const token = process.env.GITHUB_TOKEN;
  delete process.env.GITHUB_TOKEN;
  const repo = { name: 'fixture/project' };
  const created_at = '2026-11-01T00:00:00Z';
  const releaseUrl = 'https://github.com/fixture/project/releases/tag/v1';
  let requests = 0;

  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    requests++;
    if (url.pathname.endsWith('/events/public')) {
      if (url.searchParams.get('page') === '1') {
        return Response.json(Array.from({ length: Number(url.searchParams.get('per_page')) }, (_, index) => ({
          type: 'PushEvent', repo, created_at, payload: { head: `commit-${index}` },
        })));
      }
      if (url.searchParams.get('page') === '2') {
        return Response.json([{
          type: 'ReleaseEvent', repo, created_at,
          payload: { release: { tag_name: 'v1', name: null, body: null, html_url: releaseUrl } },
        }]);
      }
      return Response.json([]);
    }
    if (url.pathname.includes('/commits/')) return Response.json({ commit: { message: 'A push' } });
    if (url.pathname === '/search/issues') return Response.json({ items: [], incomplete_results: false });
    return Response.json([]);
  };

  try {
    const notes = await fetchFieldNotes('fixture');
    expect(notes.find((note) => note.url === releaseUrl)?.kind).toBe('release');
    expect(notes.some((note) => note.kind === 'push')).toBe(true);
    expect(requests).toBeLessThanOrEqual(60);
  } finally {
    globalThis.fetch = fetchLive;
    if (token !== undefined) process.env.GITHUB_TOKEN = token;
  }
});
