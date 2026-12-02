/// <reference types="astro/client" />

/**
 * Field Notes — maps public GitHub events, search results, and repos at build time.
 *
 * Event mapping (per the design handoff):
 * - PushEvent      → Push badge, latest commit message, up to 3 commits, compare link
 * - PullRequestEvent → Pull request badge, PR title, merged/opened summary, PR link
 * - ReleaseEvent   → Release badge, "v{tag} — {name}", first line of the body, release link
 * - New repos      → New repo badge, repo description, language, repo link (repos API,
 *   not CreateEvent: the events feed lags the repos API and misses repo creation)
 *
 * Notes on the public events API:
 * - PR payloads are slim (no title, html_url or stats), so each PR event is
 *   enriched with one fetch to the pull request itself.
 *
 * Set GITHUB_TOKEN to lift the 60 req/hr unauthenticated limit (CI provides one).
 * Private repos are excluded: the public events endpoint only returns public
 * activity, and the enrichment fetches drop any item that resolves to a
 * private repository.
 */

export type NoteKind = 'push' | 'pr' | 'release' | 'repo' | 'issue';

export interface FieldNote {
  kind: NoteKind;
  kindLabel: string;
  tone: 'slate' | 'sage' | 'gold' | 'outline';
  /** Sort key; rendered date is derived from it. */
  ts: string;
  date: string;
  repo: string;
  title: string;
  summary: string;
  commits: string[];
  url: string;
}

const KINDS: Record<NoteKind, { kindLabel: string; tone: FieldNote['tone'] }> = {
  push: { kindLabel: 'Push', tone: 'slate' },
  pr: { kindLabel: 'Pull request', tone: 'sage' },
  release: { kindLabel: 'Release', tone: 'gold' },
  repo: { kindLabel: 'New repo', tone: 'outline' },
  issue: { kindLabel: 'Issue', tone: 'outline' },
};

export const HOMEPAGE_NOTES = 8;
const PAGE_SIZE = 100;
const MAX_EVENT_PAGES = 3; // GitHub exposes up to 300 public events.
const EVENT_LOOKUP_CONCURRENCY = 10;
const ZERO_SHA = /^0+$/;

interface GhEvent {
  type: string;
  repo: { name: string };
  created_at: string;
  payload: {
    ref?: string;
    ref_type?: string;
    description?: string;
    size?: number;
    before?: string;
    head?: string;
    number?: number;
    action?: string;
    commits?: { message: string }[];
    pull_request?: { url: string; number: number } | null;
    release?: {
      tag_name: string;
      name: string | null;
      body: string | null;
      html_url: string;
    } | null;
  };
}

interface FullPr {
  title: string;
  html_url: string;
  merged: boolean;
  additions?: number;
  deletions?: number;
  changed_files?: number;
  base?: { repo?: { private?: boolean } };
}

function apiHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'carolinebrewer.io-site',
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  return headers;
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { headers: apiHeaders() });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function formatDate(iso: string): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(iso));
}

function firstLine(text: string | null | undefined): string {
  return (text ?? '').split('\n')[0].trim();
}

/** A mapped event, plus the async work needed to finish it (PR / repo lookups). */
interface Candidate {
  date: string;
  repo: string;
  build: () => Promise<FieldNote | null>;
}

function mapEvent(event: GhEvent, fetchDetail: typeof fetchJson): Candidate | null {
  const base = {
    ts: event.created_at,
    date: formatDate(event.created_at),
    repo: event.repo.name,
  };

  switch (event.type) {
    case 'PushEvent': {
      const payload = event.payload;
      const hasCommitData = (payload.commits ?? []).length > 0;
      if (!hasCommitData && !payload.head) return null;
      return {
        ...base,
        build: async () => {
          const branch = (payload.ref ?? '').replace('refs/heads/', '') || 'main';
          let count = payload.size ?? payload.commits?.length ?? 0;
          let messages = (payload.commits ?? []).map((c) => firstLine(c.message));

          // Some public push events omit size/commits — resolve via the API.
          if (messages.length === 0 && payload.head) {
            if (payload.before && !ZERO_SHA.test(payload.before)) {
              const cmp = await fetchDetail<{
                total_commits: number;
                commits: { commit: { message: string } }[];
              }>(
                `https://api.github.com/repos/${event.repo.name}/compare/${payload.before}...${payload.head}`,
              );
              if (cmp) {
                count = cmp.total_commits;
                messages = cmp.commits.map((c) => firstLine(c.commit.message));
              }
            } else {
              const commit = await fetchDetail<{ commit: { message: string } }>(
                `https://api.github.com/repos/${event.repo.name}/commits/${payload.head}`,
              );
              if (commit) {
                count = 1;
                messages = [firstLine(commit.commit.message)];
              }
            }
          }
          if (messages.length === 0) return null;

          const url =
            payload.before && payload.head && !ZERO_SHA.test(payload.before)
              ? `https://github.com/${event.repo.name}/compare/${payload.before}...${payload.head}`
              : `https://github.com/${event.repo.name}/commit/${payload.head ?? ''}`;
          return {
            ...base,
            ...KINDS.push,
            kind: 'push',
            title: messages[messages.length - 1],
            summary: `Pushed ${count} commit${count === 1 ? '' : 's'} to ${branch}`,
            commits: messages.slice(-3),
            url,
          };
        },
      };
    }

    case 'PullRequestEvent': {
      const prRef = event.payload.pull_request;
      const number = prRef?.number ?? event.payload.number;
      if (!number) return null;
      const apiUrl =
        prRef?.url ?? `https://api.github.com/repos/${event.repo.name}/pulls/${number}`;
      return {
        ...base,
        build: async () => {
          const pr = await fetchDetail<FullPr>(apiUrl);
          if (!pr) return null;
          // Private repos never appear in the public events feed, but guard the
          // enrichment fetches too — a token with broader read scope must not
          // surface private activity.
          if (pr.base?.repo?.private) return null;
          // Closed without merging is noise; merged and opened both make the feed.
          if (event.payload.action === 'closed' && !pr.merged) return null;
          const merged = pr.merged;
          return {
            ...base,
            ...KINDS.pr,
            kind: 'pr',
            title: pr.title,
            summary: merged
              ? `Merged · +${pr.additions ?? 0} −${pr.deletions ?? 0} across ${pr.changed_files ?? 0} files`
              : `Opened · contribution to ${event.repo.name.split('/')[1] ?? event.repo.name}`,
            commits: [],
            url: pr.html_url,
          };
        },
      };
    }

    case 'ReleaseEvent': {
      const release = event.payload.release;
      if (!release) return null;
      return {
        ...base,
        build: async () => {
          const version = release.tag_name.startsWith('v')
            ? release.tag_name
            : `v${release.tag_name}`;
          const name = release.name && release.name !== release.tag_name ? release.name : null;
          return {
            ...base,
            ...KINDS.release,
            kind: 'release',
            title: name ? `${version} — ${name}` : version,
            summary: firstLine(release.body) || `Released ${version}`,
            commits: [],
            url: release.html_url,
          };
        },
      };
    }

    default:
      return null;
  }
}

async function fetchEventNotes(user: string): Promise<FieldNote[]> {
  const candidates: Candidate[] = [];
  // shortcut: reserve 10 of the anonymous 60 requests for source pages; use a token for more detail lookups.
  const lookupLimit = apiHeaders().Authorization ? Infinity : 50;
  let lookups = 0;
  const fetchDetail = async <T>(url: string): Promise<T | null> => {
    if (lookups++ >= lookupLimit) return null;
    return fetchJson<T>(url);
  };

  try {
    for (let page = 1; page <= MAX_EVENT_PAGES; page++) {
      const events = await fetchJson<GhEvent[]>(
        `https://api.github.com/users/${user}/events/public?per_page=${PAGE_SIZE}&page=${page}`,
      );
      if (!events) break;
      for (const event of events) {
        const candidate = mapEvent(event, fetchDetail);
        if (candidate) candidates.push(candidate);
      }
      if (events.length < PAGE_SIZE) break;
    }
  } catch {
    // Network or rate-limit failure — the page renders its empty state.
    return [];
  }

  const notes: FieldNote[] = [];
  for (let start = 0; start < candidates.length; start += EVENT_LOOKUP_CONCURRENCY) {
    const batch = candidates.slice(start, start + EVENT_LOOKUP_CONCURRENCY);
    for (const note of await Promise.all(batch.map((candidate) => candidate.build()))) {
      if (note) notes.push(note);
    }
  }
  return notes;
}

/**
 * New repos come from the repos API instead of CreateEvent: the events feed
 * lags it by hours and sometimes never publishes a repo's own creation.
 */
async function fetchRepoNotes(user: string): Promise<FieldNote[]> {
  const repos = await fetchPages((page) => fetchJson<{
    name: string;
    description: string | null;
    language: string | null;
    created_at: string;
    private: boolean;
  }[]>(`https://api.github.com/users/${user}/repos?type=owner&per_page=${PAGE_SIZE}&page=${page}`));

  return repos
    .filter((repo) => repo.private === false)
    .map((repo) => ({
      ...KINDS.repo,
      kind: 'repo' as const,
      ts: repo.created_at,
      date: formatDate(repo.created_at),
      repo: `${user}/${repo.name}`,
      title: repo.description || repo.name,
      summary: repo.language
        ? `Created a new repository · ${repo.language}`
        : 'Created a new repository',
      commits: [],
      url: `https://github.com/${user}/${repo.name}`,
    }));
}

async function fetchPages<T>(fetchPage: (page: number) => Promise<T[] | null>, maxPages = Infinity): Promise<T[]> {
  const items: T[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const batch = await fetchPage(page);
    if (!batch) return [];
    items.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return items;
}

interface SearchItem {
  title: string;
  html_url: string;
  repository_url: string;
  created_at: string;
  state: 'open' | 'closed';
  pull_request?: { merged_at: string | null };
}

async function fetchSearchNotes(user: string, kind: 'pr' | 'issue'): Promise<FieldNote[]> {
  const query = encodeURIComponent(`author:${user} is:public is:${kind}`);
  // shortcut: Search exposes 1,000 results per query; partition by date if the account reaches that cap.
  const items = await fetchPages(async (page) => {
    const result = await fetchJson<{ items: SearchItem[]; incomplete_results: boolean }>(
      `https://api.github.com/search/issues?q=${query}&sort=created&order=desc&per_page=${PAGE_SIZE}&page=${page}`,
    );
    return result && !result.incomplete_results ? result.items : null;
  }, 10);

  return items.map((item) => {
    const repo = item.repository_url.replace('https://api.github.com/repos/', '');
    const merged = item.pull_request?.merged_at;
    const ts = merged || item.created_at;
    const state = merged ? 'Merged' : item.state === 'closed' && kind === 'pr' ? 'Closed' : 'Opened';
    return {
      ...KINDS[kind],
      kind,
      ts,
      date: formatDate(ts),
      repo,
      title: item.title,
      summary: `${state} · ${repo.split('/')[1] ?? repo}`,
      commits: [],
      url: item.html_url,
    };
  });
}

const notesByUser = new Map<string, Promise<FieldNote[]>>();

export function fetchFieldNotes(user: string): Promise<FieldNote[]> {
  if (import.meta.env?.DEV) return loadFieldNotes(user);
  let notes = notesByUser.get(user);
  if (!notes) {
    notes = loadFieldNotes(user);
    notesByUser.set(user, notes);
  }
  return notes;
}

async function loadFieldNotes(user: string): Promise<FieldNote[]> {
  const [events, repos, prs, issues] = await Promise.all([
    fetchEventNotes(user), fetchRepoNotes(user), fetchSearchNotes(user, 'pr'), fetchSearchNotes(user, 'issue'),
  ]);
  const seen = new Set<string>();
  // Prefer enriched event cards when the same PR also appears in search.
  return [...events, ...repos, ...prs, ...issues]
    .filter((note) => {
      if (seen.has(note.url)) return false;
      seen.add(note.url);
      return true;
    })
    .sort((a, b) => b.ts.localeCompare(a.ts) || a.url.localeCompare(b.url));
}
