/** Douyin comments and replies. Only the final, explicitly authorized step can write. */
import { cli, Strategy } from '@jackwener/opencli/registry';
import { ArgumentError, CliError, CommandExecutionError, EmptyResultError } from '@jackwener/opencli/errors';
import { decimalId, unwrapEvaluateResult, extractVideoId, resolveToId, walkPages } from './_shared/official.js';
import { checkGate, isNonVideo, pageGate, readDouyin } from './_shared/web.js';

const COMMENT_ID = /^[1-9]\d{9,24}$/;
const MAX_AUTO_THREADS = 4;

function validateReply(args) {
    if (typeof args.target !== 'string' || !args.target.trim()) throw new ArgumentError('请提供视频 ID 或链接');
    const id = extractVideoId(args.target);
    if (!/^\d+$/.test(args.target.trim())) {
        const url = new URL(args.target);
        if ((!id && url.hostname !== 'v.douyin.com') || url.searchParams.getAll('modal_id').some(v => v !== id)) {
            throw new ArgumentError('视频链接缺少明确的目标或含有冲突的 ID，请直接使用视频 ID');
        }
    }
    if (typeof args.text !== 'string' || !args.text.trim() || args.text.includes('\0')) {
        throw new ArgumentError('--text 需要非空的纯文本');
    }
    if ([...args.text.trim()].length > 500) throw new ArgumentError('--text 最多 500 个字符');
    for (const key of ['cid', 'comment-id', 'parent-cid']) {
        const value = args[key];
        if (value !== undefined && (typeof value !== 'string' || !COMMENT_ID.test(value))) {
            throw new ArgumentError(`--${key} 需要 10–25 位正整数 ID，不能留空`);
        }
    }
    const cid = args.cid ?? args['comment-id'] ?? '';
    if (args['comment-id'] && args['comment-id'] !== cid) throw new ArgumentError('--cid 与 --comment-id 不一致');
    if (args['parent-cid'] && (!cid || cid === args['parent-cid'])) {
        throw new ArgumentError('--parent-cid 必须与不同的 --cid 一起使用');
    }
    return cid;
}

function noParent(value) {
    return value == null || value === '0' || value === 0 || value === '';
}

function checkTime(deadline) {
    if (Date.now() >= deadline) throw new CommandExecutionError('目标核对超时，未提交评论');
}

// Check membership in the requested video's list, not just the shape of an arbitrary cid.
// For a nested reply, verify the root first and then the exact child in that thread.
async function findComment(page, id, cid, parent, deadline, candidates) {
    let found;
    const path = parent ? 'comment/list/reply' : 'comment/list';
    const target = parent ? { item_id: id, comment_id: parent } : { aweme_id: id };
    await walkPages(page, async cursor => {
        if (parent) await page.wait({ time: 5 });
        checkTime(deadline);
        return readDouyin(page, path, { ...target, cursor: String(cursor), count: '50' });
    }, 'comments', 1, comment => {
        const current = decimalId(comment?.cid);
        if (!COMMENT_ID.test(current)) return false;
        const valid = (!('aweme_id' in comment) || decimalId(comment.aweme_id) === id)
            && (parent ? decimalId(comment.reply_id) === parent : noParent(comment.reply_id))
            && !comment.is_deleted && !comment.is_delete;
        if (current !== cid) {
            if (valid && candidates && candidates.size < MAX_AUTO_THREADS && Number(comment.reply_comment_total) > 0) {
                candidates.add(current);
            }
            return false;
        }
        if (!valid) {
            throw new CommandExecutionError('目标评论已删除，或视频、评论层级不匹配，未提交');
        }
        found = comment;
        return true;
    }, parent ? 0 : 0.5, parent ? 3 : 10);
    return found;
}

async function locateTarget(page, id, cid, parent, deadline) {
    if (!cid) return { target: null, parent: '' };
    const threads = new Set();
    const root = await findComment(page, id, parent || cid, '', deadline, parent ? null : threads);
    if (!parent && root) return { target: root, parent: '' };
    if (parent && root) threads.add(parent);
    for (const thread of threads) {
        const target = await findComment(page, id, cid, thread, deadline);
        if (target) return { target, parent: thread };
    }
    throw new EmptyResultError('douyin reply',
        `未在视频 ${id} 的可见范围内核实评论 ${cid}，未提交。楼中楼请同时指定准确的 --parent-cid。`);
}

// Serialized into page.evaluateOnce. The bundled browserFetch uses JSON bodies;
// the web comment endpoint expects form data. Never follow a redirect or try another endpoint.
async function postInPage(form, deadline, gate) {
    const state = gate();
    if (state !== 'ok') return { blocked: state };
    if (location.pathname.replace(/\/$/, '') !== '/video/' + form.aweme_id
        || new URL(location.href).searchParams.getAll('modal_id').some(id => id !== form.aweme_id)
        || Date.now() >= deadline) return { blocked: 'target' };

    const body = new URLSearchParams(form);
    body.set('comment_send_celltime', String(Math.round(performance.now())));
    body.set('comment_video_celltime', String(Math.round((document.querySelector('video')?.currentTime || 0) * 1000)));
    const controller = new AbortController();
    let timer;
    const timeout = new Promise(resolve => {
        timer = setTimeout(() => { controller.abort(); resolve(null); }, 12000);
    });
    const send = async () => {
        const response = await fetch('https://www.douyin.com/aweme/v1/web/comment/publish?aid=6383', {
            method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
            body: body.toString(), signal: controller.signal,
        });
        if (!response.ok || response.redirected) return null;
        const data = JSON.parse(await response.text(), (key, value, context) => {
            if (typeof value !== 'number' || Number.isSafeInteger(value) || !/^(cid|.*_id)$/.test(key)) return value;
            if (!/^[1-9]\d*$/.test(context?.source)) throw new Error('Unsafe ID');
            return context.source;
        });
        if (data?.verify_check || data?.verify_info || data?.comment?.is_deleted || data?.comment?.is_delete) return null;
        const c = data?.comment;
        // Some receipts omit aweme_id entirely. Never ignore a conflicting ID,
        // including one at the response root or an explicitly empty field.
        if (data && typeof data === 'object' && 'aweme_id' in data && String(data.aweme_id) !== form.aweme_id) return null;
        if (c && typeof c === 'object' && 'aweme_id' in c && String(c.aweme_id) !== form.aweme_id) return null;
        return {
            code: data?.status_code, cid: c?.cid, text: c?.text,
            reply_id: c?.reply_id, reply_to_reply_id: c?.reply_to_reply_id,
        };
    };
    try {
        return await Promise.race([send(), timeout]);
    } finally {
        clearTimeout(timer);
    }
}

function unknownResult() {
    return new CliError('command_result_unknown', '无法确认评论提交结果，已停止，未重试。',
        '请先在抖音核对该视频的评论和回复，不要直接重复提交。');
}

async function submitOnce(page, id, text, cid, parent, deadline) {
    if (typeof page.evaluateOnce !== 'function') {
        throw new CommandExecutionError('浏览器不支持 evaluateOnce，未提交评论');
    }
    const form = { aweme_id: id, text, text_extra: '[]' };
    if (cid) form.reply_id = parent || cid;
    if (parent) form.reply_to_reply_id = cid;
    const js = `(${postInPage.toString()})(${JSON.stringify(form)}, ${deadline}, ${pageGate.toString()})`;
    checkTime(deadline);
    let receipt;
    try {
        receipt = unwrapEvaluateResult(await page.evaluateOnce(js));
    } catch {
        throw unknownResult();
    }
    if (receipt?.blocked) checkGate(receipt.blocked);
    if (Number.isSafeInteger(receipt?.code) && receipt.code !== 0 && !receipt.cid) {
        throw new CommandExecutionError(`抖音拒绝评论（status_code=${receipt.code}），已停止`,
            '请在页面核对登录、评论权限及验证提示，不要重复提交。');
    }
    const newId = decimalId(receipt?.cid);
    if (receipt?.code !== 0 || !COMMENT_ID.test(newId) || newId === cid || newId === parent || newId === id
        || receipt.text !== text
        || (cid ? decimalId(receipt.reply_id) !== (parent || cid) : !noParent(receipt.reply_id))
        || (parent ? decimalId(receipt.reply_to_reply_id) !== cid : !noParent(receipt.reply_to_reply_id))) {
        throw unknownResult();
    }
    return newId;
}

cli({
    site: 'douyin',
    name: 'reply',
    access: 'write',
    description: '评论视频或回复指定评论（默认核对目标并预览，--publish 才提交一次）',
    domain: 'www.douyin.com',
    strategy: Strategy.COOKIE,
    browser: true,
    siteSession: 'persistent',
    navigateBefore: false,
    example: 'opencli douyin reply 7697274002573872394 --text "谢谢分享" --cid 7697274002573872395 -f json',
    args: [
        { name: 'target', positional: true, required: true, help: '视频 ID / 视频链接 / 分享短链' },
        { name: 'text', required: true, type: 'string', help: '必填，去除首尾空白后 1–500 个字符' },
        { name: 'cid', type: 'string', valueRequired: true, help: '要回复的评论 ID，省略时直接评论视频' },
        { name: 'comment-id', type: 'string', valueRequired: true, help: '与 --cid 等价，兼容 Muse 参数' },
        { name: 'parent-cid', type: 'string', valueRequired: true, help: '指定一级评论 ID；省略时最多自动查找 4 个有回复的楼层' },
        { name: 'publish', type: 'bool', default: false, help: '确认发送一次；结果不明时停止，请人工核对，切勿重发' },
    ],
    columns: ['status', 'aweme_id', 'title', 'target_cid', 'parent_cid', 'target_user', 'target_text', 'text', 'cid', 'url'],
    validateArgs: validateReply,
    func: async (page, kwargs) => {
        const cid = validateReply(kwargs);
        // Leave time for the write before the host's command timeout. A timed-out
        // CLI does not necessarily cancel page code already in flight.
        const seconds = Number.parseInt(process.env.OPENCLI_BROWSER_COMMAND_TIMEOUT, 10);
        const deadline = Date.now() + Math.min(90, (seconds > 0 ? seconds : 60) - 15) * 1000;
        checkTime(deadline);
        const id = await resolveToId(kwargs.target.trim());
        if (!id) throw new ArgumentError('无法确定目标视频 ID');
        const text = kwargs.text.trim();
        const url = `https://www.douyin.com/video/${id}`;
        await page.goto(url);
        await page.wait({ time: 2.5 });
        checkTime(deadline);
        const { aweme_detail: video } = await readDouyin(page, 'aweme/detail', { aweme_id: id });
        if (!video || video.status?.is_delete) throw new EmptyResultError('douyin reply', '视频已删除或不可见，未提交');
        if (decimalId(video.aweme_id) !== id || isNonVideo(video)
            || video.status?.allow_comment === false || video.aweme_control?.can_comment === false) {
            throw new CommandExecutionError('目标视频不匹配或不允许评论，未提交');
        }
        const { target, parent } = await locateTarget(page, id, cid, kwargs['parent-cid'] ?? '', deadline);
        checkTime(deadline);
        const row = {
            status: 'preview', aweme_id: id, title: video.item_title || video.desc || '',
            target_cid: cid, parent_cid: parent, target_user: (target ? target.user : video.author)?.nickname ?? '',
            target_text: target?.text ?? '', text, cid: null, url,
        };
        if (kwargs.publish !== true) return [row];
        const newId = await submitOnce(page, id, text, cid, parent, deadline);
        return [{ ...row, status: 'submitted', cid: newId }];
    },
});
