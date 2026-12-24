# Contributing

Bug reports and small, focused pull requests are welcome. For a larger change, open an issue first. For a security problem, follow [SECURITY.md](SECURITY.md) instead.

## Run it locally

You need Node.js 22.19 or later.

```bash
npm install
npm run demo
```

The demo loads a sample day at <http://127.0.0.1:8787>. It needs no Cloudflare account.

To run the app without the sample:

```bash
cp .dev.vars.example .dev.vars
npx wrangler d1 migrations apply fullstop-digest --local
npm run dev
```

`.dev.vars` turns off sign-in on your own machine. Never commit it.

## Check your change

```bash
npm run typecheck
npm test
bash test/deploy.test.sh
bash test/smoke.test.sh
```

The last two use stand-ins, so nothing reaches Cloudflare.

If you change `src/schema.ts`, run `npm run schema` and commit the updated `schema/digest.schema.json`. The hand-written checks in `src/validate.ts` must match the schema, and the tests compare them.

Add a test for any change in behavior.

## What to keep

- **It ends.** No infinite scroll, badges, streaks, notifications or popularity counts. The limit of 10 items a day is part of the product.
- **No dependencies in the Worker.** The deployed code uses only the Workers runtime. Development tools are fine.
- **Works without JavaScript.** Every action must work as a plain HTML form or link. Scripts may only make it faster.
- **Works on e-ink.** Do not rely on color, motion or hover to show meaning. Check light, dark and e-ink modes at phone width.
- **No outside requests.** No analytics, web fonts or remote scripts. The Worker does not fetch links from a digest.
- **Migrations only add.** Never edit a migration that has been released. Add a new numbered file.

## Keep examples neutral

Use invented people and sources on `example.com`, `example.org` or `example.net`. Before opening a pull request, check that your diff, commits and screenshots do not contain your email address, account IDs, Worker address, tokens or personal digest.

By contributing, you agree that your work is released under the [MIT License](LICENSE).
