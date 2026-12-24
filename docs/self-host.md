# Self-hosting on Cloudflare

This guide takes you from a clone to a private page that your assistant can post to. The Cloudflare free tier is enough for one reader, and you do not need a custom domain.

## Before you start

You need:

- Node.js 22.19 or later, plus `curl`, `jq` and `openssl`
- A Cloudflare account with a **workers.dev subdomain**. Open **Workers & Pages** in the dashboard and accept one if you have not already.
- A **Zero Trust team**. Open [Zero Trust](https://one.dash.cloudflare.com/), pick a team name and choose the free plan. One-time PIN sign-in, which emails you a code, is enough.

If either is missing, the script stops before deploying and tells you which one to set up. The same message can mean the API token lacks a permission.

## 1. Create an API token

In the Cloudflare dashboard, go to **My Profile → API Tokens → Create Token → Create Custom Token**. Limit it to the account you are deploying to and add these account permissions:

| Permission | Level | Used for |
| --- | --- | --- |
| Workers Scripts | Edit | Deploying the app |
| D1 | Edit | Creating and updating the database |
| Access: Organizations, Identity Providers, and Groups | Read | Finding your Zero Trust team |
| Access: Apps and Policies | Edit | Setting up sign-in |
| Access: Service Tokens | Edit | Creating the posting credential. Not needed with `INGEST_ACCESS=bypass`. |

Cloudflare sometimes changes these labels, and may say "Write" instead of "Edit".

You also need your account ID, shown on the **Workers & Pages** overview.

## 2. Save your settings

The script reads its settings from the environment **every time it runs**. Anything you leave out goes back to its default, so keep them in one file:

```bash
npm install
touch .env.deploy && chmod 600 .env.deploy
```

Open `.env.deploy` in an editor and add this with your own values. Git ignores the file. Do not type the token as a command, because your shell may save it in its history.

```bash
CLOUDFLARE_API_TOKEN=...
CLOUDFLARE_ACCOUNT_ID=...
ACCESS_EMAIL=you@example.com
TIME_ZONE=UTC
```

| Setting | Default | What it does |
| --- | --- | --- |
| `ACCESS_EMAIL` | required | The one address that can sign in |
| `TIME_ZONE` | `UTC` | Decides what "today" means. Use an [IANA name](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones) such as `Etc/UTC`. |
| `IMAGE_HOSTS` | empty | Exact hosts allowed to show images, separated by commas, such as `pbs.twimg.com`. Empty means no outside images. |
| `INGEST_ACCESS` | `service-token` | How the API is guarded. See [below](#service-token-or-bypass). |
| `WORKER_NAME` | `fullstop-digest` | The app's name, which is also part of its address |
| `D1_NAME` | `fullstop-digest` | The database's name |
| `ACCESS_APP_NAME` | same as `WORKER_NAME` | Name of the Access application that guards the pages |
| `ACCESS_API_APP_NAME` | `WORKER_NAME` plus `-api` | Name of the Access application that guards posting |

Choose the names before your first deploy. Changing `WORKER_NAME` or `D1_NAME` later creates a new app or an empty database and leaves the old one in place.

## 3. Deploy

```bash
( set -a; . ./.env.deploy; npm run deploy )
```

Keep the parentheses here and in the commands below. They load your settings for that command only. Without them, the API token stays in the terminal, where an assistant you start later can read it.

This sets up sign-in, creates the database and deploys the app. It prints your address, which looks like `https://fullstop-digest.<your-subdomain>.workers.dev`.

It creates three Access applications:

| Default name | Covers | Who gets through |
| --- | --- | --- |
| `fullstop-digest` | Every page | You, after signing in |
| `fullstop-digest-api` | `/api/digests` | Requests with your service token |
| `fullstop-digest-health` | `/api/health` | Anyone. It shows only the version, build and deploy time. |

The script also writes:

- `wrangler.deploy.toml`: your settings. The tracked `wrangler.toml` is not changed.
- `.deploy/auth-headers`: the Access service token your assistant needs. Cloudflare shows its secret only once, so keep this file.

You can run it again safely. It will not weaken an Access policy that already exists. If you have customized a policy, the script stops instead of replacing it. To deploy anyway, copy `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` from `wrangler.deploy.toml` into `.env.deploy`. The script then leaves Access alone.

## 4. Set the posting token

This creates a random `INGEST_TOKEN`, stores it as a Worker secret and adds it to `.deploy/auth-headers`. It never appears on screen. Run it from the project folder:

```bash
(
  set -a; . ./.env.deploy; set +a
  umask 077
  mkdir -p .deploy
  token="$(openssl rand -base64 32)"
  printf '%s' "$token" | npx wrangler secret put INGEST_TOKEN --config wrangler.deploy.toml &&
    { grep -v '^Authorization:' .deploy/auth-headers 2>/dev/null
      printf 'Authorization: Bearer %s\n' "$token"; } > .deploy/auth-headers.new &&
    mv .deploy/auth-headers.new .deploy/auth-headers
)
```

The file now holds every header needed to post:

```
CF-Access-Client-Id: ...
CF-Access-Client-Secret: ...
Authorization: Bearer ...
```

Later deploys keep the secret.

## 5. Post a test day

```bash
app="https://fullstop-digest.<your-subdomain>.workers.dev"

jq --arg date "$(. ./.env.deploy; TZ="${TIME_ZONE:-UTC}" date +%F)" '.date = $date' examples/digest.example.json |
  curl -sS -w '\n%{http_code}\n' \
    -H @.deploy/auth-headers \
    -H 'Content-Type: application/json' \
    --data-binary @- \
    "$app/api/digests"
```

Expect `201`. Open your address, sign in, and the sample day should be there. Your first real digest for the same date will replace it.

| If you see | Check |
| --- | --- |
| `401` with `"error":"unauthorized"` | The `Authorization` line, or repeat step 4 |
| A redirect, `403` or any other `401` | The two `CF-Access` lines in `.deploy/auth-headers`, or an expired service token |
| `400` | The `issues` list in the reply |
| `403` in the browser after signing in | `ACCESS_EMAIL` matches the address you used |

## 6. Connect your assistant

Open `/prompt`, write what you want to read, save, and copy the full prompt. Then follow [Connecting your assistant](harnesses.md).

## Service token or bypass

With `service-token`, Cloudflare turns away requests without the service token before they reach your app. Your `INGEST_TOKEN` is then checked as well.

Set `INGEST_ACCESS=bypass` only if your tool cannot send extra headers. It leaves the API open to the internet, guarded by `INGEST_TOKEN` alone.

The script will not switch an existing setup from `service-token` to `bypass`. To do that, first change the policy of the `-api` application in the Zero Trust dashboard to **Bypass** for **Everyone**, then deploy with `INGEST_ACCESS=bypass`.

The service token lasts one year. The script prints its expiry date each time it sets up Access, so put a reminder in your calendar. After it expires, Access refuses your posts. You can renew or rotate it in the Zero Trust dashboard. After rotating it, update `CF-Access-Client-Secret` in `.deploy/auth-headers` and every copy.

## Deploy from GitHub Actions (optional)

Deploy once from your computer first. Then every push to `main` can test and deploy your fork.

1. In your repository, go to **Settings → Environments** and create `production`. Limit it to the `main` branch. Add yourself as a required reviewer if your plan offers it.
2. Create a second API token with only **Workers Scripts: Edit** and **D1: Edit**.
3. Add these as **environment secrets** in `production`:

   | Secret | Where to find it |
   | --- | --- |
   | `CLOUDFLARE_API_TOKEN` | The token from step 2 |
   | `CLOUDFLARE_ACCOUNT_ID` | Your account ID |
   | `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | `wrangler.deploy.toml`, after your first deploy |
   | `ACCESS_EMAIL` | The address you sign in with |
   | `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | `.deploy/auth-headers`. Optional: with them, the check after each deploy also confirms that the service token works. With or without them, it confirms that posting without the service token is refused. Add both or neither. |
   | `INGEST_ACCESS` | Set to `bypass` only if you deployed with bypass. Otherwise the check fails and `/prompt` gives the wrong instructions. |
   | `TIME_ZONE`, `IMAGE_HOSTS`, `WORKER_NAME`, `D1_NAME` | Only those you changed from the default |

4. Under **Settings → Secrets and variables → Actions → Variables**, add the repository variable `DEPLOY_ENABLED` with the value `true`.

Until that variable is `true`, pushes only run the tests. You can also start a deploy by hand from the **Actions** tab. `INGEST_TOKEN` stays in Cloudflare and does not belong in GitHub.

With `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` set, the script leaves your Access setup alone. That is why this token needs fewer permissions.

Actions logs in a public repository are public. Use secrets, not variables, for anything personal.

## Update

[Back up](#back-up-and-restore) first if you want a way back.

```bash
git pull
npm install
( set -a; . ./.env.deploy; npm run deploy )
```

If the release notes mention new prompt or delivery rules, copy your prompt from `/prompt` again. Your assistant keeps using the old copy until you do.

## Back up and restore

Save a copy outside the project folder. It contains your digests, including replaced ones, your saved items and your prompt, so keep it private.

```bash
(
  set -a; . ./.env.deploy; set +a
  umask 077
  npx wrangler d1 export fullstop-digest --remote \
    --output="$HOME/fullstop-digest-backup.sql" \
    --config wrangler.deploy.toml
)
```

To undo a recent mistake, D1 can return to an earlier moment: up to 7 days back on the free plan, 30 on the paid plan. This **replaces the current database**.

```bash
(
  set -a; . ./.env.deploy; set +a
  npx wrangler d1 time-travel restore fullstop-digest \
    --timestamp=2026-01-15T06:00:00Z \
    --config wrangler.deploy.toml
)
```

If you changed `D1_NAME`, use that name in both commands, and in the one below.

## Delete replaced digests

When you post the same date again, the app shows only the new version. The earlier one stays in the `digest_revisions` table, so a mistake can be recovered. Nothing deletes it automatically.

If a replaced digest held something you do not want to keep, this **permanently deletes every replaced version**. Your current digests, saved items and prompt stay.

```bash
(
  set -a; . ./.env.deploy; set +a
  npx wrangler d1 execute fullstop-digest --remote \
    --command "DELETE FROM digest_revisions" \
    --config wrangler.deploy.toml
)
```

Your own backups still hold the old versions. So does D1's restore history, for up to 7 days on the free plan or 30 on the paid plan. If you saved an item from a replaced digest, its saved copy also stays until you remove it from **Saved**.

## Replace the posting token

Repeat [step 4](#4-set-the-posting-token), then update every copy of the header file. The old token stops working as soon as the new one is saved.

## Remove everything

This permanently deletes your digests, saved items and prompt. Back up first if you may want them.

1. Turn off your assistant's schedule and delete its copy of the header file.
2. If you use GitHub Actions, set `DEPLOY_ENABLED` to `false` and delete the `production` secrets.
3. Delete the app and its database:

   ```bash
   (
     set -a; . ./.env.deploy; set +a
     npx wrangler delete --config wrangler.deploy.toml
     npx wrangler d1 delete fullstop-digest --config wrangler.deploy.toml
   )
   ```

4. In the Zero Trust dashboard, delete the three Access applications (`fullstop-digest`, `fullstop-digest-api` and `fullstop-digest-health`, unless you changed the names) and the service token named `fullstop-digest-api`.
5. In the Cloudflare dashboard, delete the API tokens you created.
6. Delete `.env.deploy`, `wrangler.deploy.toml` and the `.deploy` folder.

You can keep the workers.dev subdomain and Zero Trust team for other projects.
