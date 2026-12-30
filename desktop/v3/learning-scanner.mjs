import { fail, fingerprint, requireThat } from "./learning-access.mjs";
import { noReviewNeeded, writtenItem } from "./learning-metrics.mjs";

// SOURCE can mean that the entire library changed. An unclassified READ
// error cannot establish that the failure is confined to one transcript.
const localGaps = new Set([
  "CHANGED",
  "MOVED",
  "ENOENT",
  "IDENTITY",
  "MALFORMED",
  "CONFLICT",
  "EMPTY",
  "TAIL",
  "CUTOFF",
  "LIMIT",
  "UNSUPPORTED",
]);

export function checkReadOnlyGaps(gaps) {
  if (!gaps?.length) return;
  if (gaps.some((g) => g.code === "ACCOUNT_CHANGED")) fail("ACCOUNT_CHANGED");
  if (gaps.some((g) => ["SOURCE", "PERMISSION", "GRANT"].includes(g.code)))
    fail("grant");
  requireThat(
    gaps.every((g) => localGaps.has(g.code)),
    "failed",
  );
}

export function scannerPlan(p) {
  if (!p?.extractModel) return p;
  const config = (stage) => ({
    model: p[stage + "Model"],
    effort: typeof p.effort === "object" ? p.effort?.[stage] : p.effort,
  });
  return {
    agent: p.agent,
    accountRef: p.accountRef,
    contractVersion: p.contractVersion,
    extract: config("extract"),
    verify: config("verify"),
    allowPrevious: p.allowPrevious === true,
  };
}

// Only the scanner's confirmed, host-side feeds can create these requests.
// Neither locators nor grants are accepted from the renderer.
export function installLearningScanner(ctx, service) {
  const api = () => ctx.transcriptScanner;
  let connected = false;
  const input = ({ batchId, source, ordinal, signal }) => ({
    batchId,
    source,
    ordinal,
    signal,
  });
  ctx.onHistoryBatch = async (b) => {
    const plan = scannerPlan(b.processorPlan);
    if (!plan) return;
    const jobs = Object.entries(b.feeds)
      .flatMap(([source, entries]) =>
        entries.map((x) => ({
          source,
          sourceRef: x.sourceRef,
          sourceRev: x.sourceRev,
          sessionId: x.sourceRef,
          accountRef: x.accountRef ?? source,
          ordinal: x.ordinal,
          range: { ordinal: x.ordinal, end: x.end },
          scanner: true,
          lengthHint: x.end,
        })),
      )
      .sort((a, b) => a.ordinal - b.ordinal);
    if (b.jobs && b.grant) {
      const assigned = b.jobs.map((j) => ({
        ...j,
        ordinal: j.range.ordinal,
        source: j.range.source,
        scanner: true,
        lengthHint: j.range.end,
      }));
      return service.enqueue({
        ...b,
        jobs: assigned,
        processorPlan: plan,
        scanner: true,
      });
    }
    const readRange = jobs.map((j) => j.sourceRef);
    const grant = {
      grantRev: b.epoch || 1,
      readRange,
      processors: ["extract", "verify"].map((purpose) => ({
        purpose,
        agent: plan.agent,
        accountRef: plan.accountRef,
        allowedRefs: readRange,
        expiry: b.expiry ?? Date.now() + 86400000,
      })),
    };
    return service.enqueue({
      ...b,
      jobs,
      grant,
      processorPlan: plan,
      scanner: true,
    });
  };
  return {
    get ready() {
      return connected && !!api();
    },
    async connect() {
      if (connected || !api()) return;
      connected = true;
      const history = ctx.api.historyRange;
      if (history)
        ctx.api.historyRange = async (d) => {
          const controls = ["pause", "resume", "cancel", "revoke"];
          if (!controls.includes(d?.action) || !service.has(d.batchId))
            return history(d);
          if (d.action === "revoke") requireThat(d.confirm === true, "grant");
          if (d.action !== "resume") {
            const complete = await service.control({
              action: d.action,
              batchId: d.batchId,
              confirm: d.confirm,
            });
            requireThat(complete, "storage");
          }
          const result = await history(d);
          if (d.action === "resume")
            await service.control({ ...d, epoch: result?.epoch });
          return result;
        };
      await service.recover(true);
    },
    async locate(job, signal) {
      return api().readRange({
        ...input(job),
        cursor: job.cursorToken,
        signal,
      });
    },
    async checkpoint(job, page) {
      await api().checkpoint({ ...input(job), page });
    },
    readOnlyVersion(job, batch, signal) {
      requireThat(connected && api(), "grant");
      return api().readOnlyVersion(job, batch, signal);
    },
    async reread(job, signal, { readOnly = false } = {}) {
      // reread() opens the entire page. For a multi-event page, read it
      // once and compare every ordered locator before exposing any event.
      if (readOnly || job.locators.length > 1 || job.gapDigest) {
        const request = {
          ...input(job),
          cursor: job.cursorToken,
          signal,
        };
        const page = readOnly
          ? await api().readOnlyRange(request)
          : await api().readRange(request);
        if (readOnly) checkReadOnlyGaps(page.gaps);
        requireThat(
          (job.gapDigest
            ? fingerprint(page.gaps) === job.gapDigest
            : !page.gaps.length) &&
            fingerprint(page.events.map((e) => e.locator)) ===
              fingerprint(job.locators),
          "source",
        );
        return page.events;
      }
      const events = [];
      for (const locator of job.locators) {
        signal.throwIfAborted();
        events.push(
          await api().reread({ batchId: job.batchId, locator, signal }),
        );
      }
      return events;
    },
    async settle(job, jobs, batch) {
      const list = jobs.filter((j) => j.sessionKey === job.sessionKey);
      if (
        list.some(
          (j) => !["done", "failed", "pending", "skipped"].includes(j.state),
        )
      )
        return;
      const blocked = ["failed", "pending", "skipped"].find((s) =>
        list.some((j) => j.state === s),
      );
      const state =
        blocked ??
        (list.some((j) => j.results?.some(writtenItem))
          ? "written"
          : list.every(noReviewNeeded)
            ? "no_content"
            : "processed");
      // checked closes the scanner checkpoint for recovery, including a
      // review that wrote nothing. Review counts come from the job audits.
      await api().settle({
        ...input(job),
        epoch: batch.epoch,
        state,
        checked: !blocked,
        analyzed: list.every((j) => j.extracted),
      });
    },
  };
}

// Reject accidental plaintext in source-owned cursor/locator extensions.
export function durableLocator(x) {
  if (x == null || typeof x === "number" || typeof x === "boolean") return x;
  if (typeof x === "string") {
    requireThat(
      x.length <= 4096 &&
        !/^(?:\/|~|file:|[a-z]:[\\/]|\\\\)|[\p{Cc}]/iu.test(x),
      "locator",
    );
    return x;
  }
  if (Array.isArray(x)) return x.map(durableLocator);
  const pairs = Object.entries(x);
  requireThat(
    pairs.every(
      ([k]) =>
        !/[/\\\p{Cc}]|^(?:text|body|prompt|secret|path|password|title|content|token|cwd|workspace_?uris|workspace_?path|working_?directory|apiKey|quote)$/iu.test(
          k,
        ),
    ),
    "locator",
  );
  return Object.fromEntries(pairs.map(([k, v]) => [k, durableLocator(v)]));
}
export function scannerChild(j, next) {
  return {
    ...j,
    range: { ordinal: j.ordinal, end: j.range.end, cursor: fingerprint(next) },
    cursorToken: durableLocator(next),
  };
}
