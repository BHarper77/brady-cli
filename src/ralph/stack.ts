// ---------------------------------------------------------------------------
// `--stacked`: one layer branch + draft PR per loop iteration, each layered on
// the one below, then a bottom-up walk running post-ralph on each layer. The
// loop owns every stack operation; agents only ever commit. The git, GitHub and
// agent work is passed in as steps, so the ordering can be tested without them.
// ---------------------------------------------------------------------------

export type CrossLayerComment = {
  id: number;
  path: string;
  line: number | null;
  url: string;
  reason: string;
};

export type Layer = {
  number: number;
  branch: string;
  /** Subject of the layer's first commit, used as its PR title. */
  title: string;
  /** The sub-issue that closed during this layer's iteration, if one did. */
  subIssue?: number;
  pr?: { number: number; url: string };
  /**
   * "walking" is where a stopped run stopped. "conflict" is a layer that is
   * reviewed and green, but whose fixes the layers above could not be rebased onto.
   */
  status: "draft" | "walking" | "conflict" | "settled";
  /** Review comments left open for a person. Unset until its review ends. */
  openComments?: number;
  /** Whether the layer's final commit was reviewed. Unset without a review phase. */
  reviewed?: boolean;
  /** Whether any CI checks reported on this layer. Unset until its CI is watched. */
  ciRan?: boolean;
  /** Comments whose defect triage traced to a lower layer: reported, never auto-fixed. */
  crossLayerComments: CrossLayerComment[];
};

/** Everything a stopped run needs to carry on. Saved after every step that matters. */
export type StackState = {
  issue: number;
  /** Layer branches are numbered off this. */
  stem: string;
  /** Checkout the run works in: gh-stack tracks a stack per worktree. */
  dir: string;
  layers: Layer[];
  /** The layer being built: where it started, and the sub-issues open at the time. */
  pending?: { branch: string; base: string; open: number[] };
  /** Every sub-issue has its layer, so only the walk is left. */
  built: boolean;
};

export type BuildSteps = {
  /** Persist the state, which has just been changed. */
  save: () => void;
  /** Numbers of the parent issue's open sub-issues. */
  openSubIssues: () => number[];
  checkout: (branch: string) => void;
  /**
   * Check out the layer's branch, creating it on top of the stack. `resumed`: a
   * stopped run was building this layer, so the branch may already exist.
   */
  enterLayer: (branch: string, layer: number, resumed: boolean) => void;
  head: () => string;
  /** Run one agent iteration on the checked-out layer. */
  runSlice: (layer: number) => Promise<void>;
  /** Subject of the first commit after `since`. */
  firstSubject: (since: string) => string;
  /** Push the stack and open a draft PR for any layer without one. */
  submit: () => void;
  findPr: (branch: string) => { number: number; url: string } | undefined;
  /** Runs once a layer is recorded and pushed; may stop the run, e.g. on budget. */
  afterLayer: () => void;
};

export type BuildOutcome = "complete" | "max iterations" | "empty layer";

/**
 * Build the stack, one layer per iteration, or carry on building a stopped one.
 * Each layer is submitted as it lands, never before it has a commit: an empty
 * layer cannot have a PR.
 */
export async function buildStack(
  state: StackState,
  maxIterations: number,
  steps: BuildSteps,
): Promise<BuildOutcome> {
  const { layers } = state;
  openPrs(state, steps);

  for (let ran = 0; ; ran++) {
    const number = layers.length + 1;
    const resumed = state.pending !== undefined;
    const open = steps.openSubIssues();
    if (!resumed) {
      if (open.length === 0) return "complete";
      if (ran >= maxIterations) return "max iterations";
    }

    const below = layers[layers.length - 1];
    if (below) steps.checkout(below.branch);
    const pending = (state.pending ??= {
      branch: layerBranch(state.stem, number),
      base: steps.head(),
      open,
    });
    steps.save();
    steps.enterLayer(pending.branch, number, resumed);

    const closed = () => {
      const stillOpen = new Set(steps.openSubIssues());
      return pending.open.find((n) => !stillOpen.has(n));
    };
    // A run killed after its agent finished has nothing left to do here.
    const done = resumed && steps.head() !== pending.base && closed() !== undefined;
    if (!done) await steps.runSlice(number);
    if (steps.head() === pending.base) return "empty layer";

    layers.push({
      number,
      branch: pending.branch,
      title: steps.firstSubject(pending.base),
      subIssue: closed(),
      status: "draft",
      crossLayerComments: [],
    });
    state.pending = undefined;
    steps.save();

    openPrs(state, steps);
    steps.afterLayer();
  }
}

/** Submit the stack if any recorded layer has no PR yet. */
function openPrs(state: StackState, steps: BuildSteps) {
  if (state.layers.every((l) => l.pr)) return;
  steps.submit();
  for (const layer of state.layers) layer.pr ??= steps.findPr(layer.branch);
  steps.save();
}

export type WalkSteps = {
  /** Persist the state, which has just been changed. */
  save: () => void;
  checkout: (branch: string) => void;
  /** Push the layer, which the layers below may have rebased since. */
  push: (branch: string) => void;
  markReady: (branch: string) => void;
  /** Post-ralph on the checked-out layer: review, then CI. */
  settle: (
    layer: Layer,
    pr: { number: number; url: string },
  ) => Promise<"settled" | "aborted">;
  /** Rebase the layers above the checked-out one onto it, locally. False on a conflict. */
  rebaseAbove: () => boolean;
};

export type WalkOutcome = "complete" | "review aborted" | "restack conflict";

/**
 * Bottom-up walk, skipping layers an earlier run settled. Each layer is checked
 * out (fix agents commit to whatever is checked out), pushed, marked ready so
 * its review fires, and settled. The layers above are then rebased onto its
 * fixes, but only locally: a push is what triggers CI, so each layer is pushed
 * when the walk reaches it rather than once per layer below. The top layer
 * carries every fix, so its own CI is the gate for the stack as a whole.
 */
export async function walkStack(state: StackState, steps: WalkSteps): Promise<WalkOutcome> {
  for (const [i, layer] of state.layers.entries()) {
    if (layer.status === "settled") continue;
    if (!layer.pr) throw new Error(`no PR found for layer ${layer.number} (${layer.branch}).`);

    steps.checkout(layer.branch);
    if (layer.status !== "conflict") {
      layer.status = "walking";
      steps.save();
      steps.push(layer.branch);
      steps.markReady(layer.branch);
      if ((await steps.settle(layer, layer.pr)) === "aborted") return "review aborted";
    }

    if (i < state.layers.length - 1 && !steps.rebaseAbove()) {
      layer.status = "conflict";
      steps.save();
      return "restack conflict";
    }
    layer.status = "settled";
    steps.save();
  }
  return "complete";
}

/** The outcome of a finished walk, naming what is left for a person. */
export function describeWalk(layers: Layer[]): string {
  const open = layers.reduce((n, l) => n + (l.openComments ?? 0) + l.crossLayerComments.length, 0);
  const unreviewed = layers.filter((l) => l.reviewed === false).length;
  return [
    "complete",
    open > 0 ? `${open} review comment(s) open` : "",
    unreviewed > 0 ? `${unreviewed} layer(s) with an unreviewed final commit` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/** Layer branch name, numbered off the stem: <stem>-01, <stem>-02, ... */
export function layerBranch(stem: string, layer: number): string {
  return `${stem}-${String(layer).padStart(2, "0")}`;
}

/** PR body for a layer. The top one closes the parent, as it is the last to land. */
export function layerPrBody(layer: Layer, total: number, parentIssue: number): string {
  const lines = [`Layer ${layer.number} of ${total} for #${parentIssue}.`];
  if (layer.subIssue !== undefined) lines.push(`Implements #${layer.subIssue}.`);
  if (layer.number === total) lines.push(`Closes #${parentIssue}`);
  return lines.join("\n\n");
}

const STATUS: Record<Layer["status"], string> = {
  draft: "draft",
  walking: "NOT SETTLED (stopped here)",
  conflict: "settled, but the layers above conflict with its fixes",
  settled: "settled",
};

/** Every layer's state, with what is left on it for a person. */
export function formatLayers(layers: Layer[]): string {
  const lines = [`──────── stack (${layers.length} layer(s), bottom first) ────────`];
  for (const layer of layers) {
    const sub = layer.subIssue !== undefined ? `#${layer.subIssue}` : "sub-issue unknown";
    const status = STATUS[layer.status];
    const warnings = [
      layer.ciRan === false ? ", ⚠ no CI ran" : "",
      layer.openComments ? `, ⚠ ${layer.openComments} review comment(s) open` : "",
      layer.reviewed === false ? ", ⚠ final commit not reviewed" : "",
    ].join("");
    lines.push(
      `${layer.number}. ${layer.branch}  ${sub}  ${status}${warnings}  ${layer.pr?.url ?? "(no PR)"}`,
    );
    for (const c of layer.crossLayerComments) {
      lines.push(
        `   ⚠ belongs to a lower layer: ${c.path}:${c.line ?? "?"} — ${c.reason}`,
        `     ${c.url}`,
      );
    }
  }
  return lines.join("\n");
}

/**
 * What a review workflow lacks for a stacked run, or undefined when it is fine.
 * It should skip drafts, or every restack re-reviews the layers above, and it
 * must listen for `ready_for_review`, or a guarded draft is never reviewed.
 */
export function reviewWorkflowGap(yaml: string): string | undefined {
  if (!/pull_request\.draft/.test(yaml)) {
    return "its review job does not skip drafts (`if: !github.event.pull_request.draft`), so layers may be reviewed more than once";
  }
  if (!/ready_for_review/.test(yaml)) {
    return "it skips drafts but does not trigger on `ready_for_review`, so layers may never be reviewed";
  }
  return undefined;
}
