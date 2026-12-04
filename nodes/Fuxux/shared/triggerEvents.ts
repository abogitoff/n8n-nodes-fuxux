import type { IDataObject } from 'n8n-workflow';

export type TriggerEvent = 'postPublished' | 'postFailed';

/** What GET /api/posts is asked for, per event. */
export function queryFor(event: TriggerEvent): IDataObject {
	return event === 'postPublished'
		? // Newest publishes first. The default sort is by scheduled time, so a
			// post published immediately would fall outside the first page.
			{ status: 'published', order: 'published_at_desc' }
		: // Only posts with a failed platform, most recently changed first, so
			// 50 unrelated posts (a bulk schedule) can't push a failure off the
			// page. failed_at (when a target last became failed) is part of what
			// is remembered (see seenKey); updated_at stands in only when a post
			// has no failed_at.
			{ status: 'has_failed', order: 'updated_at_desc', include: 'updated_at,failed_at' };
}

const variantsOf = (post: IDataObject): IDataObject[] =>
	(post.post_variants as IDataObject[] | undefined) ?? [];

/**
 * A post counts as failed when it failed everywhere or on at least one
 * platform: a post that went out on X but not on LinkedIn still says
 * "published" at the top.
 */
export function hasFailure(post: IDataObject): boolean {
	// Still going out, or sent back to scheduled to try again later: not a
	// finished failure yet. Firing now would fire again when it ends.
	if (post.status === 'publishing' || post.status === 'scheduled') return false;
	return post.status === 'failed' || variantsOf(post).some((variant) => variant.status === 'failed');
}

/** The item a workflow receives for one post. */
export function toItem(event: TriggerEvent, post: IDataObject): IDataObject {
	const variants = variantsOf(post);
	const base: IDataObject = {
		id: post.id,
		status: post.status,
		raw_prompt: post.raw_prompt,
		scheduled_at: post.scheduled_at,
		published_at: post.published_at,
		created_at: post.created_at,
		media_urls: post.media_urls ?? [],
		platforms: variants.map((variant) => variant.platform),
		post_variants: variants,
	};
	if (event === 'postPublished') return base;
	const failed = variants.filter((variant) => variant.status === 'failed');
	return {
		...base,
		is_partial_failure: post.status !== 'failed' && failed.length > 0,
		failed_at: post.failed_at ?? null,
		failed_platforms: failed.map((variant) => variant.platform),
		failed_reasons: failed
			.map((variant) => `${variant.platform}: ${variant.error_message || 'unknown error'}`)
			.join('; '),
	};
}

/**
 * Which posts are new since the last poll.
 *
 * `seen` is the list of post ids already handed to the workflow (or present
 * when the trigger was switched on). On the very first poll nothing is
 * emitted: everything already there is remembered instead, so switching the
 * trigger on does not replay old posts.
 */
export function pickNew(
	event: TriggerEvent,
	posts: IDataObject[],
	seen: string[] | undefined,
): { fresh: IDataObject[]; seen: string[] } {
	const matching = event === 'postFailed' ? posts.filter(hasFailure) : posts;
	const keys = matching.map((post) => seenKey(event, post));
	if (seen === undefined) return { fresh: [], seen: keys.slice(0, MAX_SEEN) };
	const known = new Set(seen);
	// Up to 0.2.0 failures were remembered by the bare id. On the first poll
	// after the upgrade those still count as seen (no replay of old failures);
	// their new keys are remembered, so from the next change on they fire.
	const legacy = event === 'postFailed' && seen.length > 0 && !seen.some((key) => key.includes(':'));
	const fresh: IDataObject[] = [];
	const remembered: string[] = [];
	for (const post of matching) {
		const key = seenKey(event, post);
		if (known.has(key)) continue;
		remembered.push(key);
		if (legacy && known.has(String(post.id))) continue;
		fresh.push(post);
	}
	// Newest first, so the cap drops the oldest.
	const merged = [...remembered, ...seen];
	return { fresh, seen: merged.slice(0, MAX_SEEN) };
}

/**
 * The time a failure is remembered by: failed_at (when a target last became
 * failed) whenever the post has one, updated_at only when it has none.
 * Review 27 Nov: the old cutover date kept older failures on updated_at,
 * which moves on every write, so touching an old failed post fired it again.
 */
export function failureTime(post: IDataObject): string | undefined {
	const failedAt = typeof post.failed_at === 'string' ? post.failed_at : '';
	if (failedAt && Number.isFinite(Date.parse(failedAt))) return failedAt;
	return post.updated_at ? String(post.updated_at) : undefined;
}

/**
 * What is remembered for a post. A failure is keyed on the post and when it
 * failed, so the same post failing again after a retry (or on another
 * platform later) fires again, and other changes to it do not; keyed on the
 * id alone it never fired twice. The shape (`id:time`) is the same as in
 * 0.2.x.
 */
export function seenKey(event: TriggerEvent, post: IDataObject): string {
	const at = event === 'postFailed' ? failureTime(post) : undefined;
	if (at) return `${String(post.id)}:${at}`;
	return String(post.id);
}

/** Pages read per poll while they still hold posts from the last day (a bulk schedule going out). */
export const MAX_PAGES_PER_POLL = 4;
const RECENT_MS = 24 * 60 * 60 * 1000;

/** Whether to read the next page: only while this one ends in a recent publish. */
export function keepReading(event: TriggerEvent, batch: IDataObject[], now = Date.now()): boolean {
	if (event !== 'postPublished' || !batch.length) return false;
	const at = Date.parse(String(batch[batch.length - 1].published_at ?? ''));
	return Number.isFinite(at) && at > now - RECENT_MS;
}

export const MAX_SEEN = 500;
