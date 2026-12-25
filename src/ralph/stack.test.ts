import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  BuildSteps,
  Layer,
  StackState,
  WalkSteps,
  buildStack,
  describeWalk,
  formatLayers,
  layerPrBody,
  reviewWorkflowGap,
  walkStack,
} from "./stack";
import { loadStackState, saveStackState } from "./stack-state";

function newState(layers: Layer[] = []): StackState {
  return { issue: 9, stem: "feat/x", dir: "/repo", layers, built: false };
}

/** Fake steps over a queue of sub-issues; `slice` returns whether it committed. */
function fakeBuild(open: number[], slice: (layer: number) => boolean = () => true) {
  const log: string[] = [];
  const fake = { head: 0 };
  const steps: BuildSteps = {
    save: () => {},
    openSubIssues: () => [...open],
    checkout: () => {},
    enterLayer: (branch, _layer, resumed) =>
      void log.push(`${resumed ? "resume" : "add"} ${branch}`),
    head: () => String(fake.head),
    runSlice: async (layer) => {
      log.push(`slice ${layer}`);
      if (slice(layer)) {
        fake.head++;
        open.shift();
      }
    },
    firstSubject: () => `feat: ${fake.head}`,
    submit: () => void log.push("submit"),
    findPr: () => ({ number: fake.head, url: `pr/${fake.head}` }),
    afterLayer: () => {},
  };
  return { steps, log, fake };
}

function layer(number: number, status: Layer["status"] = "draft"): Layer {
  return {
    number,
    branch: `feat/x-0${number}`,
    title: "t",
    pr: { number, url: `pr/${number}` },
    status,
    crossLayerComments: [],
  };
}

function fakeWalk(over: Partial<WalkSteps> = {}) {
  const log: string[] = [];
  const steps: WalkSteps = {
    save: () => {},
    checkout: (b) => void log.push(`checkout ${b}`),
    push: (b) => void log.push(`push ${b}`),
    markReady: (b) => void log.push(`ready ${b}`),
    settle: async (l) => {
      log.push(`settle ${l.number}`);
      return "settled";
    },
    rebaseAbove: () => {
      log.push("rebase");
      return true;
    },
    ...over,
  };
  return { steps, log };
}

const statuses = (state: StackState) => state.layers.map((l) => l.status);

test("builds one submitted layer per sub-issue, then stops without an empty one", async () => {
  const { steps, log } = fakeBuild([11, 12]);
  const state = newState();
  assert.equal(await buildStack(state, 5, steps), "complete");
  assert.deepEqual(log, [
    "add feat/x-01", "slice 1", "submit",
    "add feat/x-02", "slice 2", "submit",
  ]);
  assert.deepEqual(state.layers.map((l) => l.subIssue), [11, 12]);
});

test("the last allowed iteration can still complete the build", async () => {
  assert.equal(await buildStack(newState(), 2, fakeBuild([11, 12]).steps), "complete");
});

test("stops when sub-issues outlast the iterations, and a re-run gets as many again", async () => {
  const { steps } = fakeBuild([11, 12]);
  const state = newState();
  assert.equal(await buildStack(state, 1, steps), "max iterations");
  assert.equal(state.layers.length, 1);
  assert.equal(await buildStack(state, 1, steps), "complete");
  assert.deepEqual(state.layers.map((l) => l.branch), ["feat/x-01", "feat/x-02"]);
});

test("a layer with no commit is never submitted, and a re-run retries it", async () => {
  let works = false;
  const { steps, log } = fakeBuild([11], () => works);
  const state = newState();
  assert.equal(await buildStack(state, 5, steps), "empty layer");
  assert.deepEqual(log, ["add feat/x-01", "slice 1"]);
  works = true;
  assert.equal(await buildStack(state, 5, steps), "complete");
  assert.deepEqual(log.slice(2), ["resume feat/x-01", "slice 1", "submit"]);
});

test("resuming keeps a layer whose agent had finished, without running it again", async () => {
  const { steps, log, fake } = fakeBuild([12]);
  fake.head = 1;
  const state = newState();
  state.pending = { branch: "feat/x-01", base: "0", open: [11, 12] };
  assert.equal(await buildStack(state, 5, steps), "complete");
  assert.deepEqual(log.slice(0, 2), ["resume feat/x-01", "submit"]);
  assert.deepEqual(state.layers.map((l) => l.subIssue), [11, 12]);
});

test("resuming opens the PR of a layer recorded without one", async () => {
  const { steps, log } = fakeBuild([]);
  const state = newState([{ ...layer(1), pr: undefined }]);
  assert.equal(await buildStack(state, 5, steps), "complete");
  assert.deepEqual(log, ["submit"]);
  assert.ok(state.layers[0]?.pr);
});

test("walks bottom-up, pushing each layer only when it gets there", async () => {
  const state = newState([layer(1), layer(2)]);
  const { steps, log } = fakeWalk();
  assert.equal(await walkStack(state, steps), "complete");
  assert.deepEqual(log, [
    "checkout feat/x-01", "push feat/x-01", "ready feat/x-01", "settle 1", "rebase",
    "checkout feat/x-02", "push feat/x-02", "ready feat/x-02", "settle 2",
  ]);
  assert.deepEqual(statuses(state), ["settled", "settled"]);
});

test("an aborted review stops the walk, and a re-run starts at that layer", async () => {
  const state = newState([layer(1), layer(2), layer(3)]);
  const { steps } = fakeWalk({ settle: async (l) => (l.number === 2 ? "aborted" : "settled") });
  assert.equal(await walkStack(state, steps), "review aborted");
  assert.deepEqual(statuses(state), ["settled", "walking", "draft"]);

  const again = fakeWalk();
  assert.equal(await walkStack(state, again.steps), "complete");
  assert.equal(again.log[0], "checkout feat/x-02");
});

test("a conflict keeps the layer's review, and a re-run only redoes the rebase", async () => {
  const state = newState([layer(1), layer(2)]);
  assert.equal(await walkStack(state, fakeWalk({ rebaseAbove: () => false }).steps), "restack conflict");
  assert.deepEqual(statuses(state), ["conflict", "draft"]);

  const { steps, log } = fakeWalk();
  assert.equal(await walkStack(state, steps), "complete");
  assert.deepEqual(log.slice(0, 3), ["checkout feat/x-01", "rebase", "checkout feat/x-02"]);
});

test("describeWalk names what is left for a person", () => {
  assert.equal(describeWalk([layer(1)]), "complete");
  const l = { ...layer(1), openComments: 2, reviewed: false };
  l.crossLayerComments.push({ id: 1, path: "a.ts", line: 3, url: "c/1", reason: "r" });
  assert.equal(
    describeWalk([l]),
    "complete, 3 review comment(s) open, 1 layer(s) with an unreviewed final commit",
  );
});

test("state survives a round trip, and is absent before the first save", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stack-state-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "brady", "stack-9.json");
  assert.equal(loadStackState(file), undefined);
  const state = newState([layer(1, "settled")]);
  saveStackState(file, state);
  assert.deepEqual(loadStackState(file), state);
  fs.writeFileSync(file, "{");
  assert.throws(() => loadStackState(file), /could not read/);
});

test("the layer summary carries PR links, missing CI and cross-layer comments", () => {
  const l = layer(1);
  l.ciRan = false;
  l.crossLayerComments.push({ id: 1, path: "a.ts", line: 3, url: "c/1", reason: "parser bug" });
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
