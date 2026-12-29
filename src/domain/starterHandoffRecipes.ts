import type { HandoffRecipe } from "./handoff.js";

const toolkitBoundary = [
  "When this task materially authors or revises PowerShell, first resolve and verify the current PowerShell guidance commit approved by the target project.",
  "Read CHAT-HANDOFF.md and COMMANDS.md from that exact guidance commit before writing substantial PowerShell. If the project does not specify a toolkit, follow its local instructions.",
  "Do not embed a cached toolkit manual, invent toolkit commands, or treat a same-named local module as verified guidance.",
].join("\n");

export const STARTER_HANDOFF_RECIPES: readonly HandoffRecipe[] = [
  {
    id: "repo-inspect",
    version: "1.0.0",
    description:
      "Read-only inspection of the exact target repository with concise findings.",
    template: [
      "Inspect the exact current target repository before drawing conclusions.",
      "Read current repository-local guidance from the actual target rather than relying on a cached copy.",
      "Focus: {{param:focus}}",
      "Do not modify files, repository settings, issues, pull requests, branches, or refs.",
      "Report observed state separately from inference and identify anything that could not be verified.",
    ].join("\n"),
    parameters: {
      focus: {
        type: "string",
        required: true,
        description: "Specific inspection boundary.",
      },
    },
    allowedScope: {
      commit: false,
      push: false,
      maxPublication: "none",
      transports: ["clipboard"],
    },
  },
  {
    id: "bounded-change",
    version: "1.0.0",
    description:
      "Implement one explicit repository change boundary with risk-based local validation.",
    template: [
      "Work only inside this explicit change boundary: {{param:changeBoundary}}",
      "Read current target-repository guidance before editing.",
      toolkitBoundary,
      "Use focused tests while iterating; batch broader validation when the change boundary is coherent or risk warrants it.",
      "Validation emphasis: {{param:validationEmphasis}}",
      "Do not broaden the task, publish externally, or claim unperformed validation.",
    ].join("\n"),
    parameters: {
      changeBoundary: {
        type: "string",
        required: true,
        description: "The bounded implementation slice.",
      },
      validationEmphasis: {
        type: "string",
        required: true,
        description: "The validation areas that matter for this slice.",
      },
    },
    allowedScope: {
      commit: true,
      push: true,
      maxPublication: "private",
      transports: ["clipboard"],
    },
  },
  {
    id: "local-verify",
    version: "1.0.0",
    description:
      "Targeted local verification tied to the exact code or artifact actually tested.",
    template: [
      "Verify the exact current target and identify the code/artifact under test before reporting results.",
      toolkitBoundary,
      "Run only the checks needed for this verification boundary: {{param:checks}}",
      "Build/test tools may create ordinary ignored or disposable generated artifacts; that is permitted when required by the checks.",
      "Do not mutate user data, publish, install globally, or commit generated artifacts unless the task separately authorizes it.",
      "Distinguish PASS, FAIL, BLOCKED, and NOT RUN. Do not convert unavailable tooling into a pass.",
    ].join("\n"),
    parameters: {
      checks: {
        type: "string",
        required: true,
        description: "Exact validation/check boundary.",
      },
    },
    allowedScope: {
      commit: false,
      push: false,
      maxPublication: "none",
      transports: ["clipboard"],
    },
  },
  {
    id: "evidence-report",
    version: "1.0.0",
    description:
      "Produce a concise privacy-safe report from already collected validation evidence.",
    template: [
      "Report only evidence actually observed for the exact target: {{param:target}}",
      "Separate pure/unit, browser, native, and external-client observations where applicable.",
      "Use PASS, FAIL, BLOCKED, and NOT RUN precisely; do not imply fixture tests are live-client results.",
      "Omit prompt bodies, credentials, runtime arguments, absolute machine paths, usernames, SIDs, host identifiers, and raw logs.",
      "Include the tested commit/artifact identity when known and state any verification that remains unperformed.",
    ].join("\n"),
    parameters: {
      target: {
        type: "string",
        required: true,
        description: "Synthetic or privacy-safe target identifier.",
      },
    },
    allowedScope: {
      commit: false,
      push: false,
      maxPublication: "none",
      transports: ["clipboard"],
    },
  },
] as const;
