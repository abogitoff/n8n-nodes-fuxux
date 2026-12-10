import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import {
	buildCreatePostBody,
	parseScheduledAt,
	readPublishOutcome,
	type CreatePostInput,
} from './shared/createPost';
import { PLATFORMS, PLATFORM_IDS, platformName } from './shared/platforms';
import { fuxuxApiRequest, fuxuxListPosts } from './shared/transport';

export class Fuxux implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Fuxux',
		name: 'fuxux',
		icon: { light: 'file:../../icons/fuxux.svg', dark: 'file:../../icons/fuxux.dark.svg' },
		group: ['output'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Schedule and publish social media posts with Fuxux',
		defaults: {
			name: 'Fuxux',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'fuxuxApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Connected Account',
						value: 'account',
					},
					{
						name: 'Post',
						value: 'post',
					},
				],
				default: 'post',
			},

			// ── Post operations ──────────────────────────────────────────────
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['post'] } },
				options: [
					{
						name: 'Create',
						value: 'create',
						description: 'Publish now, schedule for later, or save a draft',
						action: 'Create a post',
					},
					{
						name: 'Delete',
						value: 'delete',
						description: 'Delete a post from Fuxux',
						action: 'Delete a post',
					},
					{
						name: 'Get',
						value: 'get',
						description: 'Get one post with the result on each platform',
						action: 'Get a post',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						description: 'List scheduled, published, draft or failed posts',
						action: 'Get many posts',
					},
					{
						name: 'Update',
						value: 'update',
						description: 'Reschedule a post or change its captions or media',
						action: 'Update a post',
					},
				],
				default: 'create',
			},

			// ── Connected account operations ─────────────────────────────────
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['account'] } },
				options: [
					{
						name: 'Get Many',
						value: 'getAll',
						description: 'List the social accounts connected in Fuxux',
						action: 'Get many connected accounts',
					},
				],
				default: 'getAll',
			},

			// ── Post: create ─────────────────────────────────────────────────
			{
				displayName: 'Mode',
				name: 'mode',
				type: 'options',
				displayOptions: { show: { resource: ['post'], operation: ['create'] } },
				options: [
					{
						name: 'Publish Now',
						value: 'publish',
						description: 'A video goes out a couple of minutes later',
					},
					{
						name: 'Save as Draft',
						value: 'draft',
					},
					{
						name: 'Schedule for Later',
						value: 'schedule',
					},
				],
				default: 'publish',
			},
			{
				displayName: 'Scheduled At',
				name: 'scheduledAt',
				type: 'dateTime',
				required: true,
				displayOptions: {
					show: { resource: ['post'], operation: ['create'], mode: ['schedule'] },
				},
				default: '',
				description: 'When the post goes out. Must be in the future.',
			},
			{
				displayName: 'Platforms',
				name: 'platforms',
				type: 'multiOptions',
				required: true,
				displayOptions: { show: { resource: ['post'], operation: ['create'] } },
				options: [...PLATFORMS],
				default: [],
				description:
					'Where to post. Each platform posts to its first connected account unless you pick one under Options. Instagram needs at least one media URL.',
			},
			{
				displayName: 'Caption',
				name: 'caption',
				type: 'string',
				typeOptions: { rows: 4 },
				required: true,
				displayOptions: { show: { resource: ['post'], operation: ['create'] } },
				default: '',
				description:
					'The text used on every platform picked above. Add a different text for one platform under Options.',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				displayOptions: { show: { resource: ['post'], operation: ['create'] } },
				default: {},
				options: [
					{
						displayName: 'Caption per Platform',
						name: 'overrides',
						type: 'fixedCollection',
						typeOptions: { multipleValues: true },
						placeholder: 'Add caption',
						default: {},
						description: 'A different text for one platform. It replaces the shared caption there.',
						options: [
							{
								displayName: 'Caption',
								name: 'caption',
								values: [
									{
										displayName: 'Platform',
										name: 'platform',
										type: 'options',
										options: [...PLATFORMS],
										default: 'instagram',
									},
									{
										displayName: 'Caption',
										name: 'caption',
										type: 'string',
										typeOptions: { rows: 4 },
										default: '',
									},
								],
							},
						],
					},
					{
						displayName: 'Connected Account Name or ID',
						name: 'accountId',
						type: 'options',
						typeOptions: { loadOptionsMethod: 'getAccounts' },
						default: '',
						description:
							'Post to this account only. Use it when you have several accounts on one platform, and keep a caption for that platform only. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
					},
					{
						displayName: 'Media URLs',
						name: 'mediaUrls',
						type: 'string',
						typeOptions: { multipleValues: true },
						default: [],
						placeholder: 'https://example.com/image.jpg',
						description: 'Up to 4 public https links to images or a video',
					},
					{
						displayName: 'Note',
						name: 'note',
						type: 'string',
						default: '',
						description: 'Kept with the post in Fuxux for your reference. It is not published.',
					},
				],
			},

			// ── Post: get / delete / update ──────────────────────────────────
			{
				displayName: 'Post ID',
				name: 'postId',
				type: 'string',
				required: true,
				displayOptions: {
					show: { resource: ['post'], operation: ['get', 'delete', 'update'] },
				},
				default: '',
			},
			{
				displayName: 'Update Fields',
				name: 'updateFields',
				type: 'collection',
				placeholder: 'Add field',
				displayOptions: { show: { resource: ['post'], operation: ['update'] } },
				default: {},
				options: [
					{
						displayName: 'Captions',
						name: 'variants',
						type: 'fixedCollection',
						typeOptions: { multipleValues: true },
						placeholder: 'Add caption',
						default: {},
						description:
							'New text for one platform of the post. The variant ID comes from "post_variants" in the Get operation.',
						options: [
							{
								displayName: 'Caption',
								name: 'variant',
								values: [
									{
										displayName: 'Variant ID',
										name: 'id',
										type: 'string',
										default: '',
									},
									{
										displayName: 'Caption',
										name: 'content',
										type: 'string',
										typeOptions: { rows: 4 },
										default: '',
									},
								],
							},
						],
					},
					{
						displayName: 'Media URLs',
						name: 'mediaUrls',
						type: 'string',
						typeOptions: { multipleValues: true },
						default: [],
						description: 'Replaces the media of the post. Up to 4 public https links.',
					},
					{
						displayName: 'Scheduled At',
						name: 'scheduledAt',
						type: 'dateTime',
						default: '',
						description: 'Move the post to this time. Must be in the future.',
					},
				],
			},

			// ── Post: get many ───────────────────────────────────────────────
			{
				displayName: 'Return All',
				name: 'returnAll',
				type: 'boolean',
				displayOptions: { show: { resource: ['post'], operation: ['getAll'] } },
				default: false,
				description: 'Whether to return all results or only up to a given limit',
				hint: 'Returns at most 2,000 posts.',
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				// Review 27 Nov: the same 2,000 cap as Return All, said up front.
				typeOptions: { minValue: 1, maxValue: 2000 },
				displayOptions: {
					show: { resource: ['post'], operation: ['getAll'], returnAll: [false] },
				},
				default: 50,
				description: 'Max number of results to return',
				hint: 'Up to 2,000 posts.',
			},
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add filter',
				displayOptions: { show: { resource: ['post'], operation: ['getAll'] } },
				default: {},
				options: [
					{
						displayName: 'Month',
						name: 'month',
						type: 'string',
						default: '',
						placeholder: '2026-10',
						description: 'Only posts scheduled or published in this month, written as YYYY-MM',
					},
					{
						displayName: 'Sort',
						name: 'order',
						type: 'options',
						options: [
							{ name: 'Default (Scheduled Time, Oldest First)', value: '' },
							{ name: 'Recently Changed First', value: 'updated_at_desc' },
							{ name: 'Recently Created First', value: 'created_at_desc' },
							{ name: 'Recently Published First', value: 'published_at_desc' },
						],
						default: '',
					},
					{
						displayName: 'Status',
						name: 'status',
						type: 'options',
						options: [
							{ name: 'All', value: 'all' },
							{ name: 'Draft', value: 'draft' },
							{ name: 'Failed', value: 'failed' },
							{
								name: 'Has Failed',
								value: 'has_failed',
								description:
									'Finished posts that failed on at least one platform, including posts that went out elsewhere',
							},
							{ name: 'Published', value: 'published' },
							{ name: 'Publishing', value: 'publishing' },
							{ name: 'Scheduled', value: 'scheduled' },
						],
						default: 'all',
					},
				],
			},

			// ── Connected account: get many ──────────────────────────────────
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				displayOptions: { show: { resource: ['account'], operation: ['getAll'] } },
				default: {},
				options: [
					{
						displayName: 'Platform',
						name: 'platform',
						type: 'options',
						options: [...PLATFORMS],
						default: 'linkedin',
						description: 'Only accounts on this platform',
					},
				],
			},
			{
				// Up to 0.2.2 the platform was a field of its own. Kept hidden so a
				// workflow saved then keeps its filter: n8n drops saved values that
				// have no field, and the run would return every account.
				displayName: 'Platform (Old Setting)',
				name: 'platform',
				type: 'hidden',
				displayOptions: { show: { resource: ['account'], operation: ['getAll'] } },
				default: '',
			},
		],
	};

	methods = {
		loadOptions: {
			async getAccounts(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const data = await fuxuxApiRequest.call(this, 'GET', '/api/accounts');
				const accounts = (data.accounts as IDataObject[] | undefined) ?? [];
				return (
					accounts
						// Only accounts this node can post to: not Reddit (web app only),
						// not reminder accounts, which Fuxux never publishes to itself, and
						// not accounts beyond the plan's account limit, which Fuxux refuses.
						.filter(
							(account) =>
								PLATFORM_IDS.includes(String(account.platform)) &&
								!account.via_reminder &&
								!account.over_plan_limit,
						)
						.map((account) => {
							const platform = String(account.platform);
							const username = String(account.platform_username || platform);
							const expired = account.status === 'expired' ? ' (reconnect needed)' : '';
							return {
								name: `${username}${expired} - ${platformName(platform)}`,
								value: String(account.id),
							};
						})
				);
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const resource = this.getNodeParameter('resource', 0) as string;
		const operation = this.getNodeParameter('operation', 0) as string;

		for (let i = 0; i < items.length; i++) {
			try {
				let result: IDataObject | IDataObject[];

				if (resource === 'account') {
					const filters = this.getNodeParameter('filters', i, {}) as IDataObject;
					// The Filters choice first, else a platform saved by 0.2.2 or older.
					const platform =
						String(filters.platform ?? '') || String(this.getNodeParameter('platform', i, '') ?? '');
					const data = await fuxuxApiRequest.call(this, 'GET', '/api/accounts');
					const accounts = (data.accounts as IDataObject[] | undefined) ?? [];
					result = platform ? accounts.filter((account) => account.platform === platform) : accounts;
				} else if (operation === 'create') {
					const options = this.getNodeParameter('options', i, {}) as IDataObject;
					const overrides =
						((options.overrides as IDataObject | undefined)?.caption as
							| CreatePostInput['overrides']
							| undefined) ?? [];
					// The same key on every try of this item in this pass: with
					// "Retry On Fail" on, a try whose answer was lost (timeout, 5xx
					// after the post was made) is recognised by Fuxux and does not
					// create the post a second time. The run index keeps the passes
					// of a loop apart: the item index restarts at 0 on each one.
					const runIndex = Number(this.getWorkflowDataProxy(i).$runIndex) || 0;
					const idempotencyKey = `n8n-${this.getExecutionId()}-${this.getNode().id}-${runIndex}-${i}`;
					// A video on Publish Now is sent "90 s from now". Fuxux compares
					// bodies under one key, so a retry must send the same time: it is
					// kept in the node's context, which lasts for the execution.
					const nodeContext = this.getContext('node');
					const firstTries = (nodeContext.fuxuxFirstTry ??= {}) as Record<string, number>;
					let body: IDataObject;
					try {
						body = buildCreatePostBody({
							mode: this.getNodeParameter('mode', i) as CreatePostInput['mode'],
							platforms: this.getNodeParameter('platforms', i, []) as string[],
							caption: this.getNodeParameter('caption', i, '') as string,
							overrides,
							scheduledAt: this.getNodeParameter('scheduledAt', i, '') as string,
							mediaUrls: (options.mediaUrls as string[] | undefined) ?? [],
							note: (options.note as string | undefined) ?? '',
							accountId: (options.accountId as string | undefined) ?? '',
							timezone: this.getTimezone(),
							now: () => (firstTries[idempotencyKey] ??= Date.now()),
						}) as unknown as IDataObject;
					} catch (error) {
						throw new NodeOperationError(this.getNode(), (error as Error).message, {
							itemIndex: i,
						});
					}
					const response = await fuxuxApiRequest.call(this, 'POST', '/api/posts', {}, body, {
						'Idempotency-Key': idempotencyKey,
					});
					const { output, failure } = readPublishOutcome(response);
					if (failure) {
						if (!this.continueOnFail()) {
							throw new NodeOperationError(this.getNode(), failure, { itemIndex: i });
						}
						// Keeps the post id and per-account results next to the error.
						returnData.push({ json: { ...output, error: failure }, pairedItem: { item: i } });
						continue;
					}
					result = output;
				} else if (operation === 'get') {
					const postId = this.getNodeParameter('postId', i) as string;
					result = await fuxuxApiRequest.call(
						this,
						'GET',
						`/api/posts/${encodeURIComponent(postId)}`,
					);
				} else if (operation === 'delete') {
					const postId = this.getNodeParameter('postId', i) as string;
					const data = await fuxuxApiRequest.call(
						this,
						'DELETE',
						`/api/posts/${encodeURIComponent(postId)}`,
					);
					result = { deleted: true, id: postId, ...data };
				} else if (operation === 'update') {
					const postId = this.getNodeParameter('postId', i) as string;
					const fields = this.getNodeParameter('updateFields', i, {}) as IDataObject;
					const body: IDataObject = {};
					if (fields.scheduledAt) {
						// Read in the workflow's time zone when it has no offset (Review 27 Nov).
						const when = parseScheduledAt(String(fields.scheduledAt), this.getTimezone());
						if (!when) {
							throw new NodeOperationError(this.getNode(), '"Scheduled At" is not a valid date.', {
								itemIndex: i,
							});
						}
						body.scheduled_at = when.toISOString();
					}
					const mediaUrls = ((fields.mediaUrls as string[] | undefined) ?? [])
						.map((url) => (typeof url === 'string' ? url.trim() : ''))
						.filter(Boolean)
						.slice(0, 4);
					if (mediaUrls.length) body.media_urls = mediaUrls;
					const variants = (
						((fields.variants as IDataObject | undefined)?.variant as IDataObject[] | undefined) ??
						[]
					).filter((variant) => variant.id && typeof variant.content === 'string');
					if (variants.length) {
						body.variant_updates = variants.map((variant) => ({
							id: variant.id,
							content: variant.content,
						}));
					}
					if (!Object.keys(body).length) {
						throw new NodeOperationError(
							this.getNode(),
							'Add at least one field to update: a new time, new media or a new caption.',
							{ itemIndex: i },
						);
					}
					result = await fuxuxApiRequest.call(
						this,
						'PATCH',
						`/api/posts/${encodeURIComponent(postId)}`,
						{},
						body,
					);
				} else {
					const returnAll = this.getNodeParameter('returnAll', i, false) as boolean;
					const limit = returnAll
						? 2000
						: Math.min(2000, Math.max(1, Number(this.getNodeParameter('limit', i, 50)) || 50));
					const filters = this.getNodeParameter('filters', i, {}) as IDataObject;
					const qs: IDataObject = {};
					if (filters.status && filters.status !== 'all') qs.status = filters.status;
					if (filters.month) qs.month = filters.month;
					if (filters.order) qs.order = filters.order;
					result = await fuxuxListPosts.call(this, qs, limit);
				}

				const executionData = this.helpers.constructExecutionMetaData(
					this.helpers.returnJsonArray(result),
					{ itemData: { item: i } },
				);
				returnData.push(...executionData);
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: (error as Error).message },
						pairedItem: { item: i },
					});
					continue;
				}
				// Requests already fail with a NodeApiError (see shared/transport.ts)
				// and field problems with a NodeOperationError; anything else is ours.
				throw error instanceof NodeApiError || error instanceof NodeOperationError
					? error
					: new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}

		return [returnData];
	}
}
