import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { MagnifyingGlass, UserPlus } from "@phosphor-icons/react";
import { useAppSelector } from "@/app/hooks";
import { Input } from "@/components/ui/input";
import { PortalMenu } from "@/components/ui/portal-menu";
import { SubjectAvatar } from "@/components/subject/SubjectAvatar";
import { useSubjectSearch } from "@/components/subject/hooks/useSubjectSearch";
import { SUBJECT_TYPE, type Subject } from "@/components/subject/types";
import { AgentAvatar } from "@/features/agents/components/AgentAvatar";
import { selectAllAgents } from "@/features/agents/store/agentsSlice";
import { cn } from "@/shared/utils/cn";

const MAX_AGENT_MATCHES = 10;

interface AddMemberSearchProps {
  placeholder: string;
  subjectTypes: "all" | "users";
  excludeIds: string[];
  /** Rejects when the server refuses; the typed text then stays. */
  onAddSubject: (subject: Subject) => Promise<void>;
  /** Offers agents by name below the people. */
  onAddAgent?: (agentId: string) => Promise<void>;
  testId?: string;
}

interface Option {
  id: string;
  avatar: ReactNode;
  name: string;
  detail?: string;
  isAgent: boolean;
  add: () => Promise<void>;
}

/** Search field that adds members to a chat. The list stays open after a pick, to add several. */
export function AddMemberSearch({
  placeholder,
  subjectTypes,
  excludeIds,
  onAddSubject,
  onAddAgent,
  testId,
}: AddMemberSearchProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [adding, setAdding] = useState(false);
  const fieldRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const { results, loading, search } = useSubjectSearch({ subjectTypes, excludeIds });
  useEffect(() => {
    search(query);
  }, [query, search]);

  // Agents are not in the subject index; the backend rejects one that is already a member.
  const agents = useAppSelector(selectAllAgents);
  const agentMatches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!onAddAgent || !needle) return [];
    return Object.values(agents)
      .filter((agent) => agent.name.toLowerCase().includes(needle))
      .slice(0, MAX_AGENT_MATCHES);
  }, [agents, onAddAgent, query]);

  const options: Option[] = [
    ...results
      .filter((subject) => subjectTypes === "all" || subject.type === SUBJECT_TYPE.USER)
      .map((subject) => ({
        id: subject.id,
        avatar: <SubjectAvatar subject={subject} size="sm" />,
        name: subject.name,
        detail:
          subject.type === SUBJECT_TYPE.GROUP
            ? `Group${subject.memberCount ? ` (${subject.memberCount} members)` : ""}`
            : subject.email,
        isAgent: false,
        add: () => onAddSubject(subject),
      })),
    ...agentMatches.map((agent) => ({
      id: agent.id,
      avatar: (
        <AgentAvatar
          avatarKey={agent.avatarKey}
          avatarEmoji={agent.avatarEmoji}
          agentName={agent.name}
          size="sm"
        />
      ),
      name: agent.name,
      detail: "Agent",
      isAgent: true,
      add: async () => onAddAgent?.(agent.id),
    })),
  ];
  const highlighted = Math.min(active, options.length - 1);

  const add = async (option: Option) => {
    if (adding) return;
    setAdding(true);
    try {
      await option.add();
      setQuery("");
      setActive(0);
    } catch {
      // The rejected request already raised its toast.
    } finally {
      setAdding(false);
      inputRef.current?.focus();
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = Math.max(0, Math.min(options.length - 1, highlighted + step));
      setActive(next);
      document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" && open && options[highlighted]) {
      event.preventDefault();
      void add(options[highlighted]);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div ref={fieldRef} className="relative">
      <MagnifyingGlass
        size={14}
        className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && highlighted >= 0 ? `${listId}-${highlighted}` : undefined}
        aria-label={placeholder}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
          setOpen(true);
        }}
        onClick={() => setOpen(true)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        className="pl-8"
        data-testid={testId}
      />

      <PortalMenu
        open={open}
        onClose={() => setOpen(false)}
        triggerRef={fieldRef}
        align="left"
        matchTriggerWidth
        className="w-52 py-0"
      >
        <div id={listId} role="listbox" className="max-h-64 overflow-y-auto py-1">
          {options.length === 0 ? (
            <div className="px-4 py-6 text-center text-sm text-muted-foreground">
              {loading ? "Searching..." : "No results found"}
            </div>
          ) : (
            options.map((option, index) => (
              <button
                key={option.id}
                id={`${listId}-${index}`}
                type="button"
                role="option"
                aria-selected={index === highlighted}
                disabled={adding}
                // Keeps focus in the field for the next name.
                onMouseDown={(event) => event.preventDefault()}
                // Not on enter: rows scrolling under a still pointer must not take the highlight.
                onMouseMove={() => setActive(index)}
                onClick={() => void add(option)}
                className={cn(
                  "flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors disabled:opacity-50",
                  index === highlighted && "bg-muted",
                  option.isAgent &&
                    !options[index - 1]?.isAgent &&
                    index > 0 &&
                    "border-t border-border",
                )}
                data-testid={testId && `${testId}-${option.id}`}
              >
                {option.avatar}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">{option.name}</p>
                  {option.detail && (
                    <p className="truncate text-xs text-muted-foreground">{option.detail}</p>
                  )}
                </div>
                <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                  <UserPlus size={12} weight="bold" />
                </div>
              </button>
            ))
          )}
        </div>
      </PortalMenu>
    </div>
  );
}
