/** Douyin homepage recommendations. Batches use refresh_index, not a comment cursor. */
import { cli, Strategy } from '@jackwener/opencli/registry';
import { CommandExecutionError, EmptyResultError } from '@jackwener/opencli/errors';
import { decimalId, preserveLargeId, numericOrNull, requireCount } from './_shared/official.js';
import { checkData, checkPage, isNonVideo, readDouyin } from './_shared/web.js';

const MAX_LIMIT = 50;
const MAX_BATCHES = 8;
const FEED_PATH = '/aweme/v1/web/tab/feed/';

// Inspect only this navigation's recommendation responses. Never log URLs,
// headers or response text. Reject incomplete, gated or unrecognised bodies.
function decodeFeed(entry) {
    if (Number(entry.responseStatus ?? entry.status) !== 200 || entry.responseBodyTruncated || entry.bodyTruncated) {
        throw new CommandExecutionError('推荐页响应被拒绝或截断，已停止读取');
    }
    const body = entry.responsePreview ?? entry.body;
    if (body && typeof body === 'object') return [checkData(body, 'tab/feed')];
    if (!body || typeof body !== 'string') throw new CommandExecutionError('推荐页没有可读取的响应正文');
    const raw = body.startsWith('base64:') ? Buffer.from(body.slice(7), 'base64').toString('utf8') : body;
    let frames;
    try {
        frames = [JSON.parse(raw, preserveLargeId)];
    } catch {
        // Accept only complete newline-delimited JSON records, never partial HTML or script fragments.
        try {
            frames = raw.trim().split(/\r?\n/).filter(s => s.trim()).map(s => JSON.parse(s, preserveLargeId));
        } catch {
            throw new CommandExecutionError('推荐页返回非 JSON 内容，已停止。请在浏览器核对页面及验证状态。');
        }
        if (!frames.length) throw new CommandExecutionError('推荐页返回空响应');
    }
    return frames.map(frame => checkData(frame, 'tab/feed'));
}

async function firstBatches(page) {
    const capture = typeof page.startNetworkCapture === 'function' && typeof page.readNetworkCapture === 'function'
        && await page.startNetworkCapture(FEED_PATH) !== false;
    if (capture) await page.readNetworkCapture();
    const since = Date.now();
    await page.goto('https://www.douyin.com/?recommend=1');
    await page.wait({ time: 2.5 });
    if (!capture) return [];
    for (let i = 0; i < 3; i++) {
        await checkPage(page);
        const entries = await page.readNetworkCapture({ retainIncomplete: true });
        const matches = entries.filter(e => {
            if (e?.timestamp && e.timestamp < since) return false;
            if (e?.method && e.method !== 'GET') return false;
            try {
                const url = new URL(e.url);
                return url.origin === 'https://www.douyin.com' && url.pathname === FEED_PATH;
            } catch { return false; }
        });
        const complete = matches.filter(e => e.captureComplete !== false);
        if (complete.length) return complete.flatMap(decodeFeed);
        if (i === 2 && matches.length) throw new CommandExecutionError('推荐页响应尚未完成，已停止');
        if (i < 2) await page.wait({ time: 1 });
    }
    return [];
}

function count(value) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) return null;
    const n = numericOrNull(value);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export function toFeedRow(item, rank) {
    if (!item || isNonVideo(item)) return null;
    if (!item.video && item.aweme_type !== 0 && item.media_type !== 4) return null;
    const id = decimalId(item.aweme_id);
    if (!id) throw new CommandExecutionError('推荐视频缺少可靠的 aweme_id');
    const stats = item.statistics;
    return {
        rank,
        aweme_id: id,
        title: [item.item_title, item.desc].find(s => typeof s === 'string' && s.trim())?.trim() ?? '',
        author: typeof item.author?.nickname === 'string' ? item.author.nickname : '',
        likes: count(stats?.digg_count),
        comments: count(stats?.comment_count),
        shares: count(stats?.share_count),
        url: `https://www.douyin.com/video/${id}`,
    };
}

cli({
    site: 'douyin',
    name: 'feed',
    access: 'read',
    description: '获取抖音首页推荐视频，按推荐顺序去重并列出互动数据',
    domain: 'www.douyin.com',
    strategy: Strategy.COOKIE,
    browser: true,
    navigateBefore: false,
    example: 'opencli douyin feed --limit 5 -f json',
    args: [
        { name: 'limit', type: 'int', valueRequired: true, default: 10, help: '最多返回的视频数（1–50，实际可能更少）' },
    ],
    columns: ['rank', 'aweme_id', 'title', 'author', 'likes', 'comments', 'shares', 'url'],
    validateArgs: args => { requireCount(args.limit, 10, MAX_LIMIT); },
    func: async (page, kwargs) => {
        const limit = requireCount(kwargs.limit, 10, MAX_LIMIT);
        const captured = await firstBatches(page);

        const rows = [];
        const seen = new Set();
        let filterGids = '';
        for (let batch = 1; batch <= MAX_BATCHES; batch++) {
            if (!captured.length && batch > 1) await page.wait({ time: 2 });
            const data = captured.shift() ?? await readDouyin(page, 'tab/feed', {
                device_platform: 'webapp', channel: 'channel_pc_web', pc_client_type: '1',
                count: String(Math.min(10, limit - rows.length)), video_type_select: '1',
                refresh_index: String(batch), pull_type: batch === 1 ? '0' : '1', filterGids,
            });
            const items = data.aweme_list ?? data.data?.aweme_list ?? data.list ?? data.data?.list;
            if (!Array.isArray(items)) throw new CommandExecutionError('推荐流缺少 aweme_list 或 list 数组');
            if (!items.length && captured.length) continue;
            if (!items.length) break;
            const before = seen.size;
            for (const item of items) {
                const id = decimalId(item?.aweme_id);
                if (seen.has(id)) continue;
                if (id) seen.add(id);
                const row = toFeedRow(item, rows.length + 1);
                if (row) rows.push(row);
                if (rows.length === limit) return rows;
            }
            const more = data.has_more ?? data.data?.has_more;
            if (!captured.length && (seen.size === before || ![1, true, '1'].includes(more))) break;
            filterGids = decimalId(items.at(-1)?.aweme_id);
            if (!filterGids && !captured.length) break;
        }
        if (!rows.length) throw new EmptyResultError('douyin feed', '没有可用的推荐视频，请核对登录状态、推荐页与接口字段');
        return rows;
    },
});
