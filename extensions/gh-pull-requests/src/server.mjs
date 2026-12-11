// GitHub Pull Requests, a Ghostex sidebar extension. Lists the open pull requests of each Ghostex
// project's GitHub repository, and the ones elsewhere waiting on your review, with their check
// status, and lets you merge, approve or re-run them. Every GitHub call goes through the GitHub
// CLI (`gh`) and its existing login; this process never sees or stores a token. Ghostex starts it
// with GHOSTEX_API_URL and GHOSTEX_API_TOKEN, which reach this extension's own API and nothing else.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
// Ghostex may start us without the shell's PATH; Homebrew installs gh in one of these.
const PATH = `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ""}`;
// owner/name as GitHub allows them: an owner has no dots, and a name is never "." or "..".
const REPO = /^[A-Za-z0-9_-]{1,100}\/(?!\.\.?$)[A-Za-z0-9_.-]{1,100}$/;
const OID = /^[0-9a-f]{40}$/;
const REFRESH_MS = 60_000;
// The sidebar and the side panel each keep their own copy of the panel; write both.
export const PANEL_ROUTES = ["panel", "panel?surface=sidePanel"];

const PR_FIELDS = `
  ... on PullRequest {
    number title url isDraft viewerDidAuthor mergeable mergeStateStatus baseRefName reviewDecision headRefOid
    repository { nameWithOwner viewerPermission }
    baseRef { branchProtectionRule { requiredStatusCheckContexts } }
    latestOpinionatedReviews(first: 100) { nodes { viewerDidAuthor state commit { oid } } }
    commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 100) { pageInfo { hasNextPage } nodes {
      __typename
      ... on CheckRun { name status conclusion detailsUrl checkSuite { createdAt status workflowRun { databaseId workflow { id name } } } }
      ... on StatusContext { context state targetUrl }
    } } } } } }
  }`;
// shortcut: 50 repos, 50 PRs per repo and 100 checks per PR; the panel says when it hit a limit.
export const MAX_REPOS = 50;
const PAGE = 50;
const REVIEW_SEARCH = "is:pr is:open archived:false review-requested:@me sort:updated-desc";

/** Repos per GraphQL query: 50 repos at once can answer with more than gh's 32 MiB output cap. */
const BATCH = 5;

/**
 * One GraphQL query for some repos' open PRs (aliased r<start>, r<start+1>, …), with the PRs
 * waiting on your review when `review` is set.
 */
export function buildQuery(repos, start = 0, review = true) {
  const perRepo = repos.map(({ repo }, i) => {
    const [owner, name] = repo.split("/");
    return `r${start + i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
      nameWithOwner
      pullRequests(states: OPEN, first: ${PAGE}, orderBy: { field: UPDATED_AT, direction: DESC }) { pageInfo { hasNextPage } nodes { ${PR_FIELDS} } }
    }`;
  });
  if (!review) return `query {\n    ${perRepo.join("\n")}\n  }`;
  return `query($review: String!) {
    review: search(query: $review, type: ISSUE, first: ${PAGE}) { pageInfo { hasNextPage } nodes { ${PR_FIELDS} } }
    ${perRepo.join("\n")}
  }`;
}

/** Runs a GraphQL query through gh; gh exits 1 when part of it failed but still prints the rest. */
async function graphql(query, extra, runGh) {
  let raw;
  try {
    raw = await runGh(["api", "graphql", "-f", `query=${query}`, ...extra]);
  } catch (error) {
    if (!error.stdout) throw error;
    raw = error.stdout;
  }
  return JSON.parse(raw);
}
const querySlot = limit(4);

/** Runs gh and returns its stdout; a failure carries gh's own message and whatever it printed. */
export async function gh(args) {
  try {
    const { stdout } = await run("gh", args, {
      // Only github.com remotes are read, so never follow a GH_HOST set for GitHub Enterprise.
      env: { ...process.env, PATH, GH_PROMPT_DISABLED: "1", GH_HOST: "github.com" },
      timeout: 60_000,
      maxBuffer: 32 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("The GitHub CLI (gh) is not installed.");
    // Its stdout is cut off mid-JSON then: don't hand it on as a partial answer.
    if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new Error("GitHub's answer was too big to read (over 32 MiB).");
    throw Object.assign(new Error((error.stderr || error.message || "gh failed").trim()), { stdout: error.stdout });
  }
}

/**
 * "owner/repo" from a GitHub remote URL, or null for anything else: https, scp-style ssh, and
 * ssh:// with an optional port, including GitHub's SSH-over-443 host ssh.github.com. Host names
 * match in any case, as DNS does.
 */
export function repoFromRemote(url) {
  const match =
    /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@(?:ssh\.)?github\.com(?::\d+)?\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(
      url.trim(),
    );
  const repo = match ? `${match[1]}/${match[2]}` : null;
  return repo && REPO.test(repo) ? repo : null;
}

/** The origin remote of a project folder, or null. The URL may hold credentials: never log it. */
async function originOf(path) {
  try {
    const { stdout } = await run("git", ["-C", path, "remote", "get-url", "origin"], { env: { ...process.env, PATH }, timeout: 10_000 });
    return stdout;
  } catch {
    return null;
  }
}

/** Each GitHub repo among your Ghostex projects, once, named after its first project. */
export async function projectRepos(projects, remoteOf = originOf) {
  // GitHub names are case-insensitive: Acme/App and acme/app are one repo.
  // Look up every folder at once (8 git processes at most), then walk them in project order.
  const gitSlot = limit(8);
  const urls = await Promise.all(projects.map((project) => (project.path ? gitSlot(() => remoteOf(project.path)) : null)));
  const repos = new Map();
  for (const [i, project] of projects.entries()) {
    const url = urls[i];
    const repo = url ? repoFromRemote(url) : null;
    const key = repo?.toLowerCase();
    if (repo && !repos.has(key)) repos.set(key, { repo, title: project.title || repo.split("/")[1] });
  }
  return [...repos.values()];
}

/** Check run conclusions and status states GitHub reports as failed. */
const FAILED = new Set(["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "STARTUP_FAILURE"]);

/**
 * Folds CheckRuns and StatusContexts into counts. A re-run replaces the earlier run of the same
 * check in the same workflow. "action" is a run waiting on a person (an environment approval);
 * it keeps the PR pending, never failed, and is counted apart from running checks.
 */
export function summarize(rollup) {
  const counts = { pass: 0, fail: 0, pending: 0, action: 0, skipped: 0 };
  const list = [];
  for (const c of rollup) {
    const workflow = c.checkSuite?.workflowRun?.workflow?.id;
    const createdAt = c.checkSuite?.createdAt;
    const superseded =
      workflow && c.name && createdAt &&
      rollup.some(
        (other) =>
          other.name === c.name &&
          other.checkSuite?.workflowRun?.workflow?.id === workflow &&
          Date.parse(other.checkSuite?.createdAt ?? "") > Date.parse(createdAt),
      );
    if (superseded) continue;
    const outcome = c.conclusion ?? c.state ?? "";
    let state;
    if (c.status === "WAITING" || outcome === "ACTION_REQUIRED") state = "action";
    else if (c.status && c.status !== "COMPLETED") state = "pending";
    else if (outcome === "SUCCESS" || outcome === "NEUTRAL") state = "pass";
    else if (outcome === "SKIPPED") state = "skipped";
    else if (FAILED.has(outcome)) state = "fail";
    // PENDING, EXPECTED, and any result GitHub adds later: not a pass, but not a failure to re-run.
    else state = "pending";
    counts[state]++;
    const run = c.checkSuite?.workflowRun?.databaseId ?? null; // the Actions run behind a check, if any
    const workflowName = c.checkSuite?.workflowRun?.workflow?.name ?? null;
    list.push({ name: c.name ?? c.context ?? "check", state, url: c.detailsUrl || c.targetUrl || null, run, workflow: workflowName, suite: c.checkSuite?.status ?? null, at: Date.parse(createdAt ?? "") || null });
  }
  let checks;
  if (list.length === 0) checks = "none";
  else if (counts.fail > 0) checks = "fail";
  else if (counts.pending > 0 || counts.action > 0) checks = "pending";
  else if (counts.pass > 0) checks = "pass";
  else checks = "skipped";
  return { counts, checks, list };
}

const MERGEABLE_STATES = new Set(["CLEAN", "HAS_HOOKS", "UNSTABLE"]);

/** Why the PR cannot be merged from here, or null when it can. */
export function blocker({ draft, mergeable, mergeState, checks, list = [] }) {
  if (draft) return "It is a draft.";
  if (checks === "fail") return "Checks are failing.";
  const expected = list.filter((c) => c.expected).map((c) => c.name);
  if (expected.length > 0) return clip(`Required checks never reported: ${expected.join(", ")}.`);
  if (checks === "pending") {
    // Say "approval" only for a check we saw waiting on one; past one page of checks we can't see.
    return list.some((c) => c.state === "action") && !list.some((c) => c.state === "pending")
      ? "A check is waiting for someone's approval."
      : "Checks are still running.";
  }
  if (mergeable === "CONFLICTING") return "It has merge conflicts.";
  if (mergeable !== "MERGEABLE") return "GitHub is still working out whether it can merge.";
  // mergeable only rules out conflicts; mergeStateStatus applies the branch's rules too.
  if (mergeState === "BLOCKED") return "The branch's rules block it: a required review or check is missing.";
  if (mergeState === "BEHIND") return "It is behind its base branch.";
  // Only these merge states mean GitHub would merge it now; anything else (UNKNOWN, DIRTY, a
  // state added later) waits.
  if (!MERGEABLE_STATES.has(mergeState)) return "GitHub hasn't said it can merge yet.";
  return null;
}

/**
 * The PR with the required checks that never reported added as expected (pending): GitHub waits
 * for them, so a PR whose every reported check passed can still be blocked.
 */
export function withRequired(pr, required) {
  const missing = required.filter((name) => !pr.list.some((c) => c.name === name));
  if (missing.length === 0) return pr;
  const list = [...pr.list, ...missing.map((name) => ({ name, state: "pending", url: null, expected: true }))];
  const counts = { ...pr.counts, expected: missing.length };
  const checks = pr.checks === "fail" ? "fail" : "pending";
  const next = { ...pr, list, counts, checks };
  return { ...next, blocker: blocker(next) };
}

const requiredCache = new Map();

/** Runs at most `n` of the given jobs at once; the rest wait their turn. */
function limit(n) {
  let active = 0;
  const waiting = [];
  const next = () => {
    if (active >= n || waiting.length === 0) return;
    active++;
    const { job, resolve, reject } = waiting.shift();
    job().then(resolve, reject).finally(() => {
      active--;
      next();
    });
  };
  return (job) =>
    new Promise((resolve, reject) => {
      waiting.push({ job, resolve, reject });
      next();
    });
}
// Each repo and base branch is its own gh process; don't start dozens at once.
const lookupSlot = limit(4);
const REQUIRED_TTL_MS = 10 * 60_000;

/** The status checks a branch's rulesets require, cached for ten minutes; [] when unreadable. */
export async function requiredChecks(repo, base, runGh = gh, cache = requiredCache) {
  const key = `${repo}@${base}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < REQUIRED_TTL_MS) return hit.names;
  // Cache the lookup itself, so blocked PRs on one branch that ask at once share one gh call.
  const names = lookupSlot(() => runGh(["api", `repos/${repo}/rules/branches/${encodeURIComponent(base)}`]))
    .then((raw) =>
      JSON.parse(raw)
        .filter((rule) => rule.type === "required_status_checks")
        .flatMap((rule) => rule.parameters?.required_status_checks ?? [])
        .map((check) => check.context)
        .filter((name) => typeof name === "string"),
    )
    .catch(() => {
      // No access to read them: show what GitHub reported (the PR stays blocked), and ask again
      // next time instead of caching the failure.
      cache.delete(key);
      return [];
    });
  cache.set(key, { names, at: Date.now() });
  return names;
}

/** "4 passed · 1 failed"; "N passed" is left out when nothing passed but something was skipped. */
export function checksLabel({ checks, counts }) {
  if (checks === "none") return "No checks";
  const parts = [];
  if (counts.pass > 0 || counts.skipped === 0) parts.push(`${counts.pass} passed`);
  if (counts.fail > 0) parts.push(`${counts.fail} failed`);
  if (counts.pending > 0) parts.push(`${counts.pending} running`);
  if (counts.action > 0) parts.push(`${counts.action} awaiting approval`);
  if (counts.expected > 0) parts.push(`${counts.expected} expected`);
  if (counts.skipped > 0) parts.push(`${counts.skipped} skipped`);
  return parts.join(" · ");
}

/** GitHub's overall check result, for a PR with more checks than one page holds. */
const OVERALL = { FAILURE: "fail", ERROR: "fail", PENDING: "pending", EXPECTED: "pending" };

/**
 * Your standing approval or change request at the PR's current head, else null. A comment
 * review doesn't count (latestOpinionatedReviews has none), and a review of an older commit
 * doesn't either: the author may be asking you to review again.
 */
function myReview(node) {
  const mine = node.latestOpinionatedReviews?.nodes?.find((review) => review?.viewerDidAuthor);
  return mine?.commit?.oid === node.headRefOid ? mine.state : null;
}

/** One open PR, from a repo's list or the review search, as the PR this extension works with. */
export function toPr(node) {
  const statusCheckRollup = node.commits?.nodes?.[0]?.commit?.statusCheckRollup;
  const contexts = statusCheckRollup?.contexts;
  const rollup = contexts?.nodes ?? [];
  const moreChecks = Boolean(contexts?.pageInfo?.hasNextPage);
  const summary = summarize(rollup);
  // A check past the first page can still fail: trust GitHub's result over the page's.
  if (moreChecks && summary.checks !== "fail" && OVERALL[statusCheckRollup?.state]) summary.checks = OVERALL[statusCheckRollup.state];
  const pr = {
    repo: node.repository.nameWithOwner,
    number: node.number,
    title: node.title,
    url: node.url,
    draft: node.isDraft,
    // Only a PR GitHub says someone else opened: unknown counts as yours, so no approve button.
    theirs: node.viewerDidAuthor === false,
    mergeable: node.mergeable,
    mergeState: node.mergeStateStatus ?? null,
    base: node.baseRefName,
    review: node.reviewDecision ?? null,
    head: node.headRefOid,
    moreChecks,
    // Re-running a run needs write access; a read-only viewer's approval would post for nothing.
    canWrite: ["WRITE", "MAINTAIN", "ADMIN"].includes(node.repository.viewerPermission),
    // Required checks from classic branch protection, when GitHub shows them to this viewer.
    classic: node.baseRef?.branchProtectionRule?.requiredStatusCheckContexts ?? [],
    myReview: myReview(node),
    ...summary,
  };
  pr.blocker = blocker(pr);
  return pr;
}

/**
 * Each repo's open PRs, and the PRs outside those repos waiting on your review. A repo GitHub
 * can't read (deleted, renamed, no access) lands in `problems` instead of failing the rest.
 */
export async function fetchPrs(allRepos, runGh = gh, cache = requiredCache) {
  const repos = allRepos.slice(0, MAX_REPOS);
  // The first query also asks for your review requests; the rest of the repos go 5 at a time, so
  // no answer outgrows gh's output cap. A batch failing costs only its own repos.
  const ask = (start, review) =>
    graphql(buildQuery(repos.slice(start, start + BATCH), start, review), review ? ["-f", `review=${REVIEW_SEARCH}`] : [], runGh)
      .catch((error) => ({ errors: [{ message: error.message }] }));
  const later = [];
  for (let start = BATCH; start < repos.length; start += BATCH) later.push(querySlot(() => ask(start, false)));
  const answers = await Promise.all([ask(0, true), ...later]);
  const data = Object.assign({}, ...answers.map((answer) => answer.data ?? {}));
  const errors = answers.flatMap((answer) => answer.errors ?? []);
  if (!answers.some((answer) => answer.data)) throw new Error(errors[0]?.message ?? "GitHub returned no data.");
  // Search can return issues too; they have no repository field in this selection.
  const prs = (nodes) => (nodes ?? []).filter((node) => node?.repository).map(toPr);
  // Only a blocked PR can be waiting on a required check that never reported. A PR with more
  // checks than one page holds is left as GitHub reported it: a check past the page isn't missing.
  const addRequiredChecks = (nodes) =>
    Promise.all(
      prs(nodes).map(async (pr) =>
        pr.mergeState === "BLOCKED" && pr.base && !pr.moreChecks
          ? withRequired(pr, [...new Set([...pr.classic, ...(await requiredChecks(pr.repo, pr.base, runGh, cache))])])
          : pr,
      ),
    );
  const problems = errors.map((error) => error.message);
  const requested = await addRequiredChecks(data.review?.nodes);
  const requestedKeys = new Set(requested.map(keyOf));
  if (data.review?.pageInfo?.hasNextPage) problems.push(`Showing the first ${PAGE} pull requests waiting on your review.`);
  // GitHub follows renames and transfers: two remotes can name one repo. Keep its first project
  // that GitHub answered for; a failed lookup never hides one that worked.
  const entries = repos.map((entry, i) => ({ ...entry, result: data[`r${i}`] }));
  const answered = new Set(entries.map(({ result }) => result?.nameWithOwner?.toLowerCase()).filter(Boolean));
  const seen = new Set();
  const unique = entries.filter(({ repo, result }) => {
    if (!result && answered.has(repo.toLowerCase())) return false;
    const name = (result?.nameWithOwner ?? repo).toLowerCase();
    return !seen.has(name) && seen.add(name);
  });
  const groups = await Promise.all(
    unique.map(async ({ repo, title, result }) => {
      const list = result?.pullRequests;
      if (list?.pageInfo?.hasNextPage) problems.push(`Showing the ${PAGE} most recently updated open pull requests of ${repo}.`);
      const prs = await addRequiredChecks(list?.nodes);
      return { repo, title, prs: prs.map((pr) => ({ ...pr, requested: requestedKeys.has(keyOf(pr)) })) };
    }),
  );
  if (allRepos.length > MAX_REPOS) problems.push(`Showing the first ${MAX_REPOS} of your ${allRepos.length} GitHub repositories.`);
  const shown = new Set(groups.flatMap((group) => group.prs.map(keyOf)));
  const review = requested
    .filter((pr) => !shown.has(keyOf(pr)))
    .map((pr) => ({ ...pr, requested: true }))
    .sort((a, b) => a.repo.localeCompare(b.repo) || b.number - a.number);
  return { groups, review, problems };
}

/** Every PR fetchPrs found, in panel order. */
export const allPrs = ({ groups, review }) => [...groups.flatMap((group) => group.prs), ...review];

/** At most `max` characters, counted and cut by code point so an emoji is never split. */
function clip(text, max = 200) {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}
const DOT = { pass: "green", fail: "red", pending: "yellow", skipped: "gray", none: "gray" };
const CHECK_DOT = { pass: "green", fail: "red", pending: "yellow", action: "blue", skipped: "gray" };
const CHECK_ORDER = { fail: 0, action: 1, pending: 2, pass: 3, skipped: 4 };
export function keyOf(pr) {
  return `${pr.repo}#${pr.number}`;
}

/**
 * The GitHub Actions runs behind a PR's failing checks, each once. A failure from another
 * service, or past the first page of checks, has none here.
 */
export function failedRuns(pr) {
  return [...new Set(pr.list.filter((c) => c.state === "fail" && Number.isInteger(c.run)).map((c) => c.run))];
}

/** GitHub refuses to re-run a workflow run older than this. */
const RERUN_WINDOW_MS = 30 * 24 * 3600_000;

/**
 * The Actions runs to go again for a PR: those behind its checks whose workflow or check name
 * contains "review" (not "preview"); when no run matches, every run, unless the PR has checks
 * past the first page, which could hide the review run. A run is left out while any of its
 * checks or its suite is unfinished, or when it is too old to re-run.
 * Returns { runs, names, fallback }.
 */
export function rerunnable(pr) {
  const byRun = new Map();
  for (const c of pr.list) if (Number.isInteger(c.run)) byRun.set(c.run, [...(byRun.get(c.run) ?? []), c]);
  const all = [...byRun];
  const review = all.filter(([, checks]) => checks.some((c) => /(?<!p)review/i.test(`${c.name} ${c.workflow ?? ""}`)));
  const fallback = review.length === 0 && !pr.moreChecks;
  const done = (review.length > 0 ? review : fallback ? all : []).filter(([, checks]) =>
    checks.every(
      (c) => ["pass", "fail", "skipped"].includes(c.state) && c.suite === "COMPLETED" && !(c.at && Date.now() - c.at > RERUN_WINDOW_MS),
    ),
  );
  const names = [...new Set(done.map(([id, checks]) => checks.find((c) => c.workflow)?.workflow ?? checks[0].name ?? `run ${id}`))];
  return { runs: done.map(([id]) => id), names, fallback };
}

/**
 * What the approve buttons can do for a PR, shared by the buttons and carryOut. The PR must be
 * open, not a draft, someone else's, writable by you and BLOCKED. Then, with a check failing or
 * missing and a run to go again: { kind: "approve-rerun" | "rerun-all" (once you approved this
 * commit), runs, names, fallback }. Otherwise { kind: "approve" } for one you haven't approved, or
 * { refuse } with why not.
 */
export function approvalPlan(pr) {
  if (pr.draft) return { refuse: "It is a draft; it isn't ready for review." };
  if (!pr.theirs) return { refuse: "You can only approve a pull request someone else opened." };
  if (!pr.canWrite) return { refuse: "You need write access to the repository to approve and re-run." };
  if (pr.mergeState === "UNKNOWN") return { refuse: "GitHub is still working out whether it is blocked." };
  if (pr.mergeState !== "BLOCKED") return { refuse: "It is not blocked." };
  const approved = pr.myReview === "APPROVED";
  const missing = pr.list.some((c) => c.state === "fail" || c.expected);
  const picked = missing ? rerunnable(pr) : null;
  if (picked?.runs.length > 0) return { kind: approved ? "rerun-all" : "approve-rerun", ...picked };
  if (approved) return { refuse: missing ? "It has no completed GitHub Actions run to re-run." : "No check is failing or missing, so there is nothing to re-run." };
  return { kind: "approve" };
}

/** What you can do with a PR right now: [title, icon, extension action name], in button order. */
export function actionsFor(pr) {
  const actions = [];
  if (pr.mergeState === "BEHIND") actions.push(["Update branch", "git-pull-request", "update"]);
  if (!pr.blocker) actions.push(["Merge (squash)…", "git-merge", "merge"]);
  const plan = approvalPlan(pr);
  if (plan.kind === "approve-rerun") actions.push(["Approve and re-run checks…", "check", "approve-rerun"]);
  else if (plan.kind === "rerun-all") actions.push(["Re-run checks", "refresh", "rerun-all"]);
  else if (plan.kind === "approve" || (pr.requested && !pr.draft && pr.myReview !== "APPROVED")) actions.push(["Approve…", "check", "approve"]);
  if (failedRuns(pr).length > 0) actions.push(["Re-run failed checks", "refresh", "rerun"]);
  return actions;
}

/** A panel row for one PR: a tap expands it; right-click opens the same actions as a menu. */
export function rowFor(pr, open = false) {
  const target = { repo: pr.repo, number: pr.number, head: pr.head };
  const menu = [{ title: "Open on GitHub", icon: "external-link", action: { openUrl: pr.url } }];
  for (const [title, icon, name] of actionsFor(pr)) {
    menu.push({ title, icon, action: { extension: { name, data: target } } });
  }
  let badge = null;
  if (pr.draft) badge = "Draft";
  else if (pr.mergeable === "CONFLICTING") badge = "Conflicts";
  else if (pr.review === "CHANGES_REQUESTED") badge = "Changes requested";
  else if (pr.mergeState === "BLOCKED") badge = "Blocked";
  else if (pr.review === "APPROVED") badge = "Approved";
  return {
    dot: DOT[pr.checks],
    title: clip(`#${pr.number} ${pr.title}`),
    subtitle: clip(`${pr.repo} · ${checksLabel(pr)}`),
    ...(badge && { badge }),
    trailing: open ? "▾" : "▸",
    action: { extension: { name: "toggle", data: { repo: pr.repo, number: pr.number } } },
    menu,
  };
}

/** How long a merge or approve confirmation waits for you before it goes away. */
export const PENDING_MS = 2 * 60 * 1000;

/** What a re-run would run, for a confirmation: the workflows, and that it is every one when no review workflow was found. */
function rerunText({ names = [], fallback = false }) {
  const list = names.join(", ");
  return fallback ? `every completed workflow run, whole, as none is a review run: ${list}` : `the review workflow run${names.length === 1 ? "" : "s"}, whole: ${list}`;
}

/** The run ids of a plan as one order-independent string: what a confirmation pins. */
export const runKey = (runs) => [...runs].sort((a, b) => a - b).join(",");

/** Confirm and Cancel, in place of a PR's buttons, while a merge or approval of it waits for you. */
function confirmBlocks(pr, pending) {
  const merge = pending.kind === "merge";
  const both = pending.kind === "approve-rerun";
  const verb = pending.kind === "rerun-all" ? "Re-run" : both ? "Approve and re-run" : merge ? "Squash-merge" : "Approve";
  const question = {
    merge: `Squash-merge #${pr.number} into its base branch?`,
    "approve-rerun": `Approve #${pr.number} and re-run its checks?`,
    "rerun-all": `Re-run checks on #${pr.number}?`,
  }[pending.kind] ?? `Approve #${pr.number}?`;
  // The workflows go in a text block: a button title is cut at 200 characters by Ghostex. They
  // are the ones saved when you tapped, which are the ones that will be re-run.
  const what = pending.names
    ? [{ id: "detail-confirm-runs", type: "text", text: clip(`${both ? "It approves first, then re-runs " : "It re-runs "}${rerunText(pending)}.`, 4000) }]
    : [];
  return [...what, {
    id: "detail-confirm",
    type: "buttons",
    title: clip(question),
    items: [
      {
        title: verb,
        icon: merge ? "git-merge" : "check",
        style: "primary",
        action: { extension: { name: "confirm", data: { kind: pending.kind, repo: pr.repo, number: pr.number, head: pending.head, ticket: pending.ticket } } },
      },
      { title: "Cancel", icon: "x", action: { extension: "cancel" } },
    ],
  }];
}

/** The blocks under an expanded PR: its checks, worst first, then what you can do. */
export function detailBlocks(pr, pending = null) {
  const target = { repo: pr.repo, number: pr.number, head: pr.head };
  const checks = [...pr.list].sort((a, b) => CHECK_ORDER[a.state] - CHECK_ORDER[b.state]).slice(0, 200);
  const blocks = [];
  if (checks.length > 0) {
    blocks.push({
      id: "detail-checks",
      type: "rows",
      ...(pr.moreChecks && { title: "The first 100 checks. The dot counts them all." }),
      show: 6,
      items: checks.map((c) => ({
        dot: CHECK_DOT[c.state],
        title: clip(c.name),
        trailing: c.expected ? "expected" : c.state === "action" ? "needs approval" : c.state,
        ...(c.url?.startsWith("https://") && { action: { openUrl: c.url } }),
      })),
    });
  }
  if (pending && keyOf(pending) === keyOf(pr)) {
    blocks.push(...confirmBlocks(pr, pending));
    return blocks;
  }
  const buttons = actionsFor(pr).map(([title, icon, name], index) => ({
    title,
    icon,
    ...(index === 0 && { style: "primary" }),
    action: { extension: { name, data: target } },
  }));
  buttons.push({ title: "Open on GitHub", icon: "external-link", action: { openUrl: pr.url } });
  blocks.push({
    id: "detail-actions",
    type: "buttons",
    ...(pr.blocker && { title: clip(`Can't merge yet: ${pr.blocker}`) }),
    items: buttons,
  });
  return blocks;
}

/** One list of PRs; an expanded PR splits it so its details sit right under its row. */
function groupBlocks(id, title, prs, open, pending) {
  const at = prs.findIndex((pr) => keyOf(pr) === open);
  const rows = (list) => list.map((pr) => rowFor(pr, keyOf(pr) === open));
  if (at === -1) return [{ id, type: "rows", title, show: 8, items: rows(prs) }];
  const blocks = [{ id, type: "rows", title, items: rows(prs.slice(0, at + 1)) }, ...detailBlocks(prs[at], pending)];
  if (at + 1 < prs.length) blocks.push({ id: `${id}-more`, type: "rows", items: rows(prs.slice(at + 1)) });
  return blocks;
}

/** Ghostex refuses a panel document over 64 KiB. */
const PANEL_MAX_BYTES = 64 * 1024;
const fits = (doc) => Buffer.byteLength(JSON.stringify(doc)) <= PANEL_MAX_BYTES;

/** The largest n in [low, high] for which ok(n) holds; low when none does. */
function largest(low, high, ok) {
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (ok(mid)) low = mid;
    else high = mid - 1;
  }
  return low;
}

/**
 * The whole panel document for the current state, with fewer PRs when all of them would go
 * over Ghostex's size limit: the same number from each list if at least one each fits, else as
 * many as fit in panel order. The PR you expanded always stays.
 */
export function buildPanel(state) {
  const whole = renderPanel(state);
  if (fits(whole)) return whole;
  const groups = state.groups ?? [];
  const review = state.review ?? [];
  const all = groups.reduce((n, group) => n + group.prs.length, review.length);
  const trimmed = (perList, total = Infinity) => {
    let left = total;
    const cut = (prs) =>
      prs.filter((pr, i) => {
        if (keyOf(pr) === state.open) return true;
        if (i >= perList || left <= 0) return false;
        left--;
        return true;
      });
    const kept = groups.map((group) => ({ ...group, prs: cut(group.prs) }));
    const keptReview = cut(review);
    const shown = kept.reduce((n, group) => n + group.prs.length, keptReview.length);
    const note = `Showing ${shown} of ${all} pull requests, to fit the panel.`;
    return renderPanel({ ...state, groups: kept, review: keptReview, problems: [...(state.problems ?? []), note] });
  };
  if (fits(trimmed(1))) return trimmed(largest(1, PAGE, (perList) => fits(trimmed(perList))));
  return trimmed(1, largest(0, all, (total) => fits(trimmed(1, total))));
}

function renderPanel({ groups = [], review = [], problems = [], loaded, error, notice, pending, open = null }) {
  const blocks = [];
  if (notice) blocks.push({ id: "notice", type: "text", text: clip(notice, 4000) });
  const withPrs = groups.filter((group) => group.prs.length > 0);
  if (error) {
    blocks.push({ id: "prs", type: "empty", title: "Can't read your pull requests", subtitle: clip(error), icon: "alert-triangle", action: { extension: "refresh" } });
  } else if (!loaded) {
    blocks.push({ id: "prs", type: "empty", title: "Loading your pull requests…", icon: "loader" });
  } else if (withPrs.length === 0 && review.length === 0) {
    const subtitle = groups.length === 0
      ? "None of your Ghostex projects has a GitHub remote named origin."
      : `Checked ${groups.length} GitHub repo${groups.length === 1 ? "" : "s"} from your projects.`;
    blocks.push({ id: "prs", type: "empty", title: "No open pull requests", subtitle, icon: "git-pull-request" });
  } else {
    // One block per project's repo; ids stay stable while the project list does.
    groups.forEach((group, i) => {
      if (group.prs.length > 0) blocks.push(...groupBlocks(`repo-${i}`, clip(group.title), group.prs, open, pending));
    });
    if (review.length > 0) blocks.push(...groupBlocks("review", "Waiting on your review", review, open, pending));
  }
  if (!error && problems.length > 0) {
    blocks.push({ id: "problems", type: "text", text: clip(`Couldn't read: ${problems.join(" ")}`, 4000) });
  }
  blocks.push({ id: "actions", type: "buttons", items: [{ title: "Refresh", icon: "refresh", action: { extension: "refresh" } }] });
  return { schema: 1, blocks };
}

/** A tap's target, checked: the data in a panel action comes from the client, so trust none of it. */
export function parseTarget(data) {
  const { repo, number, head } = data ?? {};
  if (typeof repo !== "string" || !REPO.test(repo)) return null;
  if (!Number.isInteger(number) || number < 1) return null;
  if (typeof head !== "string" || !OID.test(head)) return null;
  return { repo, number, head };
}

/**
 * Whether a Confirm tap is for the merge or approval waiting for you. The panel may be stale, or
 * open on two surfaces, so a Confirm must name the same PR, commit and action as `pending`, and
 * carry its ticket: a fresh one per confirmation, so a Confirm shown for an earlier ask (which may
 * have named other workflow runs) can never approve the one that replaced it.
 */
export function confirms(pending, data) {
  const target = parseTarget(data);
  return Boolean(
    pending && target && data.kind === pending.kind &&
      target.repo === pending.repo && target.number === pending.number && target.head === pending.head &&
      typeof pending.ticket === "string" && data.ticket === pending.ticket,
  );
}

/**
 * Merges, approves or re-runs a target after checking it again against fresh data from GitHub:
 * it must still be in your lists, on the same commit you saw, and (for a merge) free of blockers.
 * Returns the message to show.
 */
export async function carryOut(pending, repos, runGh = gh) {
  const name = keyOf(pending);
  const pr = allPrs(await fetchPrs(repos, runGh)).find((p) => keyOf(p) === name);
  if (!pr) throw new Error(`${name} is no longer in your lists.`);
  if (pr.head !== pending.head) throw new Error(`${name} has new commits since you chose it. Check it again.`);
  if (pending.kind === "merge") {
    if (pr.blocker) throw new Error(`${name} can't be merged: ${pr.blocker}`);
    await runGh(["pr", "merge", String(pr.number), "-R", pr.repo, "--squash", "--match-head-commit", pr.head]);
    return `Merged ${name}, or added it to the merge queue.`;
  }
  if (pending.kind === "update") {
    if (pr.mergeState !== "BEHIND") throw new Error(`${name} is not behind its base branch.`);
    // Merges the base into the PR branch, like GitHub's Update branch button. GitHub refuses it
    // if someone pushed since: `gh pr update-branch` can't pin the head commit, so use the API.
    await runGh(["api", "--method", "PUT", `repos/${pr.repo}/pulls/${pr.number}/update-branch`, "-f", `expected_head_sha=${pr.head}`]);
    return `Updating ${name} with its base branch.`;
  }
  if (pending.kind === "rerun") {
    const runs = failedRuns(pr);
    if (runs.length === 0) throw new Error(`${name} has no failed GitHub Actions runs to re-run; its failing checks come from another service.`);
    for (const run of runs) await runGh(["run", "rerun", String(run), "-R", pr.repo, "--failed"]);
    return `Re-running ${runs.length} failed workflow run${runs.length === 1 ? "" : "s"} on ${name}.`;
  }
  if (pending.kind === "approve-rerun" || pending.kind === "rerun-all") {
    const plan = approvalPlan(pr);
    if (plan.refuse) throw new Error(`${name}: ${plan.refuse}`);
    if (plan.kind !== pending.kind) {
      throw new Error(plan.kind === "rerun-all" ? `You already approved ${name}; use Re-run checks.` : plan.kind === "approve" ? `${name} has nothing to re-run now.` : `You haven't approved ${name} at its latest commit.`);
    }
    // Fail closed: what goes must be what you were shown. Only Re-run checks on a review run may
    // go without a confirmation, so only it may have no saved list.
    const unconfirmed = pending.kind === "rerun-all" && !plan.fallback;
    if (pending.runs === undefined ? !unconfirmed : pending.runs !== runKey(plan.runs)) {
      throw new Error(`${name} changed since you chose it, so nothing was approved or re-run. Check it again.`);
    }
    if (pending.kind === "approve-rerun") {
      await runGh(["api", "--method", "POST", `repos/${pr.repo}/pulls/${pr.number}/reviews`, "-f", "event=APPROVE", "-f", `commit_id=${pr.head}`]);
    }
    const failed = [];
    for (const id of plan.runs) {
      try {
        await runGh(["run", "rerun", String(id), "-R", pr.repo]);
      } catch (error) {
        failed.push(`${id}: ${error.message}`);
      }
    }
    const count = `${plan.runs.length} workflow run${plan.runs.length === 1 ? "" : "s"}`;
    if (failed.length > 0) {
      const approved = pending.kind === "approve-rerun";
      const partial = failed.length === plan.runs.length ? "the re-run did not start" : `${failed.length} of ${count} did not re-run (${plan.runs.length - failed.length} did)`;
      const went = approved ? `Approved ${name}, but ${partial}. The approval went through; the re-run didn't fully` : `On ${name}, ${partial}`;
      throw new Error(`${went} (${failed.join("; ")}).`);
    }
    if (pending.kind === "rerun-all") return `Re-running ${count} on ${name}.`;
    return `Approved ${name} and re-running ${count}.`;
  }
  if (pending.kind !== "approve") throw new Error(`Unknown action ${pending.kind} on ${name}.`);
  // Approvable: your review is requested, or it is blocked on a review nobody asked you for.
  if (!pr.requested && approvalPlan(pr).kind !== "approve") throw new Error(`${name} is not waiting on your review and is not blocked: it changed since you chose it.`);
  if (pr.draft) throw new Error(`${name} is a draft; it isn't ready for review.`);
  if (pr.myReview === "APPROVED") throw new Error(`You already approved ${name}.`);
  // Pin the approval to the commit you confirmed, in case someone pushes in the meantime.
  await runGh(["api", "--method", "POST", `repos/${pr.repo}/pulls/${pr.number}/reviews`, "-f", "event=APPROVE", "-f", `commit_id=${pr.head}`]);
  return `Approved ${name}.`;
}

/** The side of the panel that reacts to taps, kept apart from the HTTP and SSE plumbing so tests can drive it. */
export function panelActions(state, { publish, refresh, inflight = () => null, carry = carryOut }) {
  const planFor = (target) => {
    const pr = target && allPrs(state).find((p) => keyOf(p) === keyOf(target));
    return pr ? approvalPlan(pr) : null;
  };
  /** Re-run checks asks first unless it re-runs a review run; a PR it can't find asks too, and is then refused. */
  function needsConfirm(name, data) {
    const plan = planFor(parseTarget(data));
    return !plan || plan.fallback || plan.kind !== "rerun-all";
  }

  let pendingTimer = null;
  function clearPending() {
    clearTimeout(pendingTimer);
    pendingTimer = null;
    state.pending = null;
  }

  /** Shows `working`, carries the action out, then shows how it went and reads GitHub again. */
  async function act(target, working) {
    state.notice = working;
    await publish();
    try {
      state.notice = await carry(target, state.repos);
    } catch (error) {
      state.notice = error.message;
    }
    // A refresh that started before the action may have read GitHub before it: let it finish,
    // then read again.
    if (inflight()) await inflight();
    return refresh();
  }

  async function onAction({ name, data }) {
    if (name === "refresh") return refresh();
    if (name === "toggle") {
      const key = keyOf({ repo: data?.repo, number: data?.number });
      const known = allPrs(state).some((pr) => keyOf(pr) === key);
      state.open = known && state.open !== key ? key : null;
      // A confirmation only lives under its own expanded PR.
      if (state.pending && keyOf(state.pending) !== state.open) clearPending();
      return publish();
    }
    if (name === "rerun" || name === "update" || (name === "rerun-all" && !needsConfirm(name, data))) {
      const target = parseTarget(data);
      if (!target) return;
      const doing = { update: "Updating the branch of", rerun: "Re-running failed checks on" }[name] ?? "Re-running checks on";
      // Re-run checks goes straight away only on a review run; pin the runs you saw anyway.
      const plan = name === "rerun-all" ? planFor(target) : null;
      return act({ kind: name, ...target, ...(plan?.runs && { runs: runKey(plan.runs) }) }, `${doing} ${keyOf(target)}…`);
    }
    if (name === "merge" || name === "approve" || name === "approve-rerun" || name === "rerun-all") {
      const target = parseTarget(data);
      clearPending();
      // Only ask about a PR this panel shows; carryOut checks it against GitHub again anyway.
      const shown = target && allPrs(state).some((pr) => keyOf(pr) === keyOf(target));
      if (!shown) {
        state.notice = "That pull request isn't in your lists any more.";
        return publish();
      }
      state.notice = null;
      // Pin the runs the confirmation names: carryOut re-runs those and no others. A tap the PR
      // doesn't fit (a stale button, or a forged one) asks nothing.
      const rerun = name === "approve-rerun" || name === "rerun-all";
      const plan = rerun ? planFor(target) : null;
      if (rerun && plan?.kind !== name) {
        state.notice = "That pull request changed, so nothing was asked. Look at it again.";
        return publish();
      }
      // A fresh ticket per ask: only the Confirm button shown for this ask carries it.
      state.pending = { kind: name, ...target, ticket: randomUUID(), ...(rerun && { runs: runKey(plan.runs), names: plan.names, fallback: plan.fallback }) };
      // Open the PR, so the confirmation shows under it (a right-click menu tap may not have).
      state.open = keyOf(target);
      pendingTimer = setTimeout(() => {
        clearPending();
        publish();
      }, PENDING_MS);
      return publish();
    }
    if (name === "cancel") {
      clearPending();
      return publish();
    }
    if (name === "confirm") {
      const pending = state.pending;
      clearPending();
      if (!confirms(pending, data)) {
        state.notice = "That confirmation was out of date, so nothing happened. Tap the action again.";
        return publish();
      }
      return act(pending, `Working on ${keyOf(pending)}…`);
    }
  }
  return { onAction };
}

function start(port) {
  const api = `${process.env.GHOSTEX_API_URL}/api/ext/v1`;
  const headers = { authorization: `Bearer ${process.env.GHOSTEX_API_TOKEN}`, "content-type": "application/json" };
  const state = { repos: [], groups: [], review: [], problems: [], loaded: false, error: null, notice: null, pending: null, open: null };
  let refreshing = null;

  async function call(method, route, body) {
    const response = await fetch(`${api}/${route}`, { method, headers, body: body && JSON.stringify(body) });
    const answer = await response.json();
    if (!answer.ok) throw new Error(`${method} ${route}: ${answer.message}`);
    return answer;
  }

  // One publish at a time, each built from the state when its turn comes, so an older panel can
  // never land after a newer one.
  let publishing = Promise.resolve();
  function publish() {
    publishing = publishing.then(async () => {
      const document = buildPanel(state);
      await Promise.all(
        PANEL_ROUTES.map((route) => call("PUT", route, { document }).catch((error) => console.error(error.message))),
      );
    }).catch((error) => console.error(error.message)); // keep the queue going after a failure
    return publishing;
  }

  function refresh() {
    refreshing ??= (async () => {
      try {
        const { projects } = await call("GET", "projects");
        state.repos = await projectRepos(projects);
        Object.assign(state, await fetchPrs(state.repos), { loaded: true, error: null });
      } catch (error) {
        state.error = error.message;
      }
      await publish();
    })().finally(() => (refreshing = null));
    return refreshing;
  }

  const { onAction } = panelActions(state, { publish, refresh, inflight: () => refreshing });

  async function followEvents() {
    const response = await fetch(`${api}/events`, { headers });
    if (!response.ok || !response.body) throw new Error(`GET events: HTTP ${response.status}`);
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of response.body) {
      // Server-sent events may end lines with \r\n or \r as well as \n.
      buffer += decoder.decode(chunk, { stream: true }).replace(/\r\n?/g, "\n");
      let end;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const line = buffer.slice(0, end).split("\n").find((l) => l.startsWith("data: "));
        buffer = buffer.slice(end + 2);
        if (!line) continue;
        let event;
        try {
          event = JSON.parse(line.slice(6));
        } catch {
          console.error("Skipped an event that wasn't JSON.");
          continue;
        }
        if (event.type === "panelAction") await onAction(event).catch((error) => console.error(error.message));
        if (event.type === "projectsChanged") refresh();
      }
    }
  }

  createServer((request, response) => {
    response.writeHead(request.url === "/health" ? 200 : 404).end();
  }).listen(port, "127.0.0.1", () => {
    refresh();
    setInterval(refresh, REFRESH_MS);
    // Reconnect when gxserver restarts.
    const follow = () =>
      followEvents()
        .catch((error) => console.error(error.message))
        .finally(() => setTimeout(follow, 2000));
    follow();
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number.parseInt(process.argv[2] ?? "", 10);
  if (!Number.isInteger(port) || port < 1) throw new Error("Ghostex must supply a valid {port} argument");
  start(port);
}
