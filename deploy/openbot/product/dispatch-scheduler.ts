import type { ProductModule } from "./module.js";
import { dispatchPendingPhaseAssignment, dispatchPendingWorkflow } from "./workflow-engine.js";
import { dispatchPendingDecision } from "./workflow-decision.js";
import { dispatchPendingReconciliation } from "./workflow-reconcile.js";
import { dispatchPendingNotice, dispatchPendingStrategyNotice } from "./chat-events.js";
import { dispatchStrategyReview } from "./work-strategy.js";
import { dispatchPendingChange, type ChangeEvaluation } from "./monitored-changes.js";
import { dispatchCoordinationResume } from "./shared-coordination.js";
import { refreshWorkDependencies } from "./work-dependencies.js";

/**
 * Poll durable intents without overlapping ticks. A failure leaves the intent pending. Request and strategy notices
 * publish before any work dispatches, and strategy reviews run before dispatch. Monitored-change evaluation runs last and only when a delivery to
 * the Team Lead is configured, so it can never start work ahead of request admission.
 */
export function createDispatchScheduler(module: ProductModule, options: {
  intervalMs?: number; batchSize?: number; dispatch?: (module: ProductModule) => Promise<boolean>;
  deliverChange?: (input: ChangeEvaluation) => Promise<void>;
  dispatchLeadTurn?: () => Promise<boolean>;
  dispatchThreadBot?: () => Promise<boolean>;
  onError?: (error: unknown) => void;
} = {}) {
  const interval = options.intervalMs ?? 5000, batchSize = options.batchSize ?? 10;
  if (!Number.isInteger(interval) || interval < 100 || !Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) {
    throw new Error("Invalid workflow scheduler settings.");
  }
  const report = (error: unknown) => {
    try { options.onError?.(error); } catch { /* Logging must not stop later retries. */ }
  };
  // A notice that cannot publish backs off on its own; it must not starve the other intents.
  const publishNotice = async (module: ProductModule) => {
    try { return await dispatchPendingNotice(module) || await dispatchPendingStrategyNotice(module); } catch (error) {
      report(error);
      return false;
    }
  };
  // A strategy review runs before dispatch so a change in access or readiness is explained and holds affected work first.
  const review = async (module: ProductModule) => {
    try { return await dispatchStrategyReview(module); } catch (error) {
      report(error);
      return false;
    }
  };
  const resume = async () => {
    await module.database.begin(tx => refreshWorkDependencies(tx));
    return dispatchCoordinationResume(module);
  };
  const dispatchWorkflow = async (module: ProductModule) => {
    try {
      return await publishNotice(module) || await review(module) || await dispatchPendingDecision(module) ||
        await dispatchPendingReconciliation(module) || await resume() || await dispatchPendingWorkflow(module) ||
        await dispatchPendingPhaseAssignment(module);
    } catch (error) {
      // Thread replies and monitored changes can still be delivered while workflow dispatch retries.
      report(error);
      return false;
    }
  };
  const dispatch = options.dispatch ?? (async module => await dispatchWorkflow(module) ||
    await options.dispatchLeadTurn?.() || await options.dispatchThreadBot?.() || await dispatchPendingChange(module, options.deliverChange));
  let running: Promise<number> | undefined, timer: ReturnType<typeof setTimeout> | undefined, stopped = true;
  function tick(): Promise<number> {
    if (running) return running;
    running = (async () => {
      let count = 0;
      while (count < batchSize && await dispatch(module)) count++;
      return count;
    })().finally(() => { running = undefined; });
    return running;
  }
  function schedule(delay: number) {
    timer = setTimeout(async () => {
      timer = undefined;
      try { await tick(); } catch (error) { report(error); }
      if (!stopped) schedule(interval);
    }, delay);
    timer.unref?.();
  }
  return {
    tick,
    start() { if (stopped) { stopped = false; schedule(0); } },
    async stop() { stopped = true; if (timer) clearTimeout(timer); timer = undefined; await running?.catch(() => {}); },
  };
}
