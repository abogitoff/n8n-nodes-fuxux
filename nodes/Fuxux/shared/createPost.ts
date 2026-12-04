import { PLATFORM_IDS, platformName } from './platforms';

export type CreatePostInput = {
	mode: 'publish' | 'schedule' | 'draft';
	platforms: string[];
	caption: string;
	/** Captions that replace the shared one for a single platform. */
	overrides?: Array<{ platform: string; caption: string }>;
	scheduledAt?: string;
	mediaUrls?: string[];
	note?: string;
	accountId?: string;
	/** The workflow's time zone (this.getTimezone()), for a Scheduled At without an offset. */
	timezone?: string;
	/** For "now + 90 s"; tests pass a fixed clock. */
	now?: () => number;
};

export type CreatePostBody = {
	captions: Record<string, string>;
	prompt?: string;
	media_urls?: string[];
	targets?: Array<{ account_id: string; platform: string }>;
	draft?: true;
	scheduled_at?: string;
};

const VIDEO_URL = /\.(mp4|mov|webm|m4v)(\?|#|$)/i;

const clean = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

// A date and time with no Z or +hh:mm at the end, e.g. 2026-10-12T09:00:00.
const LOCAL_DATE_TIME =
	/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?$/;

/** How far `zone`'s wall clock is ahead of UTC at `instant`, in ms. */
function zoneOffsetMs(instant: number, zone: string): number {
	const parts: Record<string, number> = {};
	const format = new Intl.DateTimeFormat('en-US', {
		timeZone: zone,
		hourCycle: 'h23',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
	});
	for (const part of format.formatToParts(new Date(instant))) {
		if (part.type !== 'literal') parts[part.type] = Number(part.value);
	}
	const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
	return wall - Math.floor(instant / 1000) * 1000;
}

/**
 * Reads a "Scheduled At" value. Review 27 Nov: a time without an offset (what
 * n8n's date picker and most expressions give) was read in the server's zone,
 * often UTC, so a post set for 09:00 in Madrid went out at 10:00. It is now
 * read in the workflow's time zone; a value with Z or an offset is kept as is.
 * Returns null when the value is not a date.
 */
export function parseScheduledAt(value: string, timezone?: string): Date | null {
	const text = clean(value);
	if (!text) return null;
	const local = LOCAL_DATE_TIME.exec(text);
	if (local && timezone) {
		const [, y, mo, d, h = '0', mi = '0', sec = '0', frac = ''] = local;
		const ms = Number((frac + '00').slice(0, 3));
		const wall = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(sec), ms);
		try {
			// Two passes, so a time next to a daylight-saving change gets the
			// offset that applies at that time, not the one a few hours away.
			let utc = wall - zoneOffsetMs(wall, timezone);
			utc = wall - zoneOffsetMs(utc, timezone);
			return Number.isNaN(utc) ? null : new Date(utc);
		} catch {
			// An unknown zone name: fall back to reading it as given.
		}
	}
	const when = new Date(text);
	return Number.isNaN(when.getTime()) ? null : when;
}

type PublishResult = {
	platform?: string;
	success?: boolean;
	still_processing?: boolean;
	error?: string;
};

/**
 * Reads the answer to a create. Fuxux answers 200 even when nothing went out,
 * so `failure` holds the message when every account failed. Otherwise the
 * answer comes back with the failed accounts spelled out (same field names as
 * the "Post Failed" trigger). A draft, a scheduled post or a replay without
 * `results` is returned as it came.
 */
export function readPublishOutcome<T extends Record<string, unknown>>(
	response: T,
): { output: T; failure?: string } {
	const results = (Array.isArray(response.results) ? response.results : []) as PublishResult[];
	const failed = results.filter((r) => r && r.success === false && !r.still_processing);
	const reasons = failed
		.map((r) => `${r.platform ?? 'account'}: ${r.error || 'unknown error'}`)
		.join('; ');
	const status = (response.post as { status?: string } | undefined)?.status;
	if (status === 'failed') {
		return {
			output: response,
			failure: `Fuxux could not publish this post to any account. ${reasons || 'Open Posts in Fuxux to see why.'}`,
		};
	}
	if (!Array.isArray(response.results)) return { output: response };
	return {
		output: {
			...response,
			is_partial_failure: failed.length > 0,
			failed_platforms: failed.map((r) => r.platform ?? 'account'),
			failed_reasons: reasons,
		},
	};
}

/**
 * Turns the node's fields into the body of POST /api/posts. Throws an Error
 * with a message meant for the person building the workflow.
 */
export function buildCreatePostBody(input: CreatePostInput): CreatePostBody {
	const captions: Record<string, string> = {};
	const shared = clean(input.caption);
	for (const platform of input.platforms ?? []) {
		if (PLATFORM_IDS.includes(platform) && shared) captions[platform] = shared;
	}
	for (const override of input.overrides ?? []) {
		const platform = clean(override.platform);
		const text = clean(override.caption);
		// A blank override (an item with no text) is skipped: it must not wipe
		// the shared caption or reach Fuxux as an empty one.
		if (PLATFORM_IDS.includes(platform) && text) captions[platform] = text;
	}

	if (!Object.keys(captions).length) {
		throw new Error(
			'Add a caption and pick at least one platform, or add a caption for a single platform.',
		);
	}

	const body: CreatePostBody = { captions };

	const note = clean(input.note);
	if (note) body.prompt = note;

	// Blank entries are dropped, and Fuxux keeps at most four.
	const mediaUrls = (input.mediaUrls ?? []).map(clean).filter(Boolean).slice(0, 4);
	if (mediaUrls.length) body.media_urls = mediaUrls;

	const accountId = clean(input.accountId);
	if (accountId) {
		// With one account picked, Fuxux posts to that account only. Captions for
		// other platforms would be dropped without a word.
		const platforms = Object.keys(captions);
		if (platforms.length !== 1) {
			throw new Error(
				`With a connected account chosen, the post goes to that account only, but there are captions for ${platforms
					.map(platformName)
					.join(', ')}. Keep one platform, or clear the account to post to every platform.`,
			);
		}
		body.targets = [{ account_id: accountId, platform: platforms[0] }];
	}

	if (input.mode === 'draft') {
		body.draft = true;
	} else if (input.mode === 'schedule') {
		const scheduledAt = clean(input.scheduledAt);
		if (!scheduledAt) throw new Error('Set "Scheduled At" when the mode is "Schedule for Later".');
		const when = parseScheduledAt(scheduledAt, input.timezone);
		if (!when) throw new Error('"Scheduled At" is not a valid date.');
		body.scheduled_at = when.toISOString();
	} else if (mediaUrls.some((url) => VIDEO_URL.test(url))) {
		// "Publish now" with a video: Fuxux publishes inside the request, and a
		// video can take longer than n8n waits. A retry would then post twice.
		// Hand it to the scheduler a minute and a half ahead instead; the result
		// arrives through the Fuxux Trigger node.
		const now = (input.now ?? Date.now)();
		body.scheduled_at = new Date(now + 90 * 1000).toISOString();
	}

	return body;
}
