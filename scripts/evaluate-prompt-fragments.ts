import { performance } from "node:perf_hooks";
import { createPromptFragmentIndex } from "../src/domain/promptFragments.js";
import { PROMPT_FRAGMENT_STARTER_CORPUS } from "../src/domain/promptFragmentCorpus.js";
import { evaluateFragmentContext, evaluatePromptFragments, PROMPT_FRAGMENT_EVALUATION, PROMPT_FRAGMENT_EVALUATION_CORPUS } from "../src/domain/promptFragmentEvaluation.js";

const start = performance.now();
const index = createPromptFragmentIndex(PROMPT_FRAGMENT_EVALUATION_CORPUS);
index.choose(PROMPT_FRAGMENT_EVALUATION[0].query);
const coldBuildAndFirstLookupMs = performance.now() - start;
const latencies: number[] = [];
const baseline = evaluatePromptFragments();
const contextEvaluation = evaluateFragmentContext();
let deterministic = true;
for (let replay = 0; replay < 100; replay++) {
  deterministic &&= evaluatePromptFragments().fingerprint === baseline.fingerprint;
  deterministic &&= evaluateFragmentContext().fingerprint === contextEvaluation.fingerprint;
  for (const entry of PROMPT_FRAGMENT_EVALUATION) {
    const before = performance.now();
    index.choose(entry.query, 3);
    latencies.push(performance.now() - before);
  }
}
latencies.sort((left, right) => left - right);
const percentile = (fraction: number): number => Number(latencies[Math.ceil(latencies.length * fraction) - 1].toFixed(4));
console.log(JSON.stringify({
  ...baseline, contextEvaluation, deterministic, replays: 100, warmLookups: latencies.length,
  starterFragments: PROMPT_FRAGMENT_STARTER_CORPUS.length,
  starterJsonBytes: Buffer.byteLength(JSON.stringify(PROMPT_FRAGMENT_STARTER_CORPUS)),
  evaluationFragments: PROMPT_FRAGMENT_EVALUATION_CORPUS.length,
  coldBuildAndFirstLookupMs: Number(coldBuildAndFirstLookupMs.toFixed(4)),
  warmP50Ms: percentile(0.5), warmP95Ms: percentile(0.95), warmMaxMs: percentile(1),
  note: "Synthetic usefulness labels and single-character keystroke estimates; no real acceptance telemetry or hard latency threshold. Cold timing includes index construction, not process startup.",
}, null, 2));
if (!deterministic || contextEvaluation.correct !== contextEvaluation.cases || contextEvaluation.changedBodies || baseline.usefulTop1 !== baseline.usefulCases || baseline.ambiguousAbstentions !== baseline.ambiguousCases || baseline.correctNone !== baseline.expectedNoneCases || baseline.irrelevantSuggestions) process.exitCode = 1;
