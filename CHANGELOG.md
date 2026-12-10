# Changelog

## 0.2.5

- Post > Create: Platforms and Caption are marked required, since a post can't be made without them. Caption per Platform under Options still replaces the text on one platform.

## 0.2.4

- Connected Account > Get Many: a Platform saved by 0.2.2 or older works again. 0.2.3 moved the filter into Filters and old workflows got every account; the old value is now read when Filters > Platform is empty. Filters > Platform wins when both are set.

## 0.2.3

- Connected Account > Get Many: the Platform filter moved into a Filters collection (n8n's layout for optional fields). Workflows that used it need the platform picked again under Filters > Platform; without it, every account is returned.

## 0.2.2

- Post Failed trigger: fires once per failure. It is keyed on when the post failed (failed_at), so later changes to the same post no longer fire it again; posts still publishing, or sent back to scheduled to try again, wait until they finish. Failures seen before the update are not replayed. Each item has a new `failed_at` field.
- A 403 now says what it is about: a plan limit (posts this month, trial posts today, X allowance, accounts over the plan) is not called a key problem, and a key made by the browser extension gets its own hint.
- The account list leaves out accounts beyond the plan's account limit, which Fuxux refuses to post to.
- Post > Get Many: the Status filter has Has Failed (posts that failed on at least one platform) and Publishing.
- Docs links point to fuxux.com, and the package description lists Telegram and Slack.
- Scheduled At without an offset (what the date picker gives) is read in the workflow's time zone, for Create and Update. A value with Z or +hh:mm is kept as it is.
- The credential test reads one post, so a key made by the browser extension (or an account without API access) fails the test instead of every later call.
- Post > Get Many: Limit goes up to 2,000 (the same cap as Return All). A rate-limited page waits as Fuxux asks (at most 60 seconds) and is tried once more instead of failing the whole read.
- Post Failed trigger: every failure with a failed_at is keyed on it, older ones too, so touching an old failed post no longer fires it again.
- The node icons match the current Fuxux logo.

## 0.2.1

- Post Failed trigger: reads only posts with a failed platform, so a big batch of other posts can no longer push a failure out of view.
- Post Failed trigger: the same post failing again later (after a retry, or on another platform) fires again. Failures already seen before the update are not replayed.
- Post Published trigger: when more than 50 posts go out at once, it reads up to 200 in one poll instead of stopping at the first 50.
- Create Post sends an Idempotency-Key, the same on every try of an item in a run: with Retry On Fail on, a retry after a lost answer no longer creates the post twice. Each pass of a loop gets its own key.
- A retried "Publish Now" video keeps the same send time, so the retry is recognised as the same post.
- A post that failed on every platform now stops the step with a clear error (with Continue On Fail, the error comes back with the post and its results). A partial failure stays a success and lists the failed platforms and reasons.

## 0.2.0

- Telegram and Slack added to the platform list (Fuxux can post to Telegram channels and groups, and to Slack channels).
- API keys come with every paid Fuxux plan now (no separate add-on): the credential help text and the 401 message say so.
- A rate-limit error (429) now says how many seconds Fuxux asked to wait (Retry-After), and how to set Retry On Fail to wait that long.

## 0.1.0

- First release: Post (create, get, get many, update, delete), Connected Account (get many) and the Fuxux Trigger node (post published, post failed).
