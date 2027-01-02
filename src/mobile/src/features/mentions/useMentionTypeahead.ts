import { useState, useEffect, useRef } from "react";
import { useAuth } from "@core/providers/AuthContext";
import { searchApi } from "@features/search/searchApi";
import { SearchResultType } from "@uniffy/proto/search/v1/search_pb";
import { useTaskKeyLookup } from "@features/projects/useTaskKeyLookup";
import { searchResultToPlain, withNamedTask } from "@features/search/searchSerializer";
import type { SerializedSearchResult } from "@features/search/searchSerializer";
import { useOffline } from "@shared/hooks/useOffline";
import { BLANK } from "@shared/mentions/shownText";

const DEBOUNCE_MS = 200;
// People-first, matching the web chat popup: users, agents, and teams
// (a team mention notifies its members) sit above content unconditionally,
// and the people query matches names only so a shared email domain does
// not pull in the whole org.
const PEOPLE_TYPES = [SearchResultType.USER, SearchResultType.AGENT, SearchResultType.TEAM];
const PEOPLE_LIMIT = 6;
const CONTENT_LIMIT = 6;
const RELEVANT_LIMIT = 20;

/** "people" puts them above all content, "relevance" keeps the order of the search. */
export type SuggestionOrder = "people" | "relevance";

export type MentionToken = { query: string; start: number; end: number };

// The name of a mention that is already in the text is no word to search for.
const WORD_END = new RegExp(`[\\s${BLANK}]`);

/** Active `@token` the cursor sits in: `@` at start or after whitespace, no spaces inside.
 *  `query` is the text typed so far (up to the caret); `end` runs to the end of
 *  the word, so replacing `start..end` never strands a tail after a mid-token pick. */
export function findMentionToken(text: string, cursor: number): MentionToken | null {
  const caret = Math.max(0, Math.min(cursor, text.length));
  const before = text.slice(0, caret);
  const atIndex = before.lastIndexOf("@");
  if (atIndex === -1) return null;
  if (atIndex > 0 && !/\s/.test(before[atIndex - 1])) return null;
  const query = before.slice(atIndex + 1);
  if (WORD_END.test(query)) return null;
  let end = caret;
  while (end < text.length && !WORD_END.test(text[end])) end += 1;
  return { query, start: atIndex, end };
}

export function useMentionTypeahead(
  text: string,
  cursor: number,
  order: SuggestionOrder,
  staticEntries?: SerializedSearchResult[],
) {
  const { organizationId } = useAuth();
  const findByKey = useTaskKeyLookup();
  const offline = useOffline();
  const [results, setResults] = useState<SerializedSearchResult[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const token = findMentionToken(text, cursor);
  const tokenQuery = token ? token.query : null;

  // Broadcast rows are local and instant: they prefix-match the token (a bare
  // `@` shows them all) and sit above the search-backed suggestions.
  let staticMatches: SerializedSearchResult[] = [];
  if (tokenQuery !== null && staticEntries && staticEntries.length > 0) {
    const q = tokenQuery.toLowerCase().replace(/^@/, "");
    staticMatches = staticEntries.filter((entry) =>
      entry.title.toLowerCase().replace(/^@+/, "").startsWith(q),
    );
  }

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestSeq = useRef(0);

  // Debounced fetch: suggestions come from the search service, so they cannot be
  // derived in render. Clearing them as soon as the caret leaves the token is
  // what stops a dead overlay from lingering over the composer.
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);

    if (tokenQuery === null || !organizationId) {
      // eslint-disable-next-line react/react-compiler
      setResults([]);
      setIsLoading(false);
      setFailed(false);
      return;
    }

    setIsLoading(true);
    setFailed(false);
    const seq = ++requestSeq.current;
    if (offline) return;

    debounceRef.current = setTimeout(async () => {
      try {
        // A bare `@` lists people by recency (filter-only search); content
        // only joins once there is something to match it against.
        const hasWord = tokenQuery.trim() !== "";
        const byRelevance = order === "relevance" && hasWord;
        const peopleCall = byRelevance
          ? null
          : searchApi.search({
              organizationId,
              query: tokenQuery,
              typeFilters: PEOPLE_TYPES,
              nameMatchesOnly: true,
              limit: PEOPLE_LIMIT,
            });
        const contentCall = hasWord
          ? searchApi.search({
              organizationId,
              query: tokenQuery,
              limit: byRelevance ? RELEVANT_LIMIT : CONTENT_LIMIT,
            })
          : null;

        const [people, content, named] = await Promise.all([
          peopleCall,
          contentCall,
          findByKey(tokenQuery),
        ]);
        if (seq !== requestSeq.current) return;

        const peopleItems = (people?.items ?? []).map(searchResultToPlain);
        const peopleUrns = new Set(peopleItems.map((r) => r.urn));
        // People carry no navigation domain, so they must survive the
        // domain filter: the content query is what finds them by email,
        // job title, or username when the name-only query misses.
        const contentItems = (content?.items ?? [])
          .map(searchResultToPlain)
          .filter(
            (r) =>
              byRelevance ||
              (!peopleUrns.has(r.urn) && (r.domain !== null || PEOPLE_TYPES.includes(r.type))),
          );

        setResults([...peopleItems, ...withNamedTask(named, contentItems)]);
      } catch {
        if (seq !== requestSeq.current) return;
        setResults([]);
        setFailed(true);
      } finally {
        if (seq === requestSeq.current) setIsLoading(false);
      }
    }, DEBOUNCE_MS);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [tokenQuery, order, organizationId, offline, findByKey, attempt]);

  return {
    token,
    results: staticMatches.length > 0 ? [...staticMatches, ...results] : results,
    isLoading,
    failed,
    retry: () => setAttempt((count) => count + 1),
  };
}
