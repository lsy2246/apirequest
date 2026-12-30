import type { HoppFetchHook } from "~/types"
import * as E from "fp-ts/Either"
import type { TaskEither } from "fp-ts/TaskEither"

// 在每个前置或后置脚本完成时提交，执行失败时丢弃快照，网络请求期间不持锁。
export function finishTableScript<T>(
  hook: HoppFetchHook | undefined,
  run: TaskEither<string, T>,
): TaskEither<string, T> {
  return async () => {
    try {
      const result = await run()
      hook?.tableFinish?.(E.isRight(result))
      return result
    } catch (e) {
      hook?.tableFinish?.(false)
      return E.left((e as Error).message)
    }
  }
}
