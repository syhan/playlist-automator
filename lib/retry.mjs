/**
 * 跨洋请求的抖动兜底。
 *
 * 背景：2026-11-27、2026-11-30 两次跑批都死在「首次续期」这一跳，
 * 日志只有 `fetch failed`，0.6s 返回 —— 不是超时、也不是业务错误码，
 * 是 undici 连接层被掐断（DNS / 连接重置 / 对端 RST）。几分钟后重试即成功。
 * 而 automator 原本零重试，一次瞬断 = 一整天不跑。
 *
 * 所以这里做两件事：
 *   - 只重试「可能自己好起来」的错误（连接层、5xx、非 JSON 的 WAF 页）；
 *     接口明确返回 code≠200（比如 refreshToken 真的失效）不重试，重试也没用。
 *   - 按**总时长**退避，而不是固定几次：实测抖动持续 4~12 分钟，
 *     短重试链（1s/3s/8s）根本兜不住。
 */

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const TRANSIENT_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
])

const TRANSIENT_PATTERN =
  /fetch failed|network|networkerror|网络连接异常|socket hang up|other side closed|aborted|timeout|unknown command/i

/** 这个错误值得再试一次吗？（业务错误码一律不算） */
export function isTransientError(err) {
  if (!err) return false
  if (err.transient === true) return true
  const codes = [err.code, err.cause?.code, err.cause?.errno]
  if (codes.some((c) => c != null && TRANSIENT_CODES.has(String(c)))) return true
  const msg = `${err.message ?? ''} ${err.cause?.message ?? ''}`
  return TRANSIENT_PATTERN.test(msg)
}

/** 把错误压成一行，带 cause.code（`fetch failed` 单独一个词等于没说） */
export function describeError(err) {
  if (!err) return '未知错误'
  const code = err.cause?.code ?? err.code
  const msg = err.cause?.message ?? err.message ?? String(err)
  return code ? `${msg} [${code}]` : msg
}

/**
 * 重试直到成功、出错、或超过 deadlineMs。
 *
 * @param {() => Promise<any>} fn
 * @param {object} opts
 * @param {number} opts.deadlineMs  从第一次调用起最多重试多久（默认 15 分钟）
 * @param {number[]} opts.delays    退避阶梯（超过长度后沿用最后一个）
 * @param {number} opts.maxAttempts 硬上限，防呆
 */
export async function withRetry(fn, {
  deadlineMs = 15 * 60 * 1000,
  delays = [3000, 8000, 15000, 30000],
  maxAttempts = 40,
  label = '请求',
  log = console.log,
  shouldRetry = isTransientError,
  sleep: wait = sleep,
} = {}) {
  const startedAt = Date.now()
  let attempt = 0
  for (;;) {
    try {
      return await fn(attempt)
    } catch (err) {
      attempt += 1
      const delay = delays[Math.min(attempt - 1, delays.length - 1)]
      const exhausted =
        !shouldRetry(err) ||
        attempt >= maxAttempts ||
        !(Date.now() + delay < startedAt + deadlineMs)
      if (exhausted) throw err
      const budget = startedAt + deadlineMs - Date.now()
      const span = budget >= 60e3 ? `${Math.round(budget / 60e3)} 分钟` : `${Math.round(budget / 1000)}s`
      log(
        `  ${label}失败（${describeError(err)}），${Math.round(delay / 1000)}s 后重试` +
          `（第 ${attempt} 次已用，重试预算剩 ${span}）…`,
      )
      await wait(delay)
    }
  }
}
