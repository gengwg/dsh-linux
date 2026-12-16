// Official and curated connectors that register an MCP server under a fixed name. An
// imported server of that name would take the name first and leave the
// connector stuck on "Cannot connect", so the installed connector wins.
// They are installed per profile, not into the runtime, and no plugin loads
// them; the pipeline's upstream-package check reads this list to skip them.
export const CONNECTOR_SERVERS = {
  '@deepseek-ai/dsh-notion': 'notion',
  '@deepseek-ai/dsh-linear': 'linear',
  '@deepseek-ai/dsh-tencent-docs': 'tencent-docs',
  'dsh-slack-connector': 'slack',
}
