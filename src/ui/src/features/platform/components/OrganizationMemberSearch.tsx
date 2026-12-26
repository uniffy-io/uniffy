import { useEffect, useState } from "react";
import { SubjectSearchInput, SubjectSearchResults, type Subject } from "@/components/subject";
import { friendlyErrorMessage } from "@/config";
import { platformUsersApi } from "@/features/platform/api/systemDirectoryApi";
import {
  isActiveMember,
  subjectFromPlatformUser,
  type TransferTarget,
} from "@/features/platform/utils/ownershipTransfer";

const MIN_QUERY_LENGTH = 2;
const RESULT_LIMIT = 10;
const SEARCH_DEBOUNCE_MS = 300;

interface SearchAnswer {
  term: string;
  people: Subject[];
  error: string | null;
}

interface OrganizationMemberSearchProps {
  organization: TransferTarget;
  inputId: string;
  /** People who cannot be picked: the current owners and the operator. */
  excludeIds: string[];
  onPick: (person: Subject) => void;
  disabled?: boolean;
}

/**
 * Finds a member of an organization the operator does not belong to. An operator cannot list a
 * tenant's members, so this searches every account and checks the membership of the one picked.
 */
export function OrganizationMemberSearch({
  organization,
  inputId,
  excludeIds,
  onPick,
  disabled = false,
}: OrganizationMemberSearchProps) {
  const [query, setQuery] = useState("");
  const [answer, setAnswer] = useState<SearchAnswer | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const term = query.trim();
  const searchable = term.length >= MIN_QUERY_LENGTH;

  useEffect(() => {
    if (!searchable) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      platformUsersApi.list({ page: 0, pageSize: RESULT_LIMIT, search: term }).then(
        (response) => {
          if (cancelled) return;
          setAnswer({ term, people: response.users.map(subjectFromPlatformUser), error: null });
        },
        (error: unknown) => {
          if (cancelled) return;
          const message = friendlyErrorMessage(error instanceof Error ? error.message : "");
          setAnswer({ term, people: [], error: message || "Could not search. Try again." });
        },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchable, term]);

  const pick = async (person: Subject) => {
    if (checkingId) return;
    setCheckingId(person.id);
    setRefusal(null);
    try {
      const { user } = await platformUsersApi.get({ userId: person.id });
      if (user && isActiveMember(user, organization.id)) {
        onPick(person);
        return;
      }
      setRefusal(`${person.name} is not an active member of ${organization.name}.`);
    } catch (error) {
      const message = friendlyErrorMessage(error instanceof Error ? error.message : "");
      setRefusal(message || "Could not check the membership. Try again.");
    }
    setCheckingId(null);
  };

  const current = searchable && answer?.term === term ? answer : null;
  const people = current?.people.filter((person) => !excludeIds.includes(person.id)) ?? [];

  return (
    <div className="space-y-2" data-testid="organization-member-search">
      <SubjectSearchInput
        id={inputId}
        value={query}
        onChange={(next) => {
          setQuery(next);
          setRefusal(null);
        }}
        placeholder="Search by name or email..."
        disabled={disabled}
      />
      <p className="text-xs text-muted-foreground">
        The search covers every account. Only an active member of {organization.name} can become its
        owner, and you cannot pick yourself.
      </p>
      {searchable && !current?.error && (
        <SubjectSearchResults
          results={people}
          loading={!current}
          query={term}
          onSelect={(person) => void pick(person)}
          actionLabel="Pick"
          busyId={checkingId}
          className="max-h-48 overflow-y-auto"
        />
      )}
      {(refusal ?? current?.error) && (
        <p className="text-sm text-destructive" role="alert">
          {refusal ?? current?.error}
        </p>
      )}
    </div>
  );
}
