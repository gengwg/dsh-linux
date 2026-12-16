# Slack connector: industry evidence

Checked 2026-12-15 against first-party product documentation, specifications, and engineering material. This note supports two decisions: ship an optional OAuth connector rather than bundle a workspace app, and distinguish non-sensitive drafts from consequential sends without treating every write as harmless.

## Slack and MCP constraints

- Slack's official server is `https://mcp.slack.com/mcp` over Streamable HTTP. Only internal and Marketplace apps can use it; unlisted apps cannot. It separates message drafting from sending and scheduling. ([Slack MCP overview](https://docs.slack.dev/ai/slack-mcp-server), [GA announcement](https://docs.slack.dev/changelog/2026/02/17/slack-mcp))
- A custom harness must use a pre-registered app because Slack does not support Dynamic Client Registration. Loopback redirects and workspace-admin approval are documented setup requirements. ([Connect to agent harnesses](https://docs.slack.dev/ai/slack-mcp-server/connect-to-harnesses))
- PKCE supports public desktop clients with S256. Enabling it marks the app as a public client and is one-way without Slack support. PKCE does not remove app registration, and exact client behavior still needs an end-to-end check. ([Using PKCE](https://docs.slack.dev/authentication/using-pkce), [PKCE GA](https://docs.slack.dev/changelog/2026/03/30/pkce))
- MCP does not prescribe a particular approval interface. Clients should let people deny tool invocations and inspect inputs before sensitive operations, so approval policy belongs to the client product. ([MCP Tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools))

## Draft and approval UX

Claude's interactive connectors distinguish a prepared draft from explicit confirmation of the consequential action. Ashby similarly previews actions with confirm/reject controls. These support a draft-first interface, not an assumption that every draft is risk-free. ([Claude interactive connectors](https://support.claude.com/en/articles/13454812-use-interactive-connectors-in-claude), [Ashby Marketplace listing](https://api.slack.com/marketplace/APZMFK2G0-ashby))

CoreWeave is a useful counterexample to universal per-write confirmation: its console agent says it does not ask before running a write tool. Approval behavior is therefore a product choice, not an industry invariant. ([CoreWeave Mission Control Agent](https://docs.coreweave.com/observability/mission-control-agent/use))

## Neocloud operations

- **CoreWeave:** Mission Control Agent gathers metrics, logs, dashboards, resource state, and documentation as the signed-in user. Organization settings enable a limited write set. Mission Control MCP exposes mostly read-only tools to external clients. ([Agent](https://docs.coreweave.com/observability/mission-control-agent), [MCP](https://docs.coreweave.com/observability/mission-control-mcp))
- **Crusoe:** its preview MCP server is local stdio with CLI credentials. Create, update, and delete tools are disabled by design. It also warns that read-only MCP tools do not stop an agent from changing infrastructure through a separate shell. ([Crusoe Cloud MCP](https://docs.crusoe.ai/reference/mcp-server))
- **Nebius:** Echo uses the user's IAM roles, asks before resource changes, and presents deployment plans for Allow/Deny. Its gateway supports read-only enforcement and per-service/method selectors and warns against permanently approving generic invocation. ([Echo](https://docs.nebius.com/ai-agents/nebius-echo), [MCP Gateway](https://docs.nebius.com/ai-agents/mcp-gateway))
- **Together AI:** the Zomato Zia case study separates action selection, verification, and policy checks before consequential actions. Together's support docs separately describe Slack ticket creation and time-limited account access; they do not document an AI support agent. ([Zia case study](https://www.together.ai/customers/zomato), [Support](https://docs.together.ai/docs/administration/support))
- **Lambda:** its agent-containment write-up covers least-privilege credentials, a separate policy process, controlled egress, and explicit limits of the design rather than a customer-support product. ([Engineering blog](https://lambda.com/blog/keeping-100k-battles-of-untrusted-agent-code-in-their-lane))

No first-party public example was found among these vendors of a production Slack-based AI customer-support agent matching this connector. Nebius does have a general [Slack bot workshop](https://nebius.com/events/webinar-build-an-expert-agentic-slack-bot), and Together documents a Slack ticket workflow, but neither establishes that product category.

## Implementation consequences

1. Use Slack's official server with a pre-registered app and least-privilege user OAuth. Do not ship an internal app identity, browser-session tokens, or secrets in this public repository.
2. Keep draft and send as distinct effects. Non-sensitive reviewable drafts may be low risk; sends, schedules, publishing, file shares, and sensitive content still need their appropriate gate.
3. Default infrastructure integrations to read-only. Enable writes separately, bind them to the user's permissions, request action or plan approval where warranted, and verify resulting state.
4. Keep installation optional. A curated catalog can admit a reviewed package, but enabling it and connecting Slack data remain separate user choices.
