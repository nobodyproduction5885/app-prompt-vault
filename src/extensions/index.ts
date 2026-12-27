// Internal lifecycle observation only. Built-ins are statically imported by app entrypoints.
export { PluginHost } from "./PluginHost.js";
export type {
  PromptVaultPlugin,
  PromptVaultPluginContext,
} from "./types.js";
export { createAuditTrailPlugin } from "./plugins/auditTrailPlugin.js";
export { createOperationalTelemetryPlugin } from "./plugins/operationalTelemetryPlugin.js";
