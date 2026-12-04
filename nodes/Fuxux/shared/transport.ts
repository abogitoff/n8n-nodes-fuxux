import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	IPollFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, sleep } from 'n8n-workflow';

// Always production. A user-entered address is not needed and would let a
// workflow send an API key somewhere else.
const BASE_URL = 'https://www.fuxux.com';

type FuxuxContext = IExecuteFunctions | ILoadOptionsFunctions | IPollFunctions;

// What to do about the answers a workflow builder can act on. Fuxux's own
// message (the "error" field of the answer) stays as the error's title.
const HINTS: Record<number, string> = {
	401: 'Fuxux refused the API key: it was revoked or deleted, or the account no longer has a paid plan. Check your plan in Fuxux, then update the credential with a key from the API keys page.',
	403: 'Fuxux refused this request. Check the message above: it says what to change.',
	429: 'Fuxux rate limit reached. Wait a minute before the next request, and poll less often.',
};

// A 403 is mostly not about the key: the answer's `code` says what it is.
const PLAN_LIMIT_HINT =
	'A limit of your Fuxux plan was reached; the API key is fine. Upgrade the plan in Fuxux, or wait until the limit resets.';
const CODE_HINTS: Record<string, string> = {
	post_quota_reached: PLAN_LIMIT_HINT,
	trial_daily_limit:
		"Your Fuxux trial's posts for today are used up; the API key is fine. Try again tomorrow, or start your paid plan in Fuxux.",
	x_allowance: "This month's X (Twitter) allowance on your Fuxux plan is used up; the API key is fine.",
	account_over_plan_limit:
		"The chosen accounts are beyond your Fuxux plan's account limit; the API key is fine. Upgrade the plan, or disconnect accounts in Fuxux.",
	reddit_web_only: 'Reddit posts are created in the Fuxux web app only.',
	extension_key_only:
		'This key was made by the Fuxux browser extension and only works there. Create a key on the API keys page in Fuxux and put it in this credential.',
	scheduled_at_in_past: 'The schedule time is in the past. Pick a time in the future.',
};

/** The `code` field of a Fuxux error answer, or ''. */
function errorCode(error: unknown): string {
	const failure = error as {
		response?: { body?: unknown; data?: unknown };
		cause?: { response?: { body?: unknown; data?: unknown }; error?: unknown };
		error?: unknown;
	};
	const candidates = [
		failure.response?.body,
		failure.response?.data,
		failure.cause?.response?.body,
		failure.cause?.response?.data,
		failure.cause?.error,
		failure.error,
	];
	for (const candidate of candidates) {
		let body = candidate;
		if (typeof body === 'string') {
			try {
				body = JSON.parse(body);
			} catch {
				continue;
			}
		}
		const code = (body as { code?: unknown } | null | undefined)?.code;
		if (typeof code === 'string' && code) return code;
	}
	return '';
}

/** Seconds to wait from a Retry-After header (Fuxux sends whole seconds), or null. */
function retryAfterSeconds(error: unknown): number | null {
	const failure = error as {
		response?: { headers?: Record<string, unknown> };
		cause?: { response?: { headers?: Record<string, unknown> } };
	};
	const headers = failure.response?.headers ?? failure.cause?.response?.headers ?? {};
	const value = Number(headers['retry-after'] ?? headers['Retry-After']);
	return Number.isFinite(value) && value > 0 ? Math.ceil(value) : null;
}

/** The status code of a failed request, or NaN. */
function statusOf(error: unknown): number {
	const failure = error as { httpCode?: string | number; response?: { status?: number } };
	return Number(failure.httpCode ?? failure.response?.status);
}

/** A failed request as the error a workflow builder sees, with what to do about it. */
function toNodeError(this: FuxuxContext, error: unknown, extra = ''): NodeApiError {
	const status = statusOf(error);
	const wait = status === 429 ? retryAfterSeconds(error) : null;
	const code = status >= 400 ? errorCode(error) : '';
	const hint =
		wait !== null
			? `Fuxux rate limit reached. Try again in ${wait} seconds; to do that automatically, turn on Retry On Fail in this node's settings with a wait of at least ${wait * 1000} ms.`
			: (CODE_HINTS[code] ?? HINTS[status]);
	const description = [extra, hint].filter(Boolean).join(' ');
	return new NodeApiError(this.getNode(), error as JsonObject, description ? { description } : {});
}

async function rawRequest(
	this: FuxuxContext,
	method: IHttpRequestMethods,
	path: string,
	qs: IDataObject,
	body: IDataObject | undefined,
	headers: Record<string, string>,
): Promise<IDataObject> {
	const options: IHttpRequestOptions = {
		method,
		url: `${BASE_URL}${path}`,
		qs,
		body,
		json: true,
		...(Object.keys(headers).length ? { headers } : {}),
	};
	return (await this.helpers.httpRequestWithAuthentication.call(
		this,
		'fuxuxApi',
		options,
	)) as IDataObject;
}

export async function fuxuxApiRequest(
	this: FuxuxContext,
	method: IHttpRequestMethods,
	path: string,
	qs: IDataObject = {},
	body: IDataObject | undefined = undefined,
	headers: Record<string, string> = {},
): Promise<IDataObject> {
	try {
		return await rawRequest.call(this, method, path, qs, body, headers);
	} catch (error) {
		throw toNodeError.call(this, error);
	}
}

/** Longest wait for a rate-limited page before its one retry (Review 27 Nov). */
export const MAX_PAGE_RETRY_WAIT_S = 60;
/** Wait when a 429 comes without Retry-After. */
const DEFAULT_PAGE_RETRY_WAIT_S = 5;
/** The wait itself; tests swap it for one that does not sleep. */
export const pageRetry = { wait: async (ms: number): Promise<void> => await sleep(ms) };

/**
 * Reads every page of GET /api/posts (50 at a time) up to `max` posts.
 * `hasMore` and `nextOffset` in each answer say whether another page exists.
 */
export async function fuxuxListPosts(
	this: FuxuxContext,
	qs: IDataObject,
	max: number,
	/** Asked after each page; reading stops when it says no. */
	more?: (batch: IDataObject[]) => boolean,
): Promise<IDataObject[]> {
	const posts: IDataObject[] = [];
	let offset = 0;
	// 40 pages is 2,000 posts: a ceiling so a bad answer can never loop for good.
	for (let page = 0; page < 40 && posts.length < max; page++) {
		const limit = Math.min(50, max - posts.length);
		const pageQs = { ...qs, limit, ...(offset ? { offset } : {}) };
		let data: IDataObject;
		try {
			data = await rawRequest.call(this, 'GET', '/api/posts', pageQs, undefined, {});
		} catch (error) {
			if (statusOf(error) !== 429) throw toNodeError.call(this, error);
			// Review 27 Nov: a rate-limited page failed the whole read, and Retry
			// On Fail then started again from page one. Wait as Fuxux asks
			// (capped) and try this page once more; a second refusal stops.
			const wait = Math.min(
				MAX_PAGE_RETRY_WAIT_S,
				retryAfterSeconds(error) ?? DEFAULT_PAGE_RETRY_WAIT_S,
			);
			await pageRetry.wait(wait * 1000);
			try {
				data = await rawRequest.call(this, 'GET', '/api/posts', pageQs, undefined, {});
			} catch (second) {
				throw toNodeError.call(
					this,
					second,
					posts.length
						? `Fuxux kept refusing after ${posts.length} posts were read and one wait of ${wait} s.`
						: '',
				);
			}
		}
		const batch = (data.posts as IDataObject[] | undefined) ?? [];
		posts.push(...batch);
		if (!data.hasMore || !batch.length) break;
		if (more && !more(batch)) break;
		offset = typeof data.nextOffset === 'number' ? data.nextOffset : offset + batch.length;
	}
	return posts.slice(0, max);
}
