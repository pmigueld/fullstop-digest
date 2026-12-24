# Fullstop Digest

**A daily digest that ends.**

Fullstop Digest is a private web page with a few things worth reading today. Your own AI assistant or script picks them and posts them once a day. You read the page, reach the end, and get on with your morning.

It is a reader, not an AI. It works with whatever you already use to gather and summarize, as long as that tool can send one HTTPS request a day.

## Why a page that ends

A feed has no last item, so stopping is always your job. A daily page does that job for you:

- **At most 10 items a day.** The app rejects an eleventh.
- **Why it matters comes first.** You can skip an item before you open it.
- **No like or view counts, badges, streaks or notifications.**
- **Quiet days are fine.** A short day is marked as one, not padded.

You decide what gets in by writing the prompt your assistant follows.

## Try it in a minute

You need Node.js 22.19 or later. You do not need a Cloudflare account.

```bash
npm install && npm run demo
```

Open <http://127.0.0.1:8787> to read a sample day.

## What you get

- **Today, Archive and Saved.** Mark items read, save them for later, or filter by topic.
- **A prompt page.** At `/prompt`, write what you want to read and list your topics. The app adds the delivery instructions, and you copy the result into your assistant. Changes need no redeploy.
- **Any public source.** Items can link to any public `https://` page: blogs, papers, newsletters, forums, or posts on X.
- **Works on slow and simple screens.** Reading, saving and editing work without JavaScript. E-ink mode is black on white with no motion.
- **Private by default.** Only your email address can sign in. Images from other sites stay off until you allow their hosts and choose **Show images**.

## How it works

```
your prompt ──▶ your assistant or script ──▶ POST /api/digests ──▶ your page
 (/prompt)        (runs once a day)           (two credentials)     (sign-in)
```

The app runs on Cloudflare Workers with a D1 database, and Cloudflare Access handles sign-in. It never fetches the pages your digest links to, and it never calls an AI model.

## Put it online

The Cloudflare free tier is enough for one reader. With a Zero Trust team, a workers.dev subdomain and an API token ready, create a settings file that only you can read:

```bash
touch .env.deploy && chmod 600 .env.deploy
```

Open it in an editor and add your values. Git ignores the file, and typing the token there keeps it out of your shell history.

```bash
CLOUDFLARE_API_TOKEN=...
CLOUDFLARE_ACCOUNT_ID=...
ACCESS_EMAIL=you@example.com
TIME_ZONE=UTC
```

Then deploy:

```bash
( set -a; . ./.env.deploy; npm run deploy )
```

Next, set the posting token, copy your prompt from `/prompt`, and schedule your assistant. The [self-hosting guide](docs/self-host.md) covers every step.

## Documentation

- [Self-hosting](docs/self-host.md): deploy, automate, update, back up, remove
- [Connecting your assistant](docs/harnesses.md): what it needs, with recipes
- [Writing a good prompt](docs/prompting.md): get a digest worth opening
- [Example prompt](examples/prompt.example.md) and [example digest](examples/digest.example.json)
- [Security](SECURITY.md): what is protected and what is not
- [Contributing](CONTRIBUTING.md)

## Digest API

`POST /api/digests` stores one day. Posting the same date again replaces that day and keeps its read and saved marks. The replaced version is no longer shown, but [stays in your database](docs/self-host.md#delete-replaced-digests) until you delete it.

```json
{
  "date": "2026-01-15",
  "items": [
    {
      "title": "A tide-pool survey finds more species than expected",
      "url": "https://example.com/tide-pool-survey",
      "author": "Example Field Notes",
      "summary": "Volunteers counted species along one stretch of shore for a year. The total was higher than earlier estimates.",
      "why_it_matters": "Careful counting by volunteers can change what we think we know about a place.",
      "topic": "science"
    }
  ]
}
```

| Digest field | Required | Rules |
| --- | --- | --- |
| `date` | yes | `YYYY-MM-DD`, within one day of today in `TIME_ZONE` |
| `items` | yes | 1 to 10 items, each link once |
| `generated_at` | no | ISO 8601 date and time with an offset |
| `short_day` | no | `true` marks a deliberately short day |
| `note` | no | A note for the day, up to 2,000 characters |
| `also_notable` | no | One string, or 1 to 20 strings, up to 280 characters each |

| Item field | Required | Rules |
| --- | --- | --- |
| `title` | yes | Up to 200 characters |
| `url` | yes | A public `https://` address |
| `author` | yes | Who wrote or published it, in one line of up to 100 characters. For a post on X, the handle without `@`; it must match the link |
| `summary` | yes | Up to 1,000 characters |
| `why_it_matters` | yes | One line, up to 280 characters |
| `topic` | yes | Lowercase words joined by hyphens, up to 32 characters |
| `caveats` | no | 1 to 3 of `unconfirmed`, `tiny-post`, `non-english` |
| `caveat_note` | no | Up to 280 characters |
| `media_thumbnail_url` | no | A public `https://` image. Kept only if its host is in `IMAGE_HOSTS`; otherwise dropped |
| `engagement` | no | Accepted for compatibility, never shown |

Unknown fields are rejected. The full definition is in [`schema/digest.schema.json`](schema/digest.schema.json).

| Status | Meaning |
| --- | --- |
| `201` | New day stored |
| `200` | Existing day replaced |
| `400` | Something in the digest is wrong; `issues` says what and where |
| `401` | The posting token is missing or wrong. With a service token, Access can also answer `401`. |
| Redirect or `403` | Cloudflare Access refused the request before it reached the app |

`GET /api/health` is public and returns only the running version and when it was deployed.

## License

[MIT](LICENSE)
