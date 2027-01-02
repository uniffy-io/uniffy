import { matchLeadingSkillCommand } from "@/features/agents/utils/slashCommands";
import { extractMentionsFromMarkdown, MENTION_PATTERN } from "@/shared/utils/mentionUtils";
import { parseUrn, UrnType } from "@/shared/utils/urn";

const AGENT_URN_PREFIX = "urn:uniffy:content:AGENT:";

export function mentionedSkillAgents(content: string): string[] {
  return extractMentionsFromMarkdown(content)
    .map((mention) => parseUrn(mention.urn))
    .filter((urn) => urn.type === UrnType.AGENT && urn.id)
    .map((urn) => urn.id!);
}

export function resolveChatSkillAgent(
  mentionedAgentIds: readonly string[],
  ...contextAgentIds: (string | null | undefined)[]
): string | undefined {
  const targets = new Set([...mentionedAgentIds, ...contextAgentIds].filter(Boolean));
  return targets.size === 1 ? [...targets][0]! : undefined;
}

/** Leading agent mentions of a message, with the space after them. */
function leadingAgents(content: string): string {
  let end = 0;
  for (const match of content.matchAll(MENTION_PATTERN)) {
    if (match.index !== end || !match[2].startsWith(AGENT_URN_PREFIX)) break;
    const rest = content.slice(end + match[0].length);
    end = content.length - rest.trimStart().length;
  }
  return content.slice(0, end);
}

export function matchChatSkillCommand<T extends { name: string }>(
  content: string,
  skills: readonly T[],
): { skill: T; rest: string } | null {
  const prefix = leadingAgents(content);
  const command = matchLeadingSkillCommand(content.slice(prefix.length), skills);
  if (!command) return null;
  return { skill: command.skill, rest: `${prefix}${command.rest}`.trim() };
}
