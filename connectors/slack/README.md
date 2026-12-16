# Slack connector

Read Slack channels and threads, search conversations, inspect users and files, and prepare message drafts through [Slack's official remote MCP server](https://docs.slack.dev/ai/slack-mcp-server). The server is `https://mcp.slack.com/mcp` over Streamable HTTP; SSE is not used.

This bundle is configuration only. It contains no Slack app identity, Client Secret, browser-session token, or host code. Tools load on demand. The requested scopes permit reading and message creation, including drafts, sends, and schedules. Drafts are preferred for review; actual sends and scheduled messages must be explicitly reviewed and authorized. The scopes do not include channel administration, reactions, pins, list writes, to-do writes, or file writes.

## Requirements

- A Slack workspace where you may create or reuse an app. Only **internal apps** and **Marketplace apps** can use Slack's MCP server; unlisted apps cannot.
- A workspace administrator's approval if the workspace requires it.
- The app's **Client ID**. Keep the **Client Secret** out of chat and this repository. DSH uses PKCE for this connection and does not ask for the secret here.

Slack **does not support Dynamic Client Registration**, so DSH cannot register an app for you.

## Prepare the Slack app

Follow [Slack's harness setup](https://docs.slack.dev/ai/slack-mcp-server/connect-to-harnesses):

1. Open [Slack app settings](https://api.slack.com/apps), create an app or select an existing one.
2. Under **Features → Agents**, enable **Slack Model Context Protocol (MCP) Server**.
3. Under **OAuth & Permissions**, add these scopes under **User Token Scopes**, not Bot Token Scopes:

   ```text
   channels:history groups:history mpim:history im:history
   channels:read groups:read mpim:read im:read
   search:read.public search:read.private search:read.mpim search:read.im
   search:read.users users:read files:read chat:write
   ```

4. Enable **PKCE** on the same page. Slack marks an app with PKCE enabled as a public client; enabling it is one-way without Slack support.
5. Under **Redirect URLs**, add both of these exactly, with no port or trailing slash:

   ```text
   http://127.0.0.1
   http://localhost
   ```

   Click **Save URLs**, reload the page, and verify both persisted. Slack accepts any loopback port and callback path on those hosts, including DSH's changing port.
6. Open **Basic Information** and copy the **Client ID**. Do not copy the Client Secret into this package or a chat.

## Connect DSH

1. Install and enable `dsh-slack-connector`.
2. Open **Plugins → Connectors → Custom MCP servers → Slack**.
3. In the server settings, enter the **Client ID**, leave the scope unchanged unless you need fewer permissions, and save.
4. Choose **Connect**, select the Slack workspace in the browser, and approve the app.
5. Choose **Test connection**, then ask the agent to read a Slack profile or thread. Drafts are created for review in Slack's **Drafts & Sent**, not sent automatically. The same `chat:write` scope also enables send and schedule tools, and those actions must be explicitly reviewed and authorized.

The OAuth grant stays in DSH's credential store. Disabling the server stops its connection and removes its tools. Use **Sign out** on the server page to delete the local grant; that does not revoke the token remotely.

## Troubleshooting

- **`redirect_uri did not match any configured URIs`**: add both loopback hosts above and save them. `localhost` and `127.0.0.1` are different hosts to Slack.
- **Dynamic Client Registration failed**: enter the Client ID before choosing Connect; Slack does not support automatic registration.
- **Missing tools or insufficient scope**: check the User Token Scopes and MCP feature, then authorize again after changing scopes.
- **Authorization unavailable**: check workspace-admin approval and whether the app is internal or Marketplace, not unlisted.

## Development

Run the contract checks with `node --test connectors/slack/test/contract.test.mjs`. The `source` entry in `packaging/curated.json` pins a reviewed full Git commit and package directory. A local `path` entry is for compatibility preflight only and is not publishable.

The packaging and approval decisions are grounded in [first-party industry evidence](../../docs/research/2026-12-15-slack-connector-industry.md).
