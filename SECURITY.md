# Security

Fullstop Digest is built for one reader on their own Cloudflare account.

## Report a vulnerability

Please do not open a public issue. On GitHub, open the repository's **Security** tab and choose **Report a vulnerability**. Include the steps to reproduce it and what an attacker could gain. Leave out real tokens, email addresses and digest content.

Fixes go to the latest version on `main`.

## What protects what

| Part | Protection |
| --- | --- |
| Reading pages, `/prompt` | Cloudflare Access sign-in. The Worker then checks the signed Access token itself, including your email address. |
| `POST /api/digests` | `INGEST_TOKEN`, plus a Cloudflare Access service token by default |
| `GET /api/health` | None. It is public and shows only the version, build and deploy time. |
| Page actions and prompt edits | Refused when they come from another website |
| Links and text in a digest | Links must be public `https://` addresses. All text is escaped before display. |
| Scripts | A content security policy allows only the app's own script |

If the Access settings are missing, every page is refused. The local sign-in bypass works only on `localhost`, `127.0.0.1` and `[::1]`.

### Why `ACCESS_EMAIL` is required

Cloudflare Access decides who reaches the app, and its policy is easy to widen by accident. With `ACCESS_EMAIL` set, the Worker accepts only that address, even if the policy lets in someone else or another service token.

## Your prompt is sensitive

You paste your prompt into an assistant that may be able to run commands or read files. Someone who can change the prompt may be able to control that assistant.

- Only the signed-in page can change the prompt. The posting token cannot.
- There is no `GET /api/prompt`. An assistant that fetched its own instructions would obey whatever was stored there.
- Read the prompt before you paste it, especially if you did not make the last change. Saving removes invisible characters that could hide instructions. The few it keeps are needed for emoji and for scripts such as Persian and Arabic.

**Never put secrets in the prompt.** The page refuses your real `INGEST_TOKEN` and private keys, and warns about text that looks like a key. It cannot recognize every secret.

The prompt is stored as plain text in your D1 database. Anyone with D1 access to your Cloudflare account can read it.

## Web pages can lie to your assistant

A page your assistant reads may contain text meant to give it orders. The generated instructions tell it to treat page text as information, not instructions. That helps, but it is not a guarantee.

Give the assistant as little access as you can. The safest setup lets it only search and read the web, while a separate script holds the credentials and sends its reply. See [Keep the key away from the assistant](docs/harnesses.md#keep-the-key-away-from-the-assistant).

## Credentials

`.deploy/auth-headers` holds what your assistant or script needs to post.

- Keep it readable only by you (`chmod 600`), and never commit it.
- Pass it to `curl` with `-H @file`, so the values stay out of the command line and the prompt.
- If it leaks, replace the posting token and rotate the service token. See [Replace the posting token](docs/self-host.md#replace-the-posting-token).

Someone with these credentials can replace the digests for yesterday, today and tomorrow. They cannot read your pages or change your prompt.

### `INGEST_ACCESS=bypass`

This setting removes the service token check from the API, so anyone on the internet can reach it and only `INGEST_TOKEN` guards posting. Cloudflare Access also stops logging those requests. Use it only if your tool cannot send extra headers.

## Images and links

A remote image tells its host your IP address and when you opened the page. A digest written by a tricked assistant could also hide private text inside an image address. For that reason `IMAGE_HOSTS` is empty by default and no outside images load. Add only exact hosts you trust. Even then, images appear only after you choose **Show images**.

Opening a link is an ordinary visit to that site. The app does not send it a referrer. Each item shows the link's real host, so check it before you open anything.

## What this does not protect against

- Someone who controls your Cloudflare account, your email inbox or your GitHub deployment
- An assistant or computer that is already compromised
- False or badly chosen items. The app checks the format of a digest, not whether it is true.

Rejected posts are logged with the reason and the sender's IP address. Tokens, digest text and prompts are not logged.
