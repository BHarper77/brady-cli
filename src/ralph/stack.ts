// ---------------------------------------------------------------------------
// `--stacked`: one layer branch + draft PR per loop iteration, each layered on
// the one below, then a bottom-up walk running post-ralph on each layer. The
// loop owns every stack operation; agents only ever commit. The git, GitHub and
// agent work is passed in as steps, so the ordering can be tested without them.
// ---------------------------------------------------------------------------

export type CrossLayerComment = {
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
  /** "walking" is where a stopped run stopped. */
  status: "draft" | "walking" | "settled";
  /** Whether any CI checks reported on this layer. Unset until its CI is watched. */
  ciRan?: boolean;
  /** Comments whose defect triage traced to a lower layer: reported, never auto-fixed. */
  crossLayerComments: CrossLayerComment[];
};

export type BuildSteps = {
  /** Numbers of the parent issue's open sub-issues. */
  openSubIssues: () => number[];
  /** Create the layer's branch on top of the stack and check it out. */
  addLayer: (branch: string, layer: number) => void;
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
 * Build the stack, one layer per iteration, appending to `layers` as it goes so
 * a run that dies part-way can still report them. Each layer is submitted as it
 * lands, never before it has a commit: an empty layer cannot have a PR.
 */
export async function buildStack(
  layers: Layer[],
  stem: string,
  maxIterations: number,
  steps: BuildSteps,
): Promise<BuildOutcome> {
  for (let i = 1; ; i++) {
    const openBefore = steps.openSubIssues();
    if (openBefore.length === 0) return "complete";
    if (i > maxIterations) return "max iterations";

    const branch = layerBranch(stem, i);
    steps.addLayer(branch, i);

    const before = steps.head();
    await steps.runSlice(i);
    if (steps.head() === before) return "empty layer";

    const openAfter = new Set(steps.openSubIssues());
    const layer: Layer = {
      number: i,
      branch,
      title: steps.firstSubject(before),
      subIssue: openBefore.find((n) => !openAfter.has(n)),
      status: "draft",
      crossLayerComments: [],
    };
    layers.push(layer);

    steps.submit();
    layer.pr = steps.findPr(branch);
    steps.afterLayer();
  }
}

export type WalkSteps = {
  checkout: (branch: string) => void;
  markReady: (branch: string) => void;
  /** Post-ralph on the checked-out layer: review, then CI. */
  settle: (
    layer: Layer,
    pr: { number: number; url: string },
  ) => Promise<"settled" | "aborted">;
  /** Rebase the layers above the checked-out one onto it, and push them. */
  restack: () => void;
};

/**
 * Bottom-up walk. Each layer is checked out (fix agents commit to whatever is
 * checked out), marked ready so its review fires, and settled; its fixes are
 * then rebased into the layers above before moving up. The top layer therefore
 * carries every fix, so its own CI is the gate for the stack as a whole.
 */
export async function walkStack(
  layers: Layer[],
  steps: WalkSteps,
): Promise<"complete" | "review aborted"> {
  for (const [i, layer] of layers.entries()) {
    layer.status = "walking";
    if (!layer.pr) throw new Error(`no PR found for layer ${layer.number} (${layer.branch}).`);

    steps.checkout(layer.branch);
    steps.markReady(layer.branch);
    if ((await steps.settle(layer, layer.pr)) === "aborted") return "review aborted";

    if (i < layers.length - 1) steps.restack();
    layer.status = "settled";
  }
  return "complete";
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

/**
 * Every layer's state. A stopped stacked run cannot be resumed, so this is what
 * the user finishes it by hand from.
 */
export function formatLayers(layers: Layer[]): string {
  const lines = [`──────── stack (${layers.length} layer(s), bottom first) ────────`];
  for (const layer of layers) {
    const sub = layer.subIssue !== undefined ? `#${layer.subIssue}` : "sub-issue unknown";
    const status = layer.status === "walking" ? "NOT SETTLED (stopped here)" : layer.status;
    const ci = layer.ciRan === false ? ", ⚠ no CI ran" : "";
    lines.push(
      `${layer.number}. ${layer.branch}  ${sub}  ${status}${ci}  ${layer.pr?.url ?? "(no PR)"}`,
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
