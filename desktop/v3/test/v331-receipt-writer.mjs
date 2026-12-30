import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { promptVersion } from "../learning-access.mjs";
export const version331 = "episode-3.3.1";
export const version332 = "episode-3.3.2";
export const version333 = "episode-3.3.3";
export const version335 = "episode-3.3.5";
export const version336 = "episode-3.3.6";
export const version338 = "episode-3.3.8";
export const version339 = "episode-3.3.9";
export const version3310 = "episode-3.3.10";
export const version3311 = "episode-3.3.11";
export const version3312 = "episode-3.3.12";
export const version3313 = "episode-3.3.13";
export const withHorizon = [
  version335,
  version336,
  version338,
  version339,
  version3310,
  version3311,
  version3312,
  version3313,
];
export const previousVersions = [
  version331,
  version332,
  version333,
  ...withHorizon,
];

// Give the synthetic writer a consistent host version before it derives
// job IDs, proofs and input digests. Only the version constant changes,
// only for the first boot. Every restart uses the unmodified reader.
export async function receiptWriter(version) {
  assert.ok(previousVersions.includes(version));
  const suffix = "?writer=" + version;
  const access = new URL("../learning-access.mjs", import.meta.url).href;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (
        context.parentURL?.endsWith(suffix) &&
        [
          "./learning-access.mjs",
          "./learning-association.mjs",
          "./episode-consolidator.mjs",
        ].includes(specifier)
      )
        return { ...result, url: result.url + suffix };
      return result;
    },
    load(url, context, next) {
      const result = next(url, context);
      // The synthetic writer uses the current receipt machinery. Restore
      // the text rules its release actually applied, never patch the reader.
      // Earlier hosts had no retroactive T26 rule for their own writes.
      if (url.endsWith("/learning-pipeline.mjs" + suffix))
        return {
          ...result,
          source: result.source
            .toString()
            .replace(
              "j.scanner && !usesOfferBoundary(j.extractorVersion)",
              "j.scanner && j.extractorVersion !== promptVersion",
            ),
        };
      if (url.endsWith("/episode-consolidator.mjs" + suffix))
        return {
          ...result,
          source: result.source
            .toString()
            .replace(
              "usesAdditive(job.extractorVersion) &&",
              [version3311, version3312, version3313].includes(version)
                ? "true &&"
                : "false &&",
            )
            .replace(
              "usesRuleBoundaries(job.extractorVersion) &&",
              [version3310, version3311, version3312, version3313].includes(
                version,
              )
                ? "true &&"
                : "false &&",
            ),
        };
      if (url !== access + suffix) return result;
      const source = result.source
        .toString()
        .replace(
          `export const promptVersion = "${promptVersion}"`,
          `export const promptVersion = "${version}"`,
        )
        // Feed the synthetic host the numbered selections used by these
        // fixtures. Restore the historical statement checks above; the
        // unmodified reader must still validate each recorded protocol.
        .replace(
          "export const usesAdditive = (version) =>",
          "export const usesAdditive = (version) => version === promptVersion ||",
        );
      return { ...result, source };
    },
  });
  try {
    const pipeline = await import("../learning-pipeline.mjs" + suffix);
    const scanner = await import("../transcript-scanner.mjs" + suffix);
    return {
      installEpisodeLearning: pipeline.installEpisodeLearning,
      installTranscriptScanner: scanner.installTranscriptScanner,
    };
  } finally {
    hook.deregister();
  }
}
