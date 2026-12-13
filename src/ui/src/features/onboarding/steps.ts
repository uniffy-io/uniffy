import { OnboardingStep } from "@uniffy/proto/organizations/v1/organizations_pb";

export const ONBOARDING_STEPS = [
  { id: "welcome", proto: OnboardingStep.WELCOME, label: "Welcome" },
  { id: "mentions", proto: OnboardingStep.MENTIONS, label: "Connect" },
  { id: "mentionDisplay", proto: OnboardingStep.MENTION_DISPLAY, label: "Mentions" },
  { id: "sharing", proto: OnboardingStep.SHARING, label: "Sharing" },
  { id: "appearance", proto: OnboardingStep.APPEARANCE, label: "Look" },
  { id: "agents", proto: OnboardingStep.AGENTS, label: "Agents" },
  { id: "plan", proto: OnboardingStep.PLAN, label: "Plan" },
  { id: "team", proto: OnboardingStep.TEAM, label: "Team" },
  { id: "launch", proto: OnboardingStep.LAUNCH, label: "Launch" },
] as const;

export type OnboardingStepEntry = (typeof ONBOARDING_STEPS)[number];
export type OnboardingStepId = OnboardingStepEntry["id"];

export const FIRST_STEP: OnboardingStepId = "welcome";

/** Seats decide how many people the team step can invite, so the plan comes right before it. */
const PLAN_STEP: OnboardingStepId = "plan";

/**
 * The steps this deployment walks through. The plan step needs billing; an unknown answer keeps
 * it, so a slow probe never skips it, and the step itself waits for the answer.
 */
export function stepsFor(billingEnabled: boolean | null): readonly OnboardingStepEntry[] {
  return billingEnabled === false
    ? ONBOARDING_STEPS.filter((step) => step.id !== PLAN_STEP)
    : ONBOARDING_STEPS;
}

/**
 * The step to show for the stored one. A flow left on the plan step resumes on the team step once
 * the deployment has no billing, as after an operator removed the Stripe keys.
 */
export function shownStep(
  step: OnboardingStepId,
  steps: readonly OnboardingStepEntry[],
): OnboardingStepId {
  return steps.some((entry) => entry.id === step) ? step : "team";
}

export function stepIndex(
  id: OnboardingStepId,
  steps: readonly OnboardingStepEntry[] = ONBOARDING_STEPS,
): number {
  return steps.findIndex((step) => step.id === id);
}

export function stepFromProto(step: OnboardingStep): OnboardingStepId {
  return ONBOARDING_STEPS.find((entry) => entry.proto === step)?.id ?? FIRST_STEP;
}

export function stepToProto(id: OnboardingStepId): OnboardingStep {
  return ONBOARDING_STEPS[stepIndex(id)].proto;
}
