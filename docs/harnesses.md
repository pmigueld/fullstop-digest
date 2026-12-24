# Connecting your assistant

Fullstop Digest does not gather anything itself. Something else has to read your sources once a day and post the result. This guide calls that your assistant, but a plain script works too.

## What it needs

| Requirement | Why |
| --- | --- |
| **A schedule** | To run once a day without you |
| **An HTTPS POST with custom headers** | To send the digest to your app |
| **Somewhere to keep a secret** | To hold the credentials outside the prompt |
| **Access to your sources** | To read pages, not guess from headlines |

Many chat apps have the first and last but not the middle two. If yours cannot send a request with a secret header, it cannot post by itself. Test that before you spend time on the prompt.

## Give it the prompt

1. Sign in to your app and open `/prompt`.
2. Write what you want to read, set your topics, and save.
3. Choose **Copy prompt**. Without JavaScript, select the text under **Complete prompt** and copy it.
4. Paste it into your assistant's scheduled task.
5. In the pasted copy, replace every `<auth-header-file>` with the full path to your credentials, such as `/home/me/.config/fullstop-digest/auth-headers`. Give the path, never the contents. Skip this step if a separate script does the sending.

Paste it again whenever you change the prompt or update the app. Your assistant does not fetch it.

## Give it the credentials

**Never put tokens in `/prompt` or in a chat.** The assistant should use them at the moment it posts, without seeing them if possible.

The [self-hosting guide](self-host.md#4-set-the-posting-token) leaves every header you need in `.deploy/auth-headers`. If your assistant runs on the same computer, copy the file somewhere stable and private:

```bash
mkdir -p ~/.config/fullstop-digest
install -m 600 .deploy/auth-headers ~/.config/fullstop-digest/auth-headers
```

`curl` reads the file directly, so its contents stay out of the command line:

```bash
curl -H @"$HOME/.config/fullstop-digest/auth-headers" ...
```

On a hosted service, put each value in its secret store instead and send three headers: `CF-Access-Client-Id`, `CF-Access-Client-Secret` and `Authorization: Bearer <token>`. With `INGEST_ACCESS=bypass`, you need only the last one.

## Keep the key away from the assistant

An assistant that reads the open web can be tricked by text on a page. The safest setup splits the work: the assistant only writes the digest, and a small script sends it.

Save this as `send-digest.sh` in a new folder outside the project, and set `app` to your address:

```bash
#!/usr/bin/env bash
set -euo pipefail
umask 077

app="https://fullstop-digest.<your-subdomain>.workers.dev"
auth="$HOME/.config/fullstop-digest/auth-headers"
digest="${1:?Usage: send-digest.sh digest.json}"

jq -e . "$digest" > /dev/null
reply="$(mktemp)"
trap 'rm -f "$reply"' EXIT

for pause in 0 30 120; do
  sleep "$pause"
  code="$(curl -sS --max-time 30 -o "$reply" -w '%{http_code}' \
    -H "@$auth" -H 'Content-Type: application/json' \
    --data-binary "@$digest" "$app/api/digests")" || code=000
  case "$code" in
    200 | 201) exit 0 ;;
    000 | 5??) ;;
    *) break ;;
  esac
done

echo "The digest was not saved (HTTP $code)." >&2
head -c 2000 "$reply" >&2
exit 1
```

It says nothing when it works. It retries connection and server errors, and stops on anything that needs you. Sending the same day twice is safe: the second replaces the first.

The recipes below use this script. Save your copied prompt as `prompt.txt` in the same folder, and make the scripts executable with `chmod +x *.sh`.

This is only as strong as the limits on the assistant. If it can run any command as you, it can still read the header file.

## Claude Code

Save as `run.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
rm -f digest.json

claude -p "$(cat prompt.txt)

For this run, do not send the digest or write any files. Reply with only the JSON object, without a code fence. A separate script sends it." \
  --restricted --strict-mcp-config \
  --tools "WebSearch,WebFetch" --allowedTools "WebSearch,WebFetch" > digest.json

./send-digest.sh digest.json
```

The assistant can only search and read web pages. It has no tool to read or write files or run commands, so a page that tricks it cannot reach your keys or change your scripts. The shell saves its reply to `digest.json`.

- `--tools` lists the only built-in tools it gets. `--allowedTools` approves them in advance, but does not limit it to them.
- `--restricted` ignores your Claude Code settings, and `--strict-mcp-config` leaves out your connected MCP servers.

Tested with Claude Code 2.1.357. If yours does not know an option, update it. Do not remove the option.

## Codex

Use the same `run.sh`, but replace the `claude` command. Codex saves its final answer to the file, so it needs no write access:

```bash
codex --search exec --sandbox read-only --skip-git-repo-check \
  --ignore-user-config --disable shell_tool --disable unified_exec \
  --output-last-message digest.json \
  "$(cat prompt.txt)

For this run, do not send the digest or write any files. Reply with only the JSON object, without a code fence. A separate script sends it."
```

Keep all three options on the second line. `--sandbox read-only` stops changes, but still lets commands read your files and environment, including your keys. The two `--disable` options remove the command tools. `--ignore-user-config` leaves out add-ons from your own Codex settings, which could run commands too.

Tested with codex-cli 0.180.0. If yours does not know an option, update it. Do not remove the option.

## Run it every day

Run `./run.sh` by hand first and check your page. Then add it to `crontab -e`, here for 07:00:

```cron
PATH=/usr/local/bin:/usr/bin:/bin
0 7 * * * /path/to/digest/run.sh >> /path/to/digest/run.log 2>&1
```

- Cron has a short `PATH`. Add the folders that hold `claude` or `codex`, `curl` and `jq`.
- Cron uses the computer's time zone. The digest's date must be within a day of today in your app's `TIME_ZONE`.
- The computer has to be awake. A small server or a hosted scheduler avoids that.

## OpenClaw and similar agents

Agents that stay running usually have their own scheduler. In OpenClaw, see `openclaw cron --help`; the options vary by version.

1. Create a daily job in a fresh session, so earlier chats do not affect it.
2. Use the copied prompt as the message.
3. Keep the header file on the agent's own machine and put its path in place of `<auth-header-file>`.
4. Send failures to a chat you read. Successful runs should be silent.

These agents often have broad access to a machine. If yours can run a separate command after the agent finishes, let `send-digest.sh` do the posting.

## RSS and a script

You may not need an agent. A short script can:

1. Fetch a fixed list of RSS or Atom feeds.
2. Keep entries from the last day and drop links already sent.
3. Ask a language model to choose and summarize, using part 1 of your prompt and the text you fetched.
4. Build the JSON, checking it against [`schema/digest.schema.json`](../schema/digest.schema.json).
5. Run `./send-digest.sh digest.json`.

This is the most predictable option. The model sees only feeds you chose, and links can come from the feed instead of the model. You can also skip the model and pick items yourself.

## Grok Bot and other hosted assistants

Hosted assistants with scheduled tasks differ, and their features change. Before relying on one, ask it to do a trial run and confirm that it can:

- send a POST request with custom headers, not only read web pages
- take those headers from a file or secret store that is not part of the chat
- do both during a scheduled run, not only while you are chatting

If all three work, paste the full prompt into the scheduled task and give it the location of the credentials.

If it can keep a secret but send only an `Authorization` header, `INGEST_ACCESS=bypass` makes it work at the cost of one layer of protection. Read [what that changes](../SECURITY.md#ingest_accessbypass) first.

If it cannot keep a secret, do not paste one into the chat. Use one of the recipes above.

## When something goes wrong

| Result | Meaning | What to do |
| --- | --- | --- |
| `200`, `201` | Saved | Nothing |
| `400` | A field is wrong | Read `issues`. Copy the prompt again if the app was updated. |
| `401` with `"error":"unauthorized"` | Wrong posting token | [Replace it](self-host.md#replace-the-posting-token) and update your copies |
| Redirect, `403` or any other `401` | Access refused the request | Check the two `CF-Access` headers and whether the service token expired |
| `5xx`, no reply | Temporary failure | Try again later |

A good assistant is silent on success and speaks up on failure. If your page is empty and you heard nothing, check the schedule first.
