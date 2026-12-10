/**
 * @created 2026-12-08
 * @description 核验并收敛服务端联网步骤及本地时间线快照
 * @author yunhungo
 */
import { z } from 'zod';

const maxSteps = 24;
const maxQueries = 8;
const maxSources = 32;
const kinds = z.enum(['search', 'open_page', 'find_in_page', 'read_link']);
const statuses = z.enum(['running', 'completed', 'failed']);
export const searchURLSchema = z.string().max(2048).regex(/^https?:\/\//i).pipe(z.url({ protocol: /^https?$/ }));
const query = z.string().trim().min(1).max(120);
const title = z.string().trim().min(1).max(200);
const siteName = z.string().trim().min(1).max(80);
const sourceSchema = z.object({ url: searchURLSchema, title: title.optional(), siteName: siteName.optional() });

export const searchActivityStepSchema = z.object({
  id: z.string().min(1).max(160),
  kind: kinds,
  status: statuses,
  queries: z.array(query).max(maxQueries).optional(),
  url: searchURLSchema.optional(),
  title: title.optional(),
  pattern: query.optional(),
  sources: z.array(sourceSchema).max(maxSources).optional(),
});
export const searchStepsSchema = z.array(searchActivityStepSchema).max(maxSteps).optional().catch(undefined);
export type SearchActivityStep = z.infer<typeof searchActivityStepSchema>;
export type SearchSource = z.infer<typeof sourceSchema>;
export type SearchActivityUpdate = Omit<SearchActivityStep, 'kind'> & { kind?: SearchActivityStep['kind'] };

const validatedSteps = new WeakMap<object, SearchActivityStep[] | undefined>();

// The SDK snapshots the metadata shell for text deltas but reuses its nested arrays.
export function validatedSearchSteps(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  if (validatedSteps.has(value)) return validatedSteps.get(value);
  const parsed = searchStepsSchema.parse(value);
  validatedSteps.set(value, parsed);
  if (parsed) validatedSteps.set(parsed, parsed);
  return parsed;
}

export function failPendingSearchSteps(steps: SearchActivityStep[] | undefined) {
  if (!steps?.some((step) => step.status === 'running')) return steps;
  return steps.map((step): SearchActivityStep => step.status === 'running' ? { ...step, status: 'failed' } : step);
}

export function hasSearchActivity(metadata: { searchRequested?: true; searchSteps?: SearchActivityStep[] } | undefined) {
  return metadata?.searchRequested === true || Boolean(metadata?.searchSteps?.length);
}

function shortText(value: unknown, limit: number) {
  if (typeof value === 'string') return value.trim().slice(0, limit) || undefined;
}

const rawSource = z.object({ url: searchURLSchema, title: z.unknown().optional(),
  site_name: z.unknown().optional(), siteName: z.unknown().optional() });

export function mergeSearchSources(sources: Iterable<SearchSource>, limit = maxSources) {
  const byURL = new Map<string, SearchSource>();
  for (const source of sources) {
    const previous = byURL.get(source.url);
    if (!previous && byURL.size >= limit) continue;
    byURL.set(source.url, { ...previous, ...source,
      title: source.title ?? previous?.title, siteName: source.siteName ?? previous?.siteName });
  }
  return [...byURL.values()];
}

function reportedSources(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  const sources = new Map<string, SearchSource>();
  for (const candidate of value) {
    const link = rawSource.safeParse(candidate).data;
    if (!link || sources.has(link.url)) continue;
    sources.set(link.url, { url: link.url, title: shortText(link.title, 200),
      siteName: shortText(link.site_name ?? link.siteName, 80) });
    if (sources.size === maxSources) break;
  }
  return sources.size ? [...sources.values()] : undefined;
}

const rawAction = z.object({
  type: z.string().optional().catch(undefined),
  query: z.unknown().optional(),
  queries: z.unknown().optional(),
  url: z.unknown().optional(),
  pattern: z.unknown().optional(),
  sources: z.unknown().optional(),
});
const rawDetails = rawAction.extend({ action: rawAction.nullish().catch(undefined) });

export function searchActivityUpdate(id: unknown, status: SearchActivityStep['status'], details: unknown,
  sources?: unknown, page?: unknown, fallbackKind?: SearchActivityStep['kind']): SearchActivityUpdate | undefined {
  const key = shortText(id, 160);
  if (!key) return;
  const parsed = rawDetails.safeParse(details).data;
  const action = parsed?.action ?? parsed;
  const actionType = action?.type === 'openPage' ? 'open_page' : action?.type === 'findInPage' ? 'find_in_page' : action?.type;
  const kind = fallbackKind === 'read_link' ? fallbackKind : kinds.safeParse(actionType).data ?? fallbackKind;
  const found = rawSource.safeParse(page).data;
  const url = found?.url ?? searchURLSchema.safeParse(action?.url).data;
  const pageTitle = shortText(found?.title, 200);
  const pattern = shortText(action?.pattern, 120);
  const queries = new Set<string>();
  const addQuery = (value: unknown) => {
    const text = shortText(value, 120);
    if (text) queries.add(text);
  };
  addQuery(action?.query);
  if (Array.isArray(action?.queries)) for (const candidate of action.queries) {
    if (queries.size === maxQueries) break;
    addQuery(candidate);
  }
  const links = reportedSources(sources ?? parsed?.sources ?? action?.sources);
  return { id: key, status, ...(kind && { kind }), ...(url && { url }), ...(pageTitle && { title: pageTitle }),
    ...(pattern && { pattern }), ...(queries.size && { queries: [...queries] }), ...(links && { sources: links }) };
}

export class SearchActivityBatch {
  constructor(readonly updates: SearchActivityUpdate[]) {}
}

export function createSearchActivity(initial?: SearchActivityStep[]) {
  let snapshot = validatedSearchSteps(initial) ?? [];
  let pending = snapshot.some((step) => step.status === 'running');
  return {
    get steps() { return snapshot; },
    apply(updates: readonly SearchActivityUpdate[]) {
      let next = snapshot;
      for (const update of updates) {
        const index = next.findIndex((step) => step.id === update.id);
        const previous = next[index];
        if (!previous && next.length >= maxSteps) continue;
        const status = update.status === 'running' && previous ? previous.status : update.status;
        const sources = update.sources && previous?.sources ? mergeSearchSources([...previous.sources, ...update.sources])
          : update.sources ?? previous?.sources;
        const step: SearchActivityStep = { ...previous, ...update, kind: update.kind ?? previous?.kind ?? 'search', status, sources };
        if (previous && JSON.stringify(previous) === JSON.stringify(step)) continue;
        if (next === snapshot) next = [...snapshot];
        if (index < 0) next.push(step);
        else next[index] = step;
      }
      if (next !== snapshot) {
        snapshot = next;
        pending = snapshot.some((step) => step.status === 'running');
      }
    },
    finish() {
      if (!pending) return;
      snapshot = failPendingSearchSteps(snapshot) ?? snapshot;
      pending = false;
    },
  };
}

export function searchHostname(url: string) {
  return new URL(url).hostname.replace(/^www\./i, '');
}
