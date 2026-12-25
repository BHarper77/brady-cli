import assert from "node:assert/strict";
import test from "node:test";
import {
  BuildSteps,
  Layer,
  buildStack,
  formatLayers,
  layerPrBody,
  reviewWorkflowGap,
  walkStack,
} from "./stack";

/** Fake steps over a queue of sub-issues; `slice` returns whether it committed. */
function fakeBuild(open: number[], slice: (layer: number) => boolean) {
  const log: string[] = [];
  let head = 0;
  const steps: BuildSteps = {
    openSubIssues: () => [...open],
    addLayer: (branch) => void log.push(`add ${branch}`),
    head: () => String(head),
    runSlice: async (layer) => {
      if (slice(layer)) {
        head++;
        open.shift();
      }
    },
    firstSubject: () => `feat: ${head}`,
    submit: () => void log.push("submit"),
    findPr: () => ({ number: head, url: `pr/${head}` }),
    afterLayer: () => {},
  };
  return { steps, log };
}

function layer(number: number): Layer {
  return {
    number,
    branch: `feat/x-0${number}`,
    title: "t",
    pr: { number, url: `pr/${number}` },
    status: "draft",
    crossLayerComments: [],
  };
}

test("builds one submitted layer per sub-issue, then stops without an empty one", async () => {
  const { steps, log } = fakeBuild([11, 12], () => true);
  const layers: Layer[] = [];
  assert.equal(await buildStack(layers, "feat/x", 5, steps), "complete");
  assert.deepEqual(log, ["add feat/x-01", "submit", "add feat/x-02", "submit"]);
  assert.deepEqual(layers.map((l) => l.subIssue), [11, 12]);
});

test("the last allowed iteration can still complete the build", async () => {
  const { steps } = fakeBuild([11, 12], () => true);
  assert.equal(await buildStack([], "feat/x", 2, steps), "complete");
});

test("stops short of the walk when sub-issues outlast the iterations", async () => {
  const { steps } = fakeBuild([11, 12], () => true);
  const layers: Layer[] = [];
  assert.equal(await buildStack(layers, "feat/x", 1, steps), "max iterations");
  assert.equal(layers.length, 1);
});

test("a layer with no commit stops the build and is never submitted", async () => {
  const { steps, log } = fakeBuild([11, 12], (n) => n === 1);
  const layers: Layer[] = [];
  assert.equal(await buildStack(layers, "feat/x", 5, steps), "empty layer");
  assert.deepEqual(log, ["add feat/x-01", "submit", "add feat/x-02"]);
  assert.equal(layers.length, 1);
});

test("walks bottom-up on each layer's own branch, restacking between layers", async () => {
  const log: string[] = [];
  const layers = [layer(1), layer(2)];
  const outcome = await walkStack(layers, {
    checkout: (b) => void log.push(`checkout ${b}`),
    markReady: (b) => void log.push(`ready ${b}`),
    settle: async (l) => {
      log.push(`settle ${l.number}`);
      return "settled";
    },
    restack: () => void log.push("restack"),
  });
  assert.equal(outcome, "complete");
  assert.deepEqual(log, [
    "checkout feat/x-01",
    "ready feat/x-01",
    "settle 1",
    "restack",
    "checkout feat/x-02",
    "ready feat/x-02",
    "settle 2",
  ]);
  assert.deepEqual(layers.map((l) => l.status), ["settled", "settled"]);
});

test("an aborted review stops the walk and leaves upper layers as drafts", async () => {
  const layers = [layer(1), layer(2)];
  const outcome = await walkStack(layers, {
    checkout: () => {},
    markReady: () => {},
    settle: async () => "aborted",
    restack: () => assert.fail("restacked after an abort"),
  });
  assert.equal(outcome, "review aborted");
  assert.deepEqual(layers.map((l) => l.status), ["walking", "draft"]);
});

test("the layer summary carries PR links, missing CI and cross-layer comments", () => {
  const l = layer(1);
  l.ciRan = false;
  l.crossLayerComments.push({ path: "a.ts", line: 3, url: "c/1", reason: "parser bug" });
  const text = formatLayers([l]);
  for (const part of ["pr/1", "no CI ran", "a.ts:3", "parser bug", "c/1"]) {
    assert.ok(text.includes(part), part);
  }
});

test("only the top layer closes the parent issue", () => {
  assert.ok(!layerPrBody(layer(1), 2, 9).includes("Closes"));
  assert.ok(layerPrBody(layer(2), 2, 9).includes("Closes #9"));
});

test("reviewWorkflowGap accepts either guard spelling and needs ready_for_review", () => {
  const on = "types: [opened, ready_for_review]\n";
  assert.equal(reviewWorkflowGap(`${on}if: !github.event.pull_request.draft`), undefined);
  assert.equal(reviewWorkflowGap(`${on}if: github.event.pull_request.draft == false`), undefined);
  assert.match(reviewWorkflowGap(on) ?? "", /does not skip drafts/);
  assert.match(reviewWorkflowGap("if: !github.event.pull_request.draft") ?? "", /never be reviewed/);
});
