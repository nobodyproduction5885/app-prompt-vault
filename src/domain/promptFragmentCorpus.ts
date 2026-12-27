import { PROMPT_FRAGMENT_SCHEMA, promptFragmentSchema } from "./promptFragments.js";
import type { PromptFragment } from "./promptFragments.js";

// Synthetic local wording, not copies of organization standards or private prompts.
// Existing stored versions are never refreshed when this bundled starter set changes.
export const PROMPT_FRAGMENT_STARTER_CORPUS: readonly PromptFragment[] = [
  {
    id: "local/connector-review", title: "Connector review handoff",
    triggers: ["connector review", "connector first"], aliases: ["review connector work"],
    applicability: ["review", "handoff"],
    body: "Review the connector work, finish the authorized connector steps, and list only the remaining local work with its validation requirements.",
  },
  {
    id: "local/local-handoff", title: "Local agent handoff",
    triggers: ["local handoff", "agent handoff"], aliases: ["continue locally"],
    applicability: ["handoff", "validation"],
    body: "Continue locally from the specified branch and commit. Review the existing changes, run the required checks, and report any remaining blockers.",
  },
  {
    id: "local/repository-preflight", title: "Repository preflight",
    triggers: ["repo preflight", "repository preflight"], aliases: ["check repository state"],
    applicability: ["repository", "validation"],
    body: "Verify the current branch, commit, remote, working tree, and existing worktrees before changing files. Preserve unrelated work and local data.",
  },
  {
    id: "local/read-only-review", title: "Read-only review",
    triggers: ["read only", "inspect only"], aliases: ["readonly review"],
    applicability: ["review", "repository"],
    body: "Inspect the relevant files and report findings with evidence. Do not change files, repository state, settings, issues, or pull requests.",
  },
  {
    id: "local/branch-continuation", title: "Branch continuation",
    triggers: ["continue branch", "branch continuation"], aliases: ["existing pull request"],
    applicability: ["repository", "handoff"],
    body: "Continue on the specified branch and existing pull request. Keep the change bounded, preserve unrelated work, and leave the pull request unmerged.",
  },
  {
    id: "local/validation-report", title: "Validation report",
    triggers: ["validation report", "report checks"], aliases: ["acceptance evidence"],
    applicability: ["validation", "review"],
    body: "Report the checked commit, commands, test counts, and results. Separate passed, failed, blocked, and unrun checks, with concise evidence for each.",
  },
].map((entry) => promptFragmentSchema.parse({
  ...entry, schema: PROMPT_FRAGMENT_SCHEMA, version: "1.0.0", provenance: { kind: "local" },
}));
