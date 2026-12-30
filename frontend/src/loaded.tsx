import { useState, type ReactElement, type ReactNode } from "react";
import { ApiError } from "./api/client";
import { Button, ErrorText, Loading } from "./components/ui";

/**
 * Of errors from refreshing what a page shows, the first that says it is gone or no longer
 * theirs (#1678). A passing fault, no answer or the server's own, says nothing: the page goes
 * on with what it had.
 */
export function goneOf(...errors: unknown[]): ApiError | null {
  return errors.find((e): e is ApiError => e instanceof ApiError && [401, 403, 404, 410].includes(e.status)) ?? null;
}

/** What a page needs didn't load: why, and a way to ask again (#1678). */
export function NeverLoaded({ query }: { query: { error: unknown; refetch: () => unknown } }) {
  return (
    <div className="flex flex-col items-start gap-3">
      <ErrorText error={query.error} />
      <Button variant="secondary" onClick={() => void query.refetch()}>
        Try again
      </Button>
    </div>
  );
}

type Query<T> = { data: T | undefined; dataUpdatedAt: number; error: unknown; isPending: boolean; refetch: () => unknown };

/**
 * What a page shows of a query, or what to show `instead`: the loader until it first comes, and
 * its error, with Try again, if it never does (#1689). A refresh that fails leaves what came
 * before, or what is being typed on the page would go. But once the answer is that it is gone, or
 * no longer theirs, it goes from the screen until it comes again: a passing fault after that
 * doesn't bring it back.
 *
 *     const loaded = useLoaded(quest);
 *     if (loaded.instead) return loaded.instead;
 *     const q = loaded.data;
 *
 * For a query that runs; one waiting on something (not enabled) would load for ever.
 */
export function useLoaded<T>(query: Query<T>, { compact }: { compact?: boolean } = {}): { data: T; instead: null } | { data: undefined; instead: ReactElement } {
  const { data, error, dataUpdatedAt: at } = query;
  // Of the answer it took away, so that another page's isn't taken for it.
  const [gone, setGone] = useState<{ error: Error; at: number } | null>(null);
  // With nothing shown there is nothing to take away.
  const said = data === undefined ? null : goneOf(error);
  const now = !error ? null : said ? (gone?.error === said && gone.at === at ? gone : { error: said, at }) : gone?.at === at ? gone : null;
  if (now !== gone) setGone(now);
  if (query.isPending) return { data: undefined, instead: <Loading compact={compact} /> };
  if (now || data === undefined) return { data: undefined, instead: <NeverLoaded query={{ error: now?.error ?? error, refetch: query.refetch }} /> };
  return { data, instead: null };
}

/**
 * The same for a part of a page (#1736): what a query found, once it has, by the rules of
 * `useLoaded`. So a screen never says there is nothing before it knows (#568):
 * `<Loaded query={list}>{(items) => (items.length ? … : <Empty>None yet.</Empty>)}</Loaded>`.
 */
export function Loaded<T>({ query, compact, children }: { query: Query<T>; compact?: boolean; children: (data: T) => ReactNode }) {
  const loaded = useLoaded(query, { compact });
  if (loaded.instead) return loaded.instead;
  return <>{children(loaded.data)}</>;
}
