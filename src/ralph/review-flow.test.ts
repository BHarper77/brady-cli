import assert from "node:assert/strict";
import { test } from "node:test";
import { ReviewSteps, runReview } from "./review-flow";

/**
 * A PR whose reviewer leaves `reviews[n]` on the nth push. Fixing closes every
 * open comment and pushes, unless `fix` says otherwise; each entry of
 * `ciPushes` is how many commits that CI pass pushes.
 */
function fakePr(opts: {
  reviews: string[][];
  ciPushes?: number[];
  unreviewed?: number[];
  fix?: ReviewSteps<string>["fix"];
}) {
  let push = 0;
  let open = [...(opts.reviews[0] ?? [])];
  const ciPushes = [...(opts.ciPushes ?? [])];
  const calls: string[] = [];
  const pushOne = () => {
    push++;
    open.push(...(opts.reviews[push] ?? []));
  };

  const steps: ReviewSteps<string> = {
    head: () => `sha${push}`,
    look: async (sha) => {
      calls.push(`look ${sha}`);
      return { reviewed: !opts.unreviewed?.includes(push), comments: [...open] };
    },
    fix:
      opts.fix ??
      (async (round, _sha, comments) => {
        calls.push(`fix ${round}: ${comments.join(",")}`);
        open = [];
        pushOne();
        return { unanswered: [] };
      }),
    settleCi: async () => {
      calls.push("ci");
      for (let i = ciPushes.shift() ?? 0; i > 0; i--) pushOne();
    },
  };
  return { steps, calls };
}

test("a clean first review goes straight to CI", async () => {
  const pr = fakePr({ reviews: [[]] });
  assert.deepEqual(await runReview(pr.steps, 10), { outcome: "clean", open: [] });
  assert.deepEqual(pr.calls, ["look sha0", "ci"]);
});

test("comments on the fixes themselves are fixed too", async () => {
  const pr = fakePr({ reviews: [["a"], ["b", "c"], []] });
  assert.deepEqual(await runReview(pr.steps, 10), { outcome: "clean", open: [] });
  assert.deepEqual(pr.calls, [
    "look sha0",
    "fix 1: a",
    "look sha1",
    "fix 2: b,c",
    "look sha2",
    "ci",
  ]);
});

test("CI fixes are reviewed, and fixing that review settles CI again", async () => {
  const pr = fakePr({ reviews: [[], ["regression"], []], ciPushes: [1] });
  assert.equal((await runReview(pr.steps, 10)).outcome, "clean");
  assert.deepEqual(pr.calls, [
    "look sha0",
    "ci",
    "look sha1",
    "fix 1: regression",
    "look sha2",
    "ci",
  ]);
});

test("a comment on an earlier CI push is found though the last one is clean", async () => {
  const pr = fakePr({ reviews: [[], ["early"], [], []], ciPushes: [2] });
  assert.equal((await runReview(pr.steps, 10)).outcome, "clean");
  assert.ok(pr.calls.includes("fix 1: early"));
});

test("out of rounds: the last push is still looked at and its comments reported", async () => {
  const pr = fakePr({ reviews: [["a"], ["b"]] });
  assert.deepEqual(await runReview(pr.steps, 1), { outcome: "open", open: ["b"] });
  assert.deepEqual(pr.calls, ["look sha0", "fix 1: a", "look sha1", "ci"]);
});

test("the round cap spans CI passes", async () => {
  const pr = fakePr({ reviews: [["a"], [], ["b"]], ciPushes: [1] });
  assert.deepEqual(await runReview(pr.steps, 1), { outcome: "open", open: ["b"] });
});

test("a round that pushes nothing stops, open only if something went unanswered", async () => {
  const unanswered = fakePr({
    reviews: [["a", "b"]],
    fix: async () => ({ unanswered: ["b"] }),
  });
  assert.deepEqual(await runReview(unanswered.steps, 10), { outcome: "open", open: ["b"] });

  const dismissed = fakePr({ reviews: [["a"]], fix: async () => ({ unanswered: [] }) });
  assert.deepEqual(await runReview(dismissed.steps, 10), { outcome: "clean", open: [] });
});

test("an unreviewed final commit is never called clean", async () => {
  const pr = fakePr({ reviews: [["a"], []], unreviewed: [1] });
  assert.equal((await runReview(pr.steps, 10)).outcome, "no-review");
});

test("a dry run skips CI; an abort still settles it, once", async () => {
  const dry = fakePr({ reviews: [["a"]], fix: async () => "dry-run" });
  assert.equal((await runReview(dry.steps, 10)).outcome, "dry-run");
  assert.ok(!dry.calls.includes("ci"));

  const aborted = fakePr({ reviews: [["a"]], ciPushes: [1], fix: async () => "aborted" });
  assert.equal((await runReview(aborted.steps, 10)).outcome, "aborted");
  assert.deepEqual(aborted.calls, ["look sha0", "ci"]);
});
