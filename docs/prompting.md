# Writing a good prompt

The prompt decides whether your digest is worth opening. Fullstop Digest limits the length and checks the format; only the prompt can choose well.

## Two halves

The full prompt on `/prompt` has two parts:

| Part | Who writes it | What it covers |
| --- | --- | --- |
| Editorial instructions | You | What to look for, what to skip, how many items, tone |
| Delivery instructions | The app | Address, date, fields, limits, and what to do when posting fails |

You edit only the first part and your topic list. The app writes the second from its current rules, so there is no need to describe JSON fields yourself.

Both are saved without a redeploy. **Your assistant does not see changes until you copy the full prompt and paste it again.**

If an edit makes things worse, **Restore previous version** goes back one save and discards the current text. To start over, open **Reset prompt** at the bottom of the page and choose **Reset to starter**. This permanently deletes your text, topics and previous version.

## Start with this

```text
Make me a short daily digest I can finish in ten minutes.

I am interested in: [two or three sentences about what you care about, and why].

Choose at most 6 items. Fewer is better. If little is worth reading, send
fewer and mark it a short day.

Skip outrage, rumors, engagement bait, and anything I will have forgotten by
tomorrow.
```

Use it for a week before adding rules. A longer version is in [`examples/prompt.example.md`](../examples/prompt.example.md).

## What makes it work

### Choose 3 to 5 topics

With ten topics, everything qualifies. The page allows up to 12. Pick a few and say what you mean by each. "Science" is broad; "field science, and studies that changed someone's mind" gives your assistant something to judge against.

Topics are also the filters on your page. Your assistant can use a new one when nothing fits, and that will not block the digest.

### Set a cap, not a target

Say "at most 6", not "6". A target gets filled with weak items. The app allows 10, but 5 to 7 is a comfortable read.

### Make short days normal

Say plainly that three good items beat seven average ones. On those days your assistant sets `short_day`, and the page says so.

A digest needs at least one item. If nothing qualifies, your assistant should send nothing and tell you in its own chat.

### Ask why before what

`why_it_matters` is the first thing you see on each item. Ask for a reason specific to you, in one sentence:

- Weak: "This is an important development in design."
- Better: "Shows how a library cut its signs by half and got fewer questions at the desk."

If your assistant cannot write that sentence, the item probably should not be there.

### Require reading the source

Models can write confident summaries from a headline. Ask yours to open every page first, link to the original rather than a copy, and leave out anything it could not open. Uncertain claims should carry the `unconfirmed` caveat.

### Name what to leave out

"Skip clickbait" is vague. Say what it looks like:

- Posts whose main point is that someone is angry
- Predictions with no evidence
- Threads that promise a secret, a list, or a shortcut
- News about news: reactions, drama, who replied to whom
- Anything chosen because it is popular rather than useful

### Mix sources

A digest drawn from one site inherits that site's mood. Name a few kinds and set a limit, for example "no more than two items from the same site".

- **Blogs and RSS** give you a steady list of people you trust.
- **Newsletters** are good for finding things. Link to the public article, not the tracking or sign-in link in the email.
- **Forums such as Hacker News** surface unusual links. Link to the article unless the discussion is the point.
- **X** suits announcements and short observations from people you name. Many assistants cannot read it reliably, so check that yours can.

Your assistant needs access to a source to use it. Asking for a private feed or paywalled site does not grant access.

## Never include secrets

Do not put passwords, tokens or keys in the prompt. The page refuses your real posting token and private keys, and warns about text that looks like a key, but it cannot catch everything. Credentials belong in [a file or secret store](harnesses.md#give-it-the-credentials).

## Tune it slowly

After a week, look at what you skipped and what you saved. Change one thing at a time:

| If you notice | Try |
| --- | --- |
| You skip most items | Fewer topics, a lower cap |
| Everything is about one subject | A limit per topic |
| Summaries sound alike | "Plain words. No adjectives like groundbreaking." |
| Repeats from earlier days | "Do not repeat a story unless something changed." |
| You still open the feed afterwards | Ask yourself what you were looking for there, and add that |

Your assistant may not remember earlier digests. For repeats, let it keep a small list of links it has already sent.
