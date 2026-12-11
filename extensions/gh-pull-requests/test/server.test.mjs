import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MAX_REPOS, approvalPlan, runKey, buildQuery, panelActions, rerunnable, PANEL_ROUTES, buildPanel, carryOut, confirms, checksLabel, detailBlocks, fetchPrs, parseTarget, projectRepos, repoFromRemote, requiredChecks, rowFor, summarize, toPr, withRequired } from "../src/server.mjs";

test("every panel surface the manifest declares gets written", () => {
  const manifest = JSON.parse(readFileSync(new URL("../ghostex-extension.json", import.meta.url)));
  if (manifest.sidebar) assert.ok(PANEL_ROUTES.includes("panel"));
  if (manifest.sidePanel) assert.ok(PANEL_ROUTES.includes("panel?surface=sidePanel"));
});

const HEAD = "a".repeat(40);
const run = (name, conclusion, extra = {}) => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion, ...extra });

function node(overrides = {}) {
  return {
    number: 7,
    title: "Add thing",
    url: "https://github.com/o/r/pull/7",
    isDraft: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: null,
    headRefOid: HEAD,
    repository: { nameWithOwner: "o/r", viewerPermission: "WRITE" },
    latestOpinionatedReviews: { nodes: [] },
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [run("ci", "SUCCESS")] } } } }] },
    ...overrides,
  };
}

const REPOS = [{ repo: "o/r", title: "My App" }];

/** A fake gh: answers the graphql query with o/r's PRs and the review search, records the rest. */
function fakeGh({ repo = [], review = [], list = [] }) {
  const calls = [];
  const gh = async (args) => {
    if (args[1] === "graphql") {
      // The fresh lookup before an action must ask GitHub about the repo the PR is in.
      assert.match(args.find((arg) => arg.startsWith("query=")), /r0: repository\(owner: "o", name: "r"\)/);
      return JSON.stringify({ data: { review: { nodes: review }, r0: { pullRequests: { nodes: repo } } } });
    }
    calls.push(args);
    return args[1] === "list" ? JSON.stringify(list) : "";
  };
  return { gh, calls };
}

test("repoFromRemote reads GitHub https and ssh remotes only", () => {
  assert.equal(repoFromRemote("https://github.com/o/r.git\n"), "o/r");
  assert.equal(repoFromRemote("https://x-access-token:secret@github.com/o/r"), "o/r");
  assert.equal(repoFromRemote("git@github.com:o/my.repo.git"), "o/my.repo");
  assert.equal(repoFromRemote("ssh://git@github.com/o/r.git"), "o/r");
  assert.equal(repoFromRemote("ssh://git@github.com:22/o/r.git"), "o/r");
  assert.equal(repoFromRemote("ssh://git@ssh.github.com:443/o/r.git"), "o/r");
  assert.equal(repoFromRemote("ssh://git@github.com.evil.io:22/o/r.git"), null);
  assert.equal(repoFromRemote("https://GitHub.com/Acme/App.git"), "Acme/App");
  assert.equal(repoFromRemote("git@GitHub.com:acme/app.git"), "acme/app");
  assert.equal(repoFromRemote("https://gitlab.com/o/r.git"), null);
  assert.equal(repoFromRemote("https://github.com/o/r/../../x"), null);
});

test("projectRepos keeps each GitHub repo once, named after its first project", async () => {
  const remotes = { "/a": "git@github.com:o/r.git", "/a-wt": "https://github.com/o/r", "/b": null, "/c": "https://github.com/o/s.git" };
  const repos = await projectRepos(
    [{ title: "App", path: "/a" }, { title: "App worktree", path: "/a-wt" }, { title: "Notes", path: "/b" }, { title: "", path: "/c" }],
    async (path) => remotes[path],
  );
  assert.deepEqual(repos, [{ repo: "o/r", title: "App" }, { repo: "o/s", title: "s" }]);
});

test("fetchPrs groups by repo and keeps review requests from other repos apart", async () => {
  const elsewhere = node({ number: 9, repository: { nameWithOwner: "x/y" } });
  const { gh } = fakeGh({ repo: [node()], review: [node(), elsewhere] });
  const result = await fetchPrs(REPOS, gh);
  assert.deepEqual(result.groups.map((g) => [g.title, g.prs.map((pr) => [pr.number, pr.requested])]), [["My App", [[7, true]]]]);
  assert.deepEqual(result.review.map((pr) => pr.repo), ["x/y"]);
});

test("fetchPrs keeps the repos that worked when one fails", async () => {
  const gh = async () => {
    const stdout = JSON.stringify({ data: { review: { nodes: [] }, r0: { pullRequests: { nodes: [node()] } }, r1: null }, errors: [{ message: "Could not resolve to a Repository with the name 'o/gone'." }] });
    throw Object.assign(new Error("gh: Could not resolve"), { stdout });
  };
  const result = await fetchPrs([...REPOS, { repo: "o/gone", title: "Gone" }], gh);
  assert.equal(result.groups[0].prs.length, 1);
  assert.equal(result.groups[1].prs.length, 0);
  assert.match(result.problems[0], /o\/gone/);
  await assert.rejects(fetchPrs(REPOS, async () => { throw new Error("gh: not logged in"); }), /not logged in/);
});

test("summarize counts states and lets a re-run replace the earlier run", () => {
  const suite = (createdAt) => ({ checkSuite: { createdAt, workflowRun: { workflow: { id: "w1" } } } });
  const result = summarize([
    run("build", "FAILURE", suite("2026-01-01T00:00:00Z")),
    run("build", "SUCCESS", suite("2026-01-02T00:00:00Z")),
    run("lint", "SKIPPED"),
    { __typename: "CheckRun", name: "deploy", status: "WAITING" },
    { __typename: "StatusContext", context: "legacy", state: "FAILURE" },
  ]);
  assert.deepEqual(result.counts, { pass: 1, fail: 1, pending: 0, action: 1, skipped: 1 });
  assert.equal(result.checks, "fail");
  assert.equal(result.list.find((c) => c.name === "deploy").state, "action");
});

test("checksLabel leaves out 0 passed when only skips ran", () => {
  assert.equal(checksLabel(summarize([run("a", "SKIPPED")])), "1 skipped");
  assert.equal(checksLabel(summarize([])), "No checks");
  assert.equal(checksLabel(summarize([run("a", "SUCCESS"), run("b", "FAILURE")])), "1 passed · 1 failed");
});

test("toPr blocks merging drafts, failing checks and conflicts", () => {
  assert.equal(toPr(node()).blocker, null);
  assert.match(toPr(node({ isDraft: true })).blocker, /draft/);
  assert.match(toPr(node({ mergeable: "CONFLICTING" })).blocker, /conflicts/);
  const failing = node({ commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [run("ci", "FAILURE")] } } } }] } });
  assert.match(toPr(failing).blocker, /failing/);
});

test("rowFor offers merge only when unblocked and approve only when your review is requested", () => {
  const titles = (pr) => rowFor(pr).menu.map((item) => item.title);
  assert.ok(titles(toPr(node())).includes("Merge (squash)…"));
  assert.ok(!titles(toPr(node())).includes("Approve…"));
  assert.ok(!titles(toPr(node({ isDraft: true }))).includes("Merge (squash)…"));
  assert.ok(titles({ ...toPr(node()), requested: true }).includes("Approve…"));
  assert.ok(!titles({ ...toPr(node({ latestOpinionatedReviews: { nodes: [{ viewerDidAuthor: true, state: "APPROVED", commit: { oid: HEAD } }] } })), requested: true }).includes("Approve…"));
});

test("buildPanel shows one titled block per project with PRs", () => {
  const groups = [
    { repo: "o/r", title: "My App", prs: [toPr(node())] },
    { repo: "o/s", title: "Quiet", prs: [] },
  ];
  const review = [{ ...toPr(node({ number: 9, repository: { nameWithOwner: "x/y" } })), requested: true }];
  const blocks = buildPanel({ groups, review, loaded: true, problems: ["Could not resolve o/gone"] }).blocks;
  assert.deepEqual(blocks.map((b) => [b.id, b.title ?? ""]), [
    ["repo-0", "My App"],
    ["review", "Waiting on your review"],
    ["problems", ""],
    ["actions", ""],
  ]);
  assert.match(buildPanel({ groups: [], loaded: true }).blocks[0].subtitle, /GitHub remote/);
  assert.match(buildPanel({ groups, loaded: true, error: "gh: not logged in" }).blocks[0].title, /Can't read/);
});

test("an expanded PR gets its checks and actions right under its row", () => {
  const a = toPr(node({ number: 1 }));
  const b = toPr(node({ number: 2, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [run("ok", "SUCCESS"), run("bad", "FAILURE", { checkSuite: { workflowRun: { databaseId: 11, workflow: { id: "W" } } } })] } } } }] } }));
  const c = toPr(node({ number: 3 }));
  const groups = [{ repo: "o/r", title: "My App", prs: [a, b, c] }];
  const blocks = buildPanel({ groups, loaded: true, open: "o/r#2" }).blocks;
  assert.deepEqual(blocks.map((block) => block.id), ["repo-0", "detail-checks", "detail-actions", "repo-0-more", "actions"]);
  assert.deepEqual(blocks[0].items.map((row) => row.trailing), ["▸", "▾"]);
  assert.deepEqual(blocks[1].items.map((row) => row.title), ["bad", "ok"]);
  assert.deepEqual(blocks[2].items.map((button) => button.title), ["Re-run failed checks", "Open on GitHub"]);
  assert.match(blocks[2].title, /failing/);
  assert.deepEqual(blocks[3].items.map((row) => row.title), ["#3 Add thing"]);
  const closed = buildPanel({ groups, loaded: true }).blocks;
  assert.deepEqual(closed.map((block) => block.id), ["repo-0", "actions"]);
});

test("a merge confirmation sits under its own PR, not at the top of the panel", () => {
  const a = toPr(node({ number: 1 }));
  const b = toPr(node({ number: 2 }));
  const groups = [{ repo: "o/r", title: "My App", prs: [a, b] }];
  const pending = { kind: "merge", repo: "o/r", number: 2, head: HEAD, ticket: "t1" };
  const blocks = buildPanel({ groups, loaded: true, open: "o/r#2", pending }).blocks;
  assert.deepEqual(blocks.map((block) => block.id), ["repo-0", "detail-checks", "detail-confirm", "actions"]);
  assert.match(blocks[2].title, /Squash-merge #2 into its base branch\?/);
  assert.deepEqual(blocks[2].items.map((button) => button.title), ["Squash-merge", "Cancel"]);
  assert.deepEqual(blocks[2].items[0].action.extension, { name: "confirm", data: { kind: "merge", repo: "o/r", number: 2, head: HEAD, ticket: "t1" } });
  assert.equal(blocks[2].items[1].action.extension, "cancel");
  // Another PR's details never show this confirmation.
  const other = buildPanel({ groups, loaded: true, open: "o/r#1", pending }).blocks;
  assert.ok(!other.some((block) => block.id === "detail-confirm"));
  assert.ok(other.some((block) => block.id === "detail-actions"));
});

test("a blocked PR with all-green checks can't be merged (ledger#341)", () => {
  const blocked = toPr(node({ mergeStateStatus: "BLOCKED", baseRefName: "main", reviewDecision: "APPROVED" }));
  assert.match(blocked.blocker, /rules block it/);
  assert.equal(rowFor(blocked).badge, "Blocked");
  assert.ok(!rowFor(blocked).menu.some((item) => item.title === "Merge (squash)…"));

  const waiting = withRequired(blocked, ["ci", "Cloudflare Pages"]);
  assert.equal(waiting.checks, "pending");
  assert.equal(rowFor(waiting).dot, "yellow");
  assert.equal(checksLabel(waiting), "1 passed · 1 expected");
  assert.equal(waiting.blocker, "Required checks never reported: Cloudflare Pages.");
  assert.equal(withRequired(blocked, ["ci"]), blocked);
  assert.equal(toPr(node({ mergeStateStatus: "BEHIND" })).blocker, "It is behind its base branch.");
});

test("fetchPrs asks for required checks only for blocked PRs, once per branch", async () => {
  const asked = [];
  const gh = async (args) => {
    if (args[1] === "graphql") {
      const nodes = [node({ number: 1, mergeStateStatus: "BLOCKED", baseRefName: "main" }), node({ number: 2, mergeStateStatus: "CLEAN", baseRefName: "main" })];
      return JSON.stringify({ data: { review: { nodes: [] }, r0: { pullRequests: { nodes } } } });
    }
    asked.push(args[1]);
    return JSON.stringify([{ type: "deletion" }, { type: "required_status_checks", parameters: { required_status_checks: [{ context: "Cloudflare Pages" }] } }]);
  };
  const cache = new Map();
  const { groups } = await fetchPrs(REPOS, gh, cache);
  assert.deepEqual(groups[0].prs.map((pr) => pr.checks), ["pending", "pass"]);
  await fetchPrs(REPOS, gh, cache);
  assert.deepEqual(asked, ["repos/o/r/rules/branches/main"]);
  assert.deepEqual(await requiredChecks("o/x", "main", async () => { throw new Error("404"); }, new Map()), []);
});

test("parseTarget refuses malformed client data", () => {
  assert.deepEqual(parseTarget({ repo: "o/r", number: 7, head: HEAD }), { repo: "o/r", number: 7, head: HEAD });
  assert.equal(parseTarget({ repo: "o/r; rm -rf", number: 7, head: HEAD }), null);
  assert.equal(parseTarget({ repo: "o/r", number: "7", head: HEAD }), null);
  assert.equal(parseTarget({ repo: "o/r", number: 7, head: "main" }), null);
  assert.equal(parseTarget({ repo: "o/..", number: 7, head: HEAD }), null);
  assert.equal(parseTarget({ repo: "./r", number: 7, head: HEAD }), null);
  assert.equal(parseTarget({ repo: "my.org/r", number: 7, head: HEAD }), null);
  assert.ok(parseTarget({ repo: "o/my.repo", number: 7, head: HEAD }));
  assert.equal(parseTarget(undefined), null);
});

test("carryOut merges only the same commit, freshly checked", async () => {
  const pending = { kind: "merge", repo: "o/r", number: 7, head: HEAD };

  const ok = fakeGh({ repo: [node()] });
  assert.match(await carryOut(pending, REPOS, ok.gh), /Merged o\/r#7/);
  assert.deepEqual(ok.calls, [["pr", "merge", "7", "-R", "o/r", "--squash", "--match-head-commit", HEAD]]);

  const moved = fakeGh({ repo: [node({ headRefOid: "b".repeat(40) })] });
  await assert.rejects(carryOut(pending, REPOS, moved.gh), /new commits/);
  assert.equal(moved.calls.length, 0);

  const blocked = fakeGh({ repo: [node({ isDraft: true })] });
  await assert.rejects(carryOut(pending, REPOS, blocked.gh), /draft/);
  assert.equal(blocked.calls.length, 0);

  const gone = fakeGh({});
  await assert.rejects(carryOut(pending, REPOS, gone.gh), /no longer/);
});

test("carryOut re-runs only the workflow runs behind the PR's failing checks", async () => {
  const pending = { kind: "rerun", repo: "o/r", number: 7, head: HEAD };
  const inRun = (id) => ({ checkSuite: { workflowRun: { databaseId: id, workflow: { id: `W${id}` } } } });
  const checks = [
    run("build", "FAILURE", inRun(11)),
    run("test", "TIMED_OUT", inRun(11)),
    run("lint", "CANCELLED", inRun(12)),
    run("e2e", "SUCCESS", inRun(13)),
    run("external", "FAILURE"),
  ];
  const repo = [node({ commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: checks } } } }] } })];
  const { gh, calls } = fakeGh({ repo });
  assert.equal(await carryOut(pending, REPOS, gh), "Re-running 2 failed workflow runs on o/r#7.");
  assert.deepEqual(calls, [
    ["run", "rerun", "11", "-R", "o/r", "--failed"],
    ["run", "rerun", "12", "-R", "o/r", "--failed"],
  ]);
});

test("a PR behind its base branch offers Update branch, first", () => {
  const behind = toPr(node({ mergeStateStatus: "BEHIND" }));
  const buttons = detailBlocks(behind).find((block) => block.id === "detail-actions").items;
  assert.equal(buttons[0].title, "Update branch");
  assert.equal(buttons[0].style, "primary");
  assert.ok(rowFor(behind).menu.some((item) => item.title === "Update branch"));
  assert.ok(!rowFor(toPr(node({ mergeStateStatus: "CLEAN" }))).menu.some((item) => item.title === "Update branch"));
});

test("carryOut updates the branch only while it is still behind, on the same commit", async () => {
  const pending = { kind: "update", repo: "o/r", number: 7, head: HEAD };
  const behind = fakeGh({ repo: [node({ mergeStateStatus: "BEHIND" })] });
  assert.equal(await carryOut(pending, REPOS, behind.gh), "Updating o/r#7 with its base branch.");
  assert.deepEqual(behind.calls, [["api", "--method", "PUT", "repos/o/r/pulls/7/update-branch", "-f", `expected_head_sha=${HEAD}`]]);

  const current = fakeGh({ repo: [node({ mergeStateStatus: "CLEAN" })] });
  await assert.rejects(carryOut(pending, REPOS, current.gh), /not behind/);
  assert.equal(current.calls.length, 0);

  const moved = fakeGh({ repo: [node({ mergeStateStatus: "BEHIND", headRefOid: "b".repeat(40) })] });
  await assert.rejects(carryOut(pending, REPOS, moved.gh), /new commits/);
  assert.equal(moved.calls.length, 0);
});

test("carryOut refuses an action it doesn't know instead of approving", async () => {
  const asked = fakeGh({ repo: [node()], review: [node()] });
  await assert.rejects(carryOut({ kind: "close", repo: "o/r", number: 7, head: HEAD }, REPOS, asked.gh), /Unknown action/);
  assert.equal(asked.calls.length, 0);
});

test("carryOut approves only PRs waiting on your review", async () => {
  const pending = { kind: "approve", repo: "o/r", number: 7, head: HEAD };
  const asked = fakeGh({ repo: [node()], review: [node()] });
  assert.equal(await carryOut(pending, REPOS, asked.gh), "Approved o/r#7.");
  assert.deepEqual(asked.calls, [["api", "--method", "POST", "repos/o/r/pulls/7/reviews", "-f", "event=APPROVE", "-f", `commit_id=${HEAD}`]]);

  const own = fakeGh({ repo: [node()] });
  await assert.rejects(carryOut(pending, REPOS, own.gh), /not waiting on your review/);
  assert.equal(own.calls.length, 0);

  const done = fakeGh({ repo: [node({ latestOpinionatedReviews: { nodes: [{ viewerDidAuthor: true, state: "APPROVED", commit: { oid: HEAD } }] } })], review: [node()] });
  await assert.rejects(carryOut(pending, REPOS, done.gh), /already approved/);
  assert.equal(done.calls.length, 0);
});

test("a Confirm tap acts only on the exact merge or approval waiting for you", () => {
  const pending = { kind: "merge", repo: "o/r", number: 7, head: HEAD, ticket: "t1" };
  assert.ok(confirms(pending, { ...pending }));
  assert.ok(!confirms(pending, { ...pending, ticket: "t0" }));
  assert.ok(!confirms(pending, { ...pending, ticket: undefined }));
  assert.ok(!confirms({ ...pending, ticket: undefined }, { ...pending, ticket: undefined }));
  assert.ok(!confirms(null, { ...pending }));
  assert.ok(!confirms(pending, undefined));
  assert.ok(!confirms(pending, { ...pending, number: 8 }));
  assert.ok(!confirms(pending, { ...pending, kind: "approve" }));
  assert.ok(!confirms(pending, { ...pending, head: "b".repeat(40) }));
});

test("fetchPrs says when it hit a limit instead of dropping pull requests silently", async () => {
  const gh = async () =>
    JSON.stringify({ data: { review: { pageInfo: { hasNextPage: true }, nodes: [] }, r0: { pullRequests: { pageInfo: { hasNextPage: true }, nodes: [node()] } } } });
  const many = [...REPOS, ...Array.from({ length: MAX_REPOS }, (_, i) => ({ repo: `o/x${i}`, title: `X${i}` }))];
  const { groups, problems } = await fetchPrs(many, gh);
  assert.equal(groups.length, MAX_REPOS);
  assert.deepEqual(problems, [
    "Showing the first 50 pull requests waiting on your review.",
    "Showing the 50 most recently updated open pull requests of o/r.",
    `Showing the first ${MAX_REPOS} of your ${many.length} GitHub repositories.`,
  ]);
});

test("buildPanel stays under Ghostex's 64 KiB panel limit and says what it left out", () => {
  const many = (repo) =>
    Array.from({ length: 50 }, (_, i) => toPr(node({ number: i + 1, title: `${"Long title ".repeat(17)}${i}`, repository: { nameWithOwner: repo } })));
  const groups = ["o/a", "o/b", "o/c"].map((repo) => ({ repo, title: repo, prs: many(repo) }));
  const open = "o/c#50";
  const doc = buildPanel({ groups, loaded: true, open });
  assert.ok(new TextEncoder().encode(JSON.stringify(doc)).length <= 64 * 1024);
  const text = JSON.stringify(doc);
  assert.match(text, /Showing \d+ of 150 pull requests, to fit the panel/);
  // The PR you expanded stays, with its details.
  assert.ok(doc.blocks.some((block) => block.id === "detail-actions"));
  assert.match(text, /#50 /);
});

test("a PR with more checks than one page uses GitHub's overall result", () => {
  const paged = (state) =>
    toPr(node({ commits: { nodes: [{ commit: { statusCheckRollup: { state, contexts: { pageInfo: { hasNextPage: true }, nodes: [run("ci", "SUCCESS")] } } } }] } }));
  const failing = paged("FAILURE");
  assert.equal(failing.checks, "fail");
  assert.ok(failing.blocker);
  assert.ok(!rowFor(failing).menu.some((item) => item.title.startsWith("Merge")));
  assert.equal(paged("PENDING").checks, "pending");
  assert.equal(paged("PENDING").blocker, "Checks are still running.");
  assert.equal(paged("SUCCESS").checks, "pass");
  const checks = detailBlocks(paged("SUCCESS")).find((block) => block.id === "detail-checks");
  assert.match(checks.title, /first 100 checks/);
});

test("projectRepos keeps a repo once whatever the casing of its remote", async () => {
  const remotes = { "/a": "https://github.com/Acme/App.git", "/b": "git@github.com:acme/app.git" };
  const repos = await projectRepos([{ title: "A", path: "/a" }, { title: "B", path: "/b" }], async (path) => remotes[path]);
  assert.deepEqual(repos, [{ repo: "Acme/App", title: "A" }]);
});

test("requiredChecks asks GitHub once for a branch, however many PRs ask at the same time", async () => {
  let calls = 0;
  const gh = async () => {
    calls++;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return JSON.stringify([{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "ci" }] } }]);
  };
  const cache = new Map();
  const results = await Promise.all(Array.from({ length: 10 }, () => requiredChecks("o/r", "main", gh, cache)));
  assert.equal(calls, 1);
  assert.ok(results.every((names) => names.length === 1 && names[0] === "ci"));
  // A failed read isn't cached: the next lookup asks again.
  const failing = new Map();
  await requiredChecks("o/x", "main", async () => { throw new Error("404"); }, failing);
  assert.equal(failing.size, 0);
});

test("buildPanel keeps as many PRs as fit when not even one per project does", () => {
  const groups = Array.from({ length: 50 }, (_, g) => {
    const repo = `${"o".repeat(39)}/${"r".repeat(97)}${String(g).padStart(2, "0")}`;
    const pr = toPr(node({ title: "t".repeat(190), url: `https://github.com/${repo}/pull/7`, repository: { nameWithOwner: repo } }));
    return { repo, title: "p".repeat(190), prs: [{ ...pr, requested: true }] };
  });
  const doc = buildPanel({ groups, loaded: true });
  const text = JSON.stringify(doc);
  assert.ok(new TextEncoder().encode(text).length <= 64 * 1024);
  assert.doesNotMatch(text, /No open pull requests/);
  const shown = Number(text.match(/Showing (\d+) of 50 pull requests/)[1]);
  assert.ok(shown > 0 && shown < 50);
});

test("a repo reached under two names (renamed or transferred) shows once", async () => {
  const gh = async () =>
    JSON.stringify({
      data: {
        review: { nodes: [] },
        r0: { nameWithOwner: "new/app", pullRequests: { nodes: [node({ repository: { nameWithOwner: "new/app" } })] } },
        r1: { nameWithOwner: "new/app", pullRequests: { nodes: [node({ repository: { nameWithOwner: "new/app" } })] } },
      },
    });
  const { groups } = await fetchPrs([{ repo: "old/app", title: "Old" }, { repo: "new/app", title: "New" }], gh, new Map());
  assert.equal(groups.filter((group) => group.prs.length > 0).length, 1);
  const doc = buildPanel({ groups, loaded: true, open: "new/app#7" });
  const ids = doc.blocks.map((block) => block.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("clipping a long title never splits an emoji in half", () => {
  const pr = toPr(node({ title: `${"a".repeat(195)}🚀🚀🚀` }));
  const { title } = rowFor(pr);
  assert.ok(title.isWellFormed());
  assert.ok([...title].length <= 200);
});

test("a PR asking for your review again after new commits offers Approve again", () => {
  const stale = { ...toPr(node({ latestOpinionatedReviews: { nodes: [{ viewerDidAuthor: true, state: "APPROVED", commit: { oid: "b".repeat(40) } }] } })), requested: true };
  assert.ok(rowFor(stale).menu.some((item) => item.title === "Approve…"));
});

test("requiredChecks runs at most 4 gh lookups at once", async () => {
  let active = 0;
  let most = 0;
  const gh = async () => {
    most = Math.max(most, ++active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    return "[]";
  };
  await Promise.all(Array.from({ length: 12 }, (_, i) => requiredChecks("o/r", `b${i}`, gh, new Map())));
  assert.ok(most <= 4, `ran ${most} at once`);
});

test("Confirm carries the commit you chose, even after GitHub reports a newer one", () => {
  const pr = toPr(node({ headRefOid: "b".repeat(40) }));
  const pending = { kind: "merge", repo: "o/r", number: 7, head: HEAD };
  const confirm = detailBlocks(pr, pending).find((block) => block.id === "detail-confirm");
  assert.equal(confirm.items[0].action.extension.data.head, HEAD);
});

test("a check result GitHub adds later counts as pending, not failed", () => {
  const pr = toPr(node({ commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [run("new", "SOMETHING_NEW")] } } } }] } }));
  assert.equal(pr.list[0].state, "pending");
  assert.equal(pr.checks, "pending");
  assert.ok(pr.blocker);
  assert.ok(!rowFor(pr).menu.some((item) => item.title === "Re-run failed checks"));
  for (const conclusion of ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "STARTUP_FAILURE"]) {
    assert.equal(summarize([run("x", conclusion)]).checks, "fail", conclusion);
  }
});

test("the review search lists the most recently updated PRs first", async () => {
  let review;
  await fetchPrs(REPOS, async (args) => {
    review = args.find((arg) => arg.startsWith("review="));
    return JSON.stringify({ data: { review: { nodes: [] }, r0: { pullRequests: { nodes: [] } } } });
  }, new Map());
  assert.match(review, /sort:updated-desc/);
});

test("Re-run is offered only when a failing check has an Actions run it can re-run", () => {
  const withChecks = (nodes, extra = {}) =>
    toPr(node({ commits: { nodes: [{ commit: { statusCheckRollup: { ...extra, contexts: { ...extra.contexts, nodes } } } }] } }));
  const rerun = (pr) => rowFor(pr).menu.some((item) => item.title === "Re-run failed checks");
  const actionsRun = { checkSuite: { workflowRun: { databaseId: 11, workflow: { id: "W" } } } };
  assert.ok(rerun(withChecks([run("build", "FAILURE", actionsRun)])));
  // A failure from another service, or one past the first page of checks: nothing to re-run here.
  assert.ok(!rerun(withChecks([run("external", "FAILURE")])));
  const pastFirstPage = withChecks([run("build", "SUCCESS", actionsRun)], { state: "FAILURE", contexts: { pageInfo: { hasNextPage: true } } });
  assert.equal(pastFirstPage.checks, "fail");
  assert.ok(!rerun(pastFirstPage));
});

test("fetchPrs asks GitHub about 5 repos per call, so no answer outgrows gh's output cap", async () => {
  const repos = Array.from({ length: 12 }, (_, i) => ({ repo: `o/r${i}`, title: `P${i}` }));
  const calls = [];
  const gh = async (args) => {
    const query = args.find((arg) => arg.startsWith("query="));
    const review = args.some((arg) => arg.startsWith("review="));
    const names = [...query.matchAll(/(r\d+): repository\(owner: "o", name: "(r\d+)"\)/g)];
    calls.push({ review, aliases: names.map((m) => m[1]) });
    const data = review ? { review: { nodes: [] } } : {};
    for (const [, alias, name] of names) {
      data[alias] = { nameWithOwner: `o/${name}`, pullRequests: { nodes: [node({ repository: { nameWithOwner: `o/${name}` } })] } };
    }
    return JSON.stringify({ data });
  };
  const { groups, problems } = await fetchPrs(repos, gh, new Map());
  // The batches run in parallel: put them back in order before comparing.
  calls.sort((a, b) => Number(a.aliases[0].slice(1)) - Number(b.aliases[0].slice(1)));
  assert.deepEqual(calls.map((call) => call.aliases.length), [5, 5, 2]);
  assert.deepEqual(calls.map((call) => call.review), [true, false, false]);
  assert.deepEqual(calls.flatMap((call) => call.aliases), repos.map((_, i) => `r${i}`));
  assert.equal(groups.length, 12);
  assert.ok(groups.every((group, i) => group.repo === `o/r${i}` && group.prs.length === 1));
  assert.deepEqual(problems, []);
});

test("one batch of repos failing doesn't lose the others", async () => {
  const repos = Array.from({ length: 7 }, (_, i) => ({ repo: `o/r${i}`, title: `P${i}` }));
  const gh = async (args) => {
    if (!args.some((arg) => arg.startsWith("review="))) throw new Error("HTTP 502");
    const data = { review: { nodes: [] } };
    for (let i = 0; i < 5; i++) data[`r${i}`] = { pullRequests: { nodes: [] } };
    return JSON.stringify({ data });
  };
  const { groups, problems } = await fetchPrs(repos, gh, new Map());
  assert.equal(groups.length, 7);
  assert.ok(problems.some((problem) => problem.includes("HTTP 502")));
});

test("a check waiting on someone's approval reads as awaiting approval, not running", () => {
  const pr = toPr(node({ commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [run("ci", "SUCCESS"), { __typename: "CheckRun", name: "deploy", status: "WAITING" }] } } } }] } }));
  assert.equal(pr.checks, "pending");
  assert.equal(checksLabel(pr), "1 passed · 1 awaiting approval");
  assert.equal(pr.blocker, "A check is waiting for someone's approval.");
});

test("repoFromRemote takes only names GitHub allows", () => {
  assert.equal(repoFromRemote("https://github.com/acme.corp/app.git"), null);
  assert.equal(repoFromRemote("git@github.com:acme/..git"), null);
  assert.equal(repoFromRemote("git@github.com:acme/my.app.git"), "acme/my.app");
});


test("the first batch failing keeps the later batches' repos", async () => {
  const repos = Array.from({ length: 7 }, (_, i) => ({ repo: `o/r${i}`, title: `P${i}` }));
  const gh = async (args) => {
    if (args.some((arg) => arg.startsWith("review="))) throw new Error("HTTP 502");
    return JSON.stringify({ data: { r5: { pullRequests: { nodes: [node({ number: 5 })] } }, r6: { pullRequests: { nodes: [] } } } });
  };
  const { groups, problems } = await fetchPrs(repos, gh, new Map());
  assert.deepEqual(groups.find((g) => g.repo === "o/r5").prs.map((pr) => pr.number), [5]);
  assert.ok(problems.some((problem) => problem.includes("HTTP 502")));
  await assert.rejects(fetchPrs(repos, async () => { throw new Error("HTTP 502"); }, new Map()), /HTTP 502/);
});

test("a renamed repo keeps the lookup that worked, even when the failed one came first", async () => {
  const repos = [{ repo: "new/app", title: "New" }, ...[1, 2, 3, 4].map((i) => ({ repo: `o/r${i}`, title: `P${i}` })), { repo: "old/app", title: "Old" }];
  const gh = async (args) => {
    if (args.some((arg) => arg.startsWith("review="))) throw new Error("HTTP 502");
    return JSON.stringify({ data: { r5: { nameWithOwner: "new/app", pullRequests: { nodes: [node({ number: 5 })] } } } });
  };
  const { groups } = await fetchPrs(repos, gh, new Map());
  const app = groups.filter((g) => g.repo.endsWith("/app"));
  assert.deepEqual(app.map((g) => g.prs.map((pr) => pr.number)), [[5]]);
});

test("a draft PR is not offered for approval, and carryOut refuses to approve one", async () => {
  const titles = (pr) => rowFor(pr).menu.map((item) => item.title);
  assert.ok(!titles({ ...toPr(node({ isDraft: true })), requested: true }).includes("Approve…"));
  const draft = fakeGh({ repo: [node({ isDraft: true })], review: [node({ isDraft: true })] });
  await assert.rejects(carryOut({ kind: "approve", repo: "o/r", number: 7, head: HEAD }, REPOS, draft.gh), /draft/);
  assert.equal(draft.calls.length, 0);
});

test("projectRepos looks up project remotes in parallel and still keeps the first project's name", async () => {
  let running = 0;
  let most = 0;
  const remoteOf = async (path) => {
    running++;
    most = Math.max(most, running);
    await new Promise((resolve) => setTimeout(resolve, path === "/a" ? 10 : 1));
    running--;
    return "git@github.com:o/r.git";
  };
  const repos = await projectRepos([{ title: "First", path: "/a" }, { title: "Second", path: "/b" }, { title: "Third", path: "/c" }], remoteOf);
  assert.ok(most > 1);
  assert.deepEqual(repos, [{ repo: "o/r", title: "First" }]);
});

test("merge is offered only in the merge states GitHub calls mergeable", () => {
  for (const state of ["CLEAN", "HAS_HOOKS", "UNSTABLE"]) assert.equal(toPr(node({ mergeStateStatus: state })).blocker, null, state);
  for (const state of ["UNKNOWN", "DIRTY", "DRAFT", null]) assert.ok(toPr(node({ mergeStateStatus: state })).blocker, String(state));
});

// ---- Approve and re-run checks ------------------------------------------------------------
// A PR blocked by a required check posted by a GitHub App (so no Actions run), where the run that
// has to go again (a review workflow) had passed.
const inRun = (id, workflow) => ({ checkSuite: { status: "COMPLETED", createdAt: new Date().toISOString(), workflowRun: { databaseId: id, workflow: { id: `W${id}`, name: workflow } } } });
const FIXTURE_BLOCKED = () => [
  run("Build & test", "SUCCESS", inRun(101, "CI")),
  run("Secrets scan", "SUCCESS", inRun(101, "CI")),
  run("SAST", "SUCCESS", inRun(102, "Security")),
  run("Review bot (external)", "SUCCESS", inRun(104, "Code Review")),
  run("Approval gate", "FAILURE"),
];
const withChecks = (nodes, extra = {}) => node({ mergeStateStatus: "BLOCKED", viewerDidAuthor: false, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes } } } }] }, ...extra });
const blockedPr = (extra) => withChecks(FIXTURE_BLOCKED(), extra);
const titles = (pr) => rowFor(pr).menu.map((item) => item.title);
const AR = { kind: "approve-rerun", repo: "o/r", number: 7, head: HEAD };
const RR = { ...AR, kind: "rerun-all" };
// A pending action as the panel saves it at tap time: the runs and workflows the confirmation names.
const pin = (base, n) => {
  const plan = approvalPlan(toPr(n));
  return { ...base, runs: runKey(plan.runs), names: plan.names, fallback: plan.fallback };
};
const APPROVE_CALL = ["api", "--method", "POST", "repos/o/r/pulls/7/reviews", "-f", "event=APPROVE", "-f", `commit_id=${HEAD}`];
const APPROVED = { latestOpinionatedReviews: { nodes: [{ viewerDidAuthor: true, state: "APPROVED", commit: { oid: HEAD } }] } };

test("blocked by a check with no run, not approved yet: one button that approves and re-runs", async () => {
  const pr = toPr(blockedPr());
  assert.deepEqual(titles(pr).filter((t) => /pprove|Re-run/.test(t)), ["Approve and re-run checks…"]);
  const { gh, calls } = fakeGh({ repo: [blockedPr()] });
  assert.match(await carryOut(pin(AR, blockedPr()), REPOS, gh), /Approved o\/r#7 and re-running 1 workflow run/);
  assert.deepEqual(calls, [APPROVE_CALL, ["run", "rerun", "104", "-R", "o/r"]]);
});

test("the confirm question says it approves and re-runs", () => {
  const block = detailBlocks(toPr(blockedPr()), AR).find((b) => b.id === "detail-confirm");
  assert.match(block.title, /Approve #7 and re-run/);
  assert.equal(block.items[0].action.extension.data.kind, "approve-rerun");
});

test("already approved at this commit: Re-run checks, and no second approval", async () => {
  const node23 = blockedPr(APPROVED);
  assert.deepEqual(titles(toPr(node23)).filter((t) => /pprove|Re-run/.test(t)), ["Re-run checks"]);
  const { gh, calls } = fakeGh({ repo: [node23] });
  await carryOut(pin(RR, node23), REPOS, gh);
  assert.deepEqual(calls, [["run", "rerun", "104", "-R", "o/r"]]);
  const forged = fakeGh({ repo: [node23] });
  await assert.rejects(carryOut(AR, REPOS, forged.gh), /already approved/);
  assert.equal(forged.calls.length, 0);
  // an approval of an older commit doesn't count
  const old = blockedPr({ latestOpinionatedReviews: { nodes: [{ viewerDidAuthor: true, state: "APPROVED", commit: { oid: "c".repeat(40) } }] } });
  assert.ok(titles(toPr(old)).includes("Approve and re-run checks…"));
});

test("your own PR, a draft, and an unknown author get neither button, and carryOut refuses", async () => {
  for (const extra of [{ viewerDidAuthor: true }, { viewerDidAuthor: undefined }, { isDraft: true }]) {
    const n = blockedPr(extra);
    assert.ok(!titles(toPr(n)).some((t) => /Approve and re-run|Re-run checks/.test(t)), JSON.stringify(extra));
    const { gh, calls } = fakeGh({ repo: [n] });
    await assert.rejects(carryOut(AR, REPOS, gh));
    await assert.rejects(carryOut(RR, REPOS, gh));
    assert.equal(calls.length, 0);
  }
});

test("a head that changed since the confirmation is refused before anything is approved", async () => {
  const { gh, calls } = fakeGh({ repo: [blockedPr({ headRefOid: "b".repeat(40) })] });
  await assert.rejects(carryOut(AR, REPOS, gh), /new commits/);
  assert.equal(calls.length, 0);
});

test("when the approval fails nothing is re-run", async () => {
  const { gh, calls } = fakeGh({ repo: [blockedPr()] });
  const failing = async (args) => {
    if (args[1] === "graphql") return gh(args);
    calls.push(args);
    if (args[0] === "api") throw new Error("approval refused");
    return "";
  };
  await assert.rejects(carryOut(pin(AR, blockedPr()), REPOS, failing), /approval refused/);
  assert.deepEqual(calls, [APPROVE_CALL]);
});

test("when the re-run fails after the approval, the message says the approval went through", async () => {
  const { gh, calls } = fakeGh({ repo: [blockedPr()] });
  const failing = async (args) => {
    if (args[0] === "run") { calls.push(args); throw new Error("boom"); }
    return gh(args);
  };
  await assert.rejects(carryOut(pin(AR, blockedPr()), REPOS, failing), (e) => /Approved o\/r#7, but .*re-run.*did not/i.test(e.message) && /approval went through/i.test(e.message) && /boom/.test(e.message));
  assert.deepEqual(calls, [APPROVE_CALL, ["run", "rerun", "104", "-R", "o/r"]]);
});

test("no Actions runs to re-run: a blocked PR keeps plain Approve (requested or not), and Re-run checks needs a run", async () => {
  const only = withChecks([run("Approval gate", "FAILURE")]);
  const shown = (n, extra = {}) => titles({ ...toPr(n), ...extra }).filter((t) => /pprove|Re-run/.test(t));
  assert.deepEqual(shown(only, { requested: true }), ["Approve…"]);
  assert.deepEqual(shown(only), ["Approve…"]);
  assert.deepEqual(shown(withChecks([run("Approval gate", "FAILURE")], APPROVED)), []);
  const { gh, calls } = fakeGh({ repo: [only] });
  await assert.rejects(carryOut(AR, REPOS, gh), /nothing to re-run/);
  assert.equal(calls.length, 0);
  // the plain approval itself works without a review request, and is refused when not blocked
  const plain = fakeGh({ repo: [only] });
  assert.equal(await carryOut({ ...AR, kind: "approve" }, REPOS, plain.gh), "Approved o/r#7.");
  assert.deepEqual(plain.calls, [APPROVE_CALL]);
  const clean = fakeGh({ repo: [node({ viewerDidAuthor: false })] });
  await assert.rejects(carryOut({ ...AR, kind: "approve" }, REPOS, clean.gh), /not waiting on your review/);
});

test("review runs are picked by workflow or check name; else every completed run; in-progress runs are skipped", async () => {
  const rerunsOf = async (checks) => {
    const { gh, calls } = fakeGh({ repo: [withChecks(checks, APPROVED)] });
    await carryOut(pin(RR, withChecks(checks, APPROVED)), REPOS, gh);
    return calls.map((c) => c[2]);
  };
  // by workflow name, case-insensitive; two checks of one run re-run it once
  assert.deepEqual(await rerunsOf([run("a", "SUCCESS", inRun(1, "Code REVIEW")), run("b", "SUCCESS", inRun(1, "Code REVIEW")), run("c", "SUCCESS", inRun(2, "CI")), run("x", "FAILURE")]), ["1"]);
  // by check name
  assert.deepEqual(await rerunsOf([run("ai review", "SUCCESS", inRun(1, "CI")), run("c", "SUCCESS", inRun(2, "Other")), run("x", "FAILURE")]), ["1"]);
  // none match: all completed, the running one skipped
  assert.deepEqual(await rerunsOf([run("a", "SUCCESS", inRun(1, "CI")), run("b", "FAILURE", inRun(2, "Sec")), { __typename: "CheckRun", name: "c", status: "IN_PROGRESS", ...inRun(3, "Slow") }, run("x", "FAILURE")]), ["1", "2"]);
  // a run with one check still going is in progress as a whole
  assert.deepEqual(await rerunsOf([run("a", "SUCCESS", inRun(1, "CI")), { __typename: "CheckRun", name: "b", status: "QUEUED", ...inRun(1, "CI") }, run("d", "SUCCESS", inRun(2, "Sec")), run("x", "FAILURE")]), ["2"]);
  // the review run is still going: don't fall back to the others
  const going = withChecks([{ __typename: "CheckRun", name: "r", status: "IN_PROGRESS", ...inRun(1, "Review") }, run("c", "SUCCESS", inRun(2, "CI")), run("x", "FAILURE")], APPROVED);
  assert.ok(!titles(toPr(going)).includes("Re-run checks"));
  const none = fakeGh({ repo: [going] });
  await assert.rejects(carryOut(RR, REPOS, none.gh));
  assert.equal(none.calls.length, 0);
});

test("forged actions: unblocked PR, unknown kind, mismatched confirm", async () => {
  const clean = fakeGh({ repo: [node({ viewerDidAuthor: false })] });
  await assert.rejects(carryOut(AR, REPOS, clean.gh), /not blocked/);
  await assert.rejects(carryOut(RR, REPOS, clean.gh));
  const other = fakeGh({ repo: [blockedPr()] });
  await assert.rejects(carryOut({ ...AR, kind: "approve-rerun-now" }, REPOS, other.gh), /Unknown action/);
  assert.equal(clean.calls.length + other.calls.length, 0);
  assert.equal(confirms(AR, { ...AR, kind: "approve" }), false);
  assert.equal(confirms(AR, { ...AR, kind: "rerun-all" }), false);
  assert.equal(confirms({ ...AR, ticket: "t1" }, { ...AR, ticket: "t1" }), true);
  // failing on a check with no run is not enough without BLOCKED (an optional check on a mergeable PR)
  for (const state of ["CLEAN", "UNSTABLE", "UNKNOWN"]) {
    const n = blockedPr({ mergeStateStatus: state });
    assert.ok(!titles(toPr(n)).some((t) => /pprove|Re-run checks/.test(t)), state);
    await assert.rejects(carryOut(AR, REPOS, fakeGh({ repo: [n] }).gh));
  }
});

test("blocked with nothing failing or missing: plain Approve only, never approve-and-re-run", async () => {
  const green = withChecks([run("ci", "SUCCESS", inRun(1, "CI"))]);
  assert.deepEqual(titles(toPr(green)).filter((t) => /pprove|Re-run/.test(t)), ["Approve…"]);
  const { gh, calls } = fakeGh({ repo: [green] });
  await assert.rejects(carryOut(AR, REPOS, gh));
  assert.equal(calls.length, 0);
  // already approved: no Re-run checks either
  assert.deepEqual(titles(toPr(withChecks([run("ci", "SUCCESS", inRun(1, "CI"))], APPROVED))).filter((t) => /pprove|Re-run/.test(t)), []);
});

test("a missing required check counts: from rulesets or from classic branch protection", async () => {
  const green = (extra) => withChecks([run("ci", "SUCCESS", inRun(1, "CI"))], extra);
  // classic protection arrives with the PR query itself
  const classic = green({ baseRefName: "main", baseRef: { branchProtectionRule: { requiredStatusCheckContexts: ["Approval gate"] } } });
  const { gh } = fakeGh({ repo: [classic] });
  const got = (await fetchPrs(REPOS, gh)).groups[0].prs[0];
  assert.ok(got.list.some((c) => c.expected && c.name === "Approval gate"));
  assert.deepEqual(titles(got).filter((t) => /pprove|Re-run/.test(t)), ["Approve and re-run checks…"]);
});

test("a viewer without write access gets no approve-and-re-run or Re-run checks", async () => {
  const read = blockedPr({ repository: { nameWithOwner: "o/r", viewerPermission: "READ" } });
  assert.ok(!titles(toPr(read)).some((t) => /and re-run|Re-run checks/.test(t)));
  const { gh, calls } = fakeGh({ repo: [read] });
  await assert.rejects(carryOut(AR, REPOS, gh), /write access/);
  assert.equal(calls.length, 0);
  for (const level of ["WRITE", "MAINTAIN", "ADMIN"]) {
    assert.ok(titles(toPr(blockedPr({ repository: { nameWithOwner: "o/r", viewerPermission: level } }))).includes("Approve and re-run checks…"), level);
  }
});

test('"preview" is not a review; a workflow name with "review" is', () => {
  const picked = (checks) => rerunnable(toPr(withChecks([...checks, run("x", "FAILURE")]))).runs;
  assert.deepEqual(picked([run("a", "SUCCESS", inRun(1, "Deploy Preview")), run("b", "SUCCESS", inRun(2, "CI"))]), [1, 2]);
  assert.deepEqual(picked([run("a", "SUCCESS", inRun(1, "Deploy Preview")), run("b", "SUCCESS", inRun(2, "Code Review"))]), [2]);
  assert.deepEqual(picked([run("a", "SUCCESS", inRun(1, "Deploy Preview")), run("Review bot", "SUCCESS", inRun(2, "CI"))]), [2]);
});

test("a comment after your approval doesn't hide the approval; an older commit's approval doesn't count", () => {
  // latestOpinionatedReviews holds only approvals and change requests, and only yours is read
  const theirs = { viewerDidAuthor: false, state: "APPROVED", commit: { oid: HEAD } };
  assert.equal(toPr(blockedPr({ latestOpinionatedReviews: { nodes: [theirs] } })).myReview, null);
  assert.equal(toPr(blockedPr(APPROVED)).myReview, "APPROVED");
  assert.equal(toPr(blockedPr({ latestOpinionatedReviews: { nodes: [theirs, ...APPROVED.latestOpinionatedReviews.nodes] } })).myReview, "APPROVED");
});

test("runs that can't be re-run safely are left out: old, unfinished suite, checks past page one, no review run", () => {
  const old = (id, name) => ({ checkSuite: { status: "COMPLETED", createdAt: "2020-01-01T00:00:00Z", workflowRun: { databaseId: id, workflow: { id: `W${id}`, name } } } });
  const open = (id, name) => ({ checkSuite: { status: "IN_PROGRESS", createdAt: new Date().toISOString(), workflowRun: { databaseId: id, workflow: { id: `W${id}`, name } } } });
  const picked = (checks, extra) => rerunnable(toPr(withChecks([...checks, run("x", "FAILURE")], extra))).runs;
  assert.deepEqual(picked([run("a", "SUCCESS", old(1, "CI")), run("b", "SUCCESS", inRun(2, "Sec"))]), [2]);
  assert.deepEqual(picked([run("a", "SUCCESS", open(1, "CI")), run("b", "SUCCESS", inRun(2, "Sec"))]), [2]);
  // a review run may hide past the first 100 checks: no "everything" fallback then
  const more = { commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: true }, nodes: [run("a", "SUCCESS", inRun(1, "CI")), run("x", "FAILURE")] } } } }] } };
  assert.deepEqual(rerunnable(toPr(node({ ...more, mergeStateStatus: "BLOCKED", viewerDidAuthor: false }))).runs, []);
});

test("the confirm names the workflows and says when it falls back to every run", () => {
  const text = (n, pending) => detailBlocks(toPr(n), pin(pending, n)).find((b) => b.id === "detail-confirm-runs").text;
  assert.match(text(blockedPr(), AR), /Code Review/);
  assert.doesNotMatch(text(blockedPr(), AR), /every completed/);
  const fallback = withChecks([run("a", "SUCCESS", inRun(1, "CI")), run("b", "SUCCESS", inRun(2, "Security")), run("x", "FAILURE")], APPROVED);
  assert.match(text(fallback, RR), /every completed workflow run.*CI, Security/);
  assert.equal(detailBlocks(toPr(fallback), pin(RR, fallback)).find((b) => b.id === "detail-confirm").items[0].title, "Re-run");
});

test("one of several re-runs failing says how many went", async () => {
  const n = withChecks([run("a", "SUCCESS", inRun(1, "Review A")), run("b", "SUCCESS", inRun(2, "Review B")), run("x", "FAILURE")]);
  const { gh } = fakeGh({ repo: [n] });
  const ran = [];
  const flaky = async (args) => { if (args[0] === "run") { ran.push(args[2]); if (args[2] === "1") throw new Error("nope"); } return gh(args); };
  await assert.rejects(carryOut(pin(AR, n), REPOS, flaky), /Approved o\/r#7, but 1 of 2 workflow runs did not re-run \(1 did\).*approval went through/s);
  // it kept going after the first failure: both runs were tried
  assert.deepEqual(ran, ["1", "2"]);
});

test("a confirmed run list that changed before the tap is refused after nothing was approved", async () => {
  const { gh, calls } = fakeGh({ repo: [blockedPr()] });
  await assert.rejects(carryOut({ ...AR, runs: "999" }, REPOS, gh), /changed since you chose/);
  assert.equal(calls.length, 0);
});

// The panel taps themselves: an approval needs a confirm, a mismatched confirm does nothing,
// "Re-run checks" asks only when it would fall back to every run.
async function driven(n) {
  const { gh, calls } = fakeGh({ repo: [n] });
  const state = { ...(await fetchPrs(REPOS, gh)), loaded: true, pending: null, open: null, repos: REPOS, notice: null };
  const published = [];
  const { onAction } = panelActions(state, {
    publish: async () => published.push(JSON.stringify(buildPanel(state))),
    refresh: async () => {},
    carry: (pending) => carryOut(pending, REPOS, gh),
  });
  return { onAction, calls, state, published };
}
const TARGET = { repo: "o/r", number: 7, head: HEAD };

test("tapping Approve and re-run checks only asks; Confirm approves and re-runs; a wrong Confirm does nothing", async () => {
  const d = await driven(blockedPr());
  await d.onAction({ name: "approve-rerun", data: TARGET });
  assert.equal(d.calls.length, 0);
  assert.equal(d.state.pending.kind, "approve-rerun");
  await d.onAction({ name: "confirm", data: { ...TARGET, kind: "approve", ticket: d.state.pending?.ticket } });
  assert.equal(d.calls.length, 0);
  await d.onAction({ name: "approve-rerun", data: TARGET });
  await d.onAction({ name: "confirm", data: { ...TARGET, kind: "approve-rerun", head: "b".repeat(40), ticket: d.state.pending?.ticket } });
  assert.equal(d.calls.length, 0);
  await d.onAction({ name: "approve-rerun", data: TARGET });
  await d.onAction({ name: "confirm", data: { ...TARGET, kind: "approve-rerun", ticket: d.state.pending?.ticket } });
  assert.deepEqual(d.calls, [APPROVE_CALL, ["run", "rerun", "104", "-R", "o/r"]]);
});

test("Re-run checks runs straight away for a review run, and asks first for the every-run fallback", async () => {
  const review = await driven(blockedPr(APPROVED));
  await review.onAction({ name: "rerun-all", data: TARGET });
  assert.deepEqual(review.calls, [["run", "rerun", "104", "-R", "o/r"]]);

  const all = await driven(withChecks([run("a", "SUCCESS", inRun(1, "CI")), run("x", "FAILURE")], APPROVED));
  await all.onAction({ name: "rerun-all", data: TARGET });
  assert.equal(all.calls.length, 0);
  assert.equal(all.state.pending.kind, "rerun-all");
  await all.onAction({ name: "confirm", data: { ...TARGET, kind: "rerun-all", ticket: all.state.pending?.ticket } });
  assert.deepEqual(all.calls, [["run", "rerun", "1", "-R", "o/r"]]);
});

test("the query asks GitHub for the fields the buttons depend on", () => {
  const q = buildQuery(REPOS);
  for (const field of ["viewerDidAuthor", "viewerPermission", "latestOpinionatedReviews", "requiredStatusCheckContexts", "workflow { id name }", "status workflowRun"]) {
    assert.ok(q.includes(field), field);
  }
});

test("a PR that asks for your review gets one approve button, not two", () => {
  const both = { ...toPr(blockedPr()), requested: true };
  assert.equal(titles(both).filter((t) => /^Approve/.test(t)).length, 1);
  assert.ok(titles(both).includes("Approve and re-run checks…"));
});

// ---- Second review: fail closed, long confirms, and the rules the first tests missed ------------

test("A: a confirmed action with no saved run list, or a different one, approves and re-runs nothing", async () => {
  const n = blockedPr();
  for (const bad of [AR, { ...AR, runs: "999" }, { ...AR, runs: "" }]) {
    const { gh, calls } = fakeGh({ repo: [n] });
    await assert.rejects(carryOut(bad, REPOS, gh), /changed since you chose it, so nothing was approved or re-run/);
    assert.equal(calls.length, 0);
  }
  // the fallback (every run) re-run needs its saved list too; a review run alone may go without one
  const all = withChecks([run("a", "SUCCESS", inRun(1, "CI")), run("x", "FAILURE")], APPROVED);
  const fb = fakeGh({ repo: [all] });
  await assert.rejects(carryOut(RR, REPOS, fb.gh), /changed since/);
  assert.equal(fb.calls.length, 0);
  const review = fakeGh({ repo: [blockedPr(APPROVED)] });
  await carryOut(RR, REPOS, review.gh);
  assert.deepEqual(review.calls, [["run", "rerun", "104", "-R", "o/r"]]);
  // a pinned list the PR has since lost (a refresh moved the runs) is refused too
  const moved = fakeGh({ repo: [withChecks([run("a", "SUCCESS", inRun(1, "Review")), run("x", "FAILURE")])] });
  await assert.rejects(carryOut({ ...AR, runs: "1,2" }, REPOS, moved.gh), /changed since/);
  assert.equal(moved.calls.length, 0);
});

test("A: the same runs in another order still match", async () => {
  const n = withChecks([run("a", "SUCCESS", inRun(10, "Review A")), run("b", "SUCCESS", inRun(9, "Review B")), run("x", "FAILURE")]);
  assert.equal(runKey([10, 9]), runKey([9, 10]));
  const { gh, calls } = fakeGh({ repo: [n] });
  await carryOut({ ...AR, runs: "10,9" }, REPOS, gh).catch(() => {});
  assert.equal(calls.length, 0, "a list in the wrong order is refused, as the panel always saves it sorted");
  await carryOut({ ...AR, runs: "9,10" }, REPOS, gh);
  assert.equal(calls.length, 3);
});

test("A: a stale or forged tap asks nothing; the confirm text is the saved one", async () => {
  const d = await driven(blockedPr());
  await d.onAction({ name: "rerun-all", data: TARGET }); // not approved yet: Re-run checks isn't for this PR
  assert.equal(d.state.pending, null);
  assert.match(d.state.notice, /changed/);
  await d.onAction({ name: "confirm", data: { ...TARGET, kind: "rerun-all", ticket: d.state.pending?.ticket } });
  assert.equal(d.calls.length, 0);
  const plain = await driven(withChecks([run("ci", "SUCCESS", inRun(1, "CI"))]));
  await plain.onAction({ name: "approve-rerun", data: TARGET });
  assert.equal(plain.state.pending, null);
  assert.match(plain.state.notice, /changed/);
  assert.equal(plain.calls.length, 0);
  // the confirmation names the workflows saved at tap time, not whatever a refresh found since
  const saved = { ...AR, runs: "104", names: ["Code Review"], fallback: false };
  const other = withChecks([run("a", "SUCCESS", inRun(5, "Something Else")), run("x", "FAILURE")]);
  assert.match(detailBlocks(toPr(other), saved).find((b) => b.id === "detail-confirm-runs").text, /Code Review/);
});

test("B: many long workflow names still give a panel Ghostex accepts, with Confirm in it", () => {
  const names = Array.from({ length: 12 }, (_, i) => `Workflow number ${i} with a long review name`);
  const checks = [...names.map((w, i) => run(`c${i}`, "SUCCESS", inRun(200 + i, w))), run("x", "FAILURE")];
  const n = withChecks(checks);
  const pending = pin(AR, n);
  const blocks = detailBlocks(toPr(n), pending);
  for (const b of blocks) if (b.type === "buttons") assert.ok([...(b.title ?? "")].length <= 200, b.id);
  assert.match(blocks.find((b) => b.id === "detail-confirm-runs").text, /Workflow number 11/);
  assert.ok(blocks.find((b) => b.id === "detail-confirm").items.some((i) => i.title === "Approve and re-run"));
});

test("C: viewerDidAuthor is asked for in the PR query and in the reviews, each on its own", () => {
  const q = buildQuery(REPOS);
  assert.ok(/number title url isDraft viewerDidAuthor/.test(q), "the PR's own viewerDidAuthor");
  assert.ok(/latestOpinionatedReviews\(first: 100\) \{ nodes \{ viewerDidAuthor/.test(q), "the reviews' viewerDidAuthor");
});

test("C: only WRITE, MAINTAIN and ADMIN may approve and re-run; TRIAGE may not", () => {
  for (const level of ["TRIAGE", "READ", undefined, null]) {
    const n = blockedPr({ repository: { nameWithOwner: "o/r", viewerPermission: level } });
    assert.ok(!titles(toPr(n)).some((t) => /and re-run|Re-run checks/.test(t)), String(level));
  }
});

test("C: merge and plain Approve ask first; a tap alone changes nothing on GitHub", async () => {
  const mergeable = node({ viewerDidAuthor: false });
  const m = await driven(mergeable);
  await m.onAction({ name: "merge", data: TARGET });
  assert.equal(m.calls.length, 0);
  assert.equal(m.state.pending.kind, "merge");
  await m.onAction({ name: "confirm", data: { ...TARGET, kind: "approve", ticket: m.state.pending?.ticket } });
  assert.equal(m.calls.length, 0);
  await m.onAction({ name: "merge", data: TARGET });
  await m.onAction({ name: "confirm", data: { ...TARGET, kind: "merge", ticket: m.state.pending?.ticket } });
  assert.equal(m.calls.length, 1);
  const a = await driven(withChecks([run("Approval gate", "FAILURE")]));
  await a.onAction({ name: "approve", data: TARGET });
  assert.equal(a.calls.length, 0);
  assert.equal(a.state.pending.kind, "approve");
  await a.onAction({ name: "confirm", data: { ...TARGET, kind: "merge", ticket: a.state.pending?.ticket } });
  assert.equal(a.calls.length, 0);
  await a.onAction({ name: "approve", data: TARGET });
  await a.onAction({ name: "confirm", data: { ...TARGET, kind: "approve", ticket: a.state.pending?.ticket } });
  assert.deepEqual(a.calls, [APPROVE_CALL]);
});

test("a plain Approve whose PR changed before Confirm says so, not that nobody asked for your review", async () => {
  const { gh, calls } = fakeGh({ repo: [withChecks([run("ci", "SUCCESS", inRun(1, "CI"))], { mergeStateStatus: "CLEAN" })] });
  await assert.rejects(carryOut({ ...AR, kind: "approve" }, REPOS, gh), /changed since you chose it/);
  assert.equal(calls.length, 0);
});

test("an older Confirm can't approve the ask that replaced it, even for the same PR, commit and action", async () => {
  const d = await driven(blockedPr());
  await d.onAction({ name: "approve-rerun", data: TARGET });
  const first = d.state.pending.ticket;
  await d.onAction({ name: "approve-rerun", data: TARGET }); // asked again, e.g. from the other surface
  assert.notEqual(d.state.pending.ticket, first);
  await d.onAction({ name: "confirm", data: { ...TARGET, kind: "approve-rerun", ticket: first } });
  assert.equal(d.calls.length, 0);
  assert.equal(d.state.pending, null);
  assert.match(d.state.notice, /out of date/);
  // the panel's own Confirm button carries the current ask's ticket
  await d.onAction({ name: "approve-rerun", data: TARGET });
  const confirm = buildPanel(d.state).blocks.find((b) => b.id === "detail-confirm").items[0].action.extension;
  assert.equal(confirm.data.ticket, d.state.pending.ticket);
  await d.onAction(confirm);
  assert.deepEqual(d.calls, [APPROVE_CALL, ["run", "rerun", "104", "-R", "o/r"]]);
});
