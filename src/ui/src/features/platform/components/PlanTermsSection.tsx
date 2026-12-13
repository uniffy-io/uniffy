import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowsClockwise, ClockCounterClockwise, PencilSimple } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ReasonDialog } from "@/components/ui/reason-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { BillingPill } from "@/features/billing/components/BillingPill";
import { PLAN_TO_PROTO } from "@/features/billing/store/billingConverters";
import { countLabel } from "@/features/billing/utils/seats";
import { platformBillingApi } from "@/features/platform/api/platformBillingApi";
import { ApplyCurrentTermsChoice } from "@/features/platform/components/ApplyCurrentTermsChoice";
import { PlanHistoryDialog } from "@/features/platform/components/PlanHistoryDialog";
import { PublishTermsDialog } from "@/features/platform/components/PublishTermsDialog";
import { toastBillingRefusal } from "@/features/platform/utils/billingRefusal";
import { OPERATOR_NOTE_MAX_LENGTH } from "@/features/platform/utils/operatorNote";
import {
  describeTerms,
  moveAllOutcome,
  olderVersionGivesMore,
  planTermsListFromProto,
  replacePlanTerms,
  versionOrigin,
  type PlanTermsInfo,
} from "@/features/platform/utils/planTerms";

interface PlanTermsSectionProps {
  /** Bumped when an organization action may have changed the counts; reloads in the background. */
  revision: number;
  /**
   * A publish changes the plans a comp or custom price can offer in the organization list, and a
   * raise reaches organizations through a background sweep.
   */
  onPublished: (raised: boolean) => void;
  /** The moves run as background jobs after the response. */
  onMovedAll: () => void;
}

export function PlanTermsSection({ revision, onPublished, onMovedAll }: PlanTermsSectionProps) {
  const [plans, setPlans] = useState<PlanTermsInfo[]>([]);
  const [currency, setCurrency] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [publishTarget, setPublishTarget] = useState<PlanTermsInfo | null>(null);
  const [historyTarget, setHistoryTarget] = useState<PlanTermsInfo | null>(null);
  const [moveTarget, setMoveTarget] = useState<PlanTermsInfo | null>(null);
  const [moving, setMoving] = useState(false);
  const [applyCurrentTerms, setApplyCurrentTerms] = useState(false);
  // A reload after a publish or a move supersedes one still in flight.
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const request = ++requestRef.current;
    setLoading(true);
    setLoadFailed(false);
    try {
      const list = planTermsListFromProto(await platformBillingApi.listPlanTerms());
      if (request !== requestRef.current) return;
      setPlans(list.plans);
      setCurrency(list.currency);
    } catch (error) {
      if (request !== requestRef.current) return;
      setLoadFailed(true);
      toastBillingRefusal(error, "Could not load the plan terms");
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- fetch on mount and whenever the page asks for fresh counts; load raises the loading flag before awaiting the API, and the cards stay while it runs
    load();
  }, [load, revision]);

  const storePlan = (plan: PlanTermsInfo, raised: boolean) => {
    // A load still in flight predates the publish.
    requestRef.current += 1;
    setLoading(false);
    setPlans((previous) => replacePlanTerms(previous, plan));
    onPublished(raised);
  };

  const moveAll = async (reason: string) => {
    if (!moveTarget) return;
    setMoving(true);
    try {
      const response = await platformBillingApi.moveAllToCurrentPrice({
        plan: PLAN_TO_PROTO[moveTarget.plan],
        reason,
        applyCurrentTerms,
      });
      toast.success(moveAllOutcome(response.queued, moveTarget.name, applyCurrentTerms));
      setMoveTarget(null);
      onMovedAll();
    } catch (error) {
      toastBillingRefusal(error, "Could not move the subscriptions");
    } finally {
      setMoving(false);
    }
  };

  return (
    <section className="space-y-3" data-testid="platform-plan-terms">
      <div>
        <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          Plans
        </h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Each organization gets the largest limits of every version from its own to the current
          one. A raise reaches everyone on the plan and stays through later cuts. A cut reaches new
          purchases only: a new subscription or a switch to the plan. Subscribers keep their price
          until you move them, and their limits unless you also apply the current ones.
        </p>
      </div>

      {loading && plans.length === 0 ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3" aria-busy="true">
          {[0, 1, 2].map((index) => (
            <Card key={index} tone="surface" className="space-y-3 p-4 md:p-5">
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-3 w-40" />
              <Skeleton className="h-3 w-32" />
              <Skeleton className="h-3 w-36" />
            </Card>
          ))}
        </div>
      ) : loadFailed && plans.length === 0 ? (
        <Card
          tone="surface"
          className="flex items-center justify-between gap-3 p-4 text-sm text-muted-foreground md:p-6"
        >
          The plan terms could not load.
          <Button variant="outline" size="sm" onClick={() => void load()}>
            Try again
          </Button>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {plans.map((plan) => (
            <PlanTermsCard
              key={plan.plan}
              plan={plan}
              currency={currency}
              onPublish={() => setPublishTarget(plan)}
              onHistory={() => setHistoryTarget(plan)}
              onMoveAll={() => {
                setApplyCurrentTerms(false);
                setMoveTarget(plan);
              }}
            />
          ))}
        </div>
      )}

      {publishTarget && (
        <PublishTermsDialog
          plan={publishTarget}
          plans={plans}
          currency={currency}
          onClose={() => setPublishTarget(null)}
          onPublished={storePlan}
        />
      )}

      {historyTarget && (
        <PlanHistoryDialog
          plan={historyTarget}
          currency={currency}
          onClose={() => setHistoryTarget(null)}
        />
      )}

      <ReasonDialog
        isOpen={!!moveTarget}
        onClose={() => {
          if (!moving) setMoveTarget(null);
        }}
        onConfirm={moveAll}
        title={moveTarget ? `Move ${moveTarget.name} subscriptions to the current price?` : ""}
        description={moveTarget ? <MoveAllMessage plan={moveTarget} /> : undefined}
        confirmLabel="Move all to current price"
        variant="warning"
        loading={moving}
        maxLength={OPERATOR_NOTE_MAX_LENGTH}
      >
        <ApplyCurrentTermsChoice
          checked={applyCurrentTerms}
          onChange={setApplyCurrentTerms}
          disabled={moving}
          olderVersionGivesMore={moveTarget ? olderVersionGivesMore(moveTarget) : false}
        />
      </ReasonDialog>
    </section>
  );
}

function MoveAllMessage({ plan }: { plan: PlanTermsInfo }) {
  const count = plan.priceBehindCount;
  return (
    <span className="block space-y-2">
      <span className="block">
        {countLabel(count, "subscription")} on {plan.name} {count === 1 ? "pays" : "pay"} an older
        price. Each moves to its organization&apos;s price at its next renewal: the custom price
        when one is set, else the current list price. Nothing is charged now.
      </span>
      <span className="block font-medium text-foreground">
        Tell these customers in advance, before their renewal.
      </span>
    </span>
  );
}

interface PlanTermsCardProps {
  plan: PlanTermsInfo;
  currency: string;
  onPublish: () => void;
  onHistory: () => void;
  onMoveAll: () => void;
}

function PlanTermsCard({ plan, currency, onPublish, onHistory, onMoveAll }: PlanTermsCardProps) {
  const older = plan.pinnedOlderCount;
  const behind = plan.priceBehindCount;
  return (
    <Card
      tone="surface"
      className="flex flex-col overflow-hidden"
      data-testid={`platform-plan-${plan.plan}`}
    >
      <div className="flex-1 space-y-4 p-4 md:p-5">
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-base font-semibold text-foreground">{plan.name}</h3>
          <BillingPill tone="default">Version {plan.current.version}</BillingPill>
        </div>
        <dl className="space-y-1.5 text-sm">
          {describeTerms(plan.current.terms, currency).map((line) => (
            <div key={line.label} className="flex items-baseline justify-between gap-3">
              <dt className="text-muted-foreground">{line.label}</dt>
              <dd className="text-right font-medium tabular-nums text-foreground">{line.value}</dd>
            </div>
          ))}
        </dl>
        <div className="space-y-1 text-xs text-muted-foreground">
          <p>{versionOrigin(plan.current)}</p>
          {older > 0 && (
            <p>
              {countLabel(older, "organization")} {older === 1 ? "holds" : "hold"} an older version.
            </p>
          )}
          {behind > 0 && (
            <p className="text-yellow-800 dark:text-yellow-400">
              {countLabel(behind, "subscription")} {behind === 1 ? "pays" : "pay"} an older price.
            </p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 bg-background/60 px-4 py-3 md:px-5">
        <Button variant="outline" size="md" onClick={onPublish}>
          <PencilSimple size={16} weight="duotone" />
          Publish new terms
        </Button>
        <Button variant="ghost" size="md" onClick={onHistory}>
          <ClockCounterClockwise size={16} weight="duotone" />
          History
        </Button>
        {behind > 0 && (
          <Button variant="ghost" size="md" onClick={onMoveAll}>
            <ArrowsClockwise size={16} weight="duotone" />
            Move all to current price
          </Button>
        )}
      </div>
    </Card>
  );
}
