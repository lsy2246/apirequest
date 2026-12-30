import {
  blobPolyfill,
  ConsoleEntry,
  console as ConsoleModule,
  encoding,
  esmModuleLoader,
  timers,
  urlPolyfill,
  defineCageModule,
} from "faraday-cage/modules"
import {tableFacade} from "@apirequest/data"
import type { HoppFetchHook } from "~/types"
import { customCryptoModule } from "./crypto"
import { customFetchModule } from "./fetch"

type DefaultModulesConfig = {
  handleConsoleEntry?: (consoleEntries: ConsoleEntry) => void
  hoppFetchHook?: HoppFetchHook
}

export const defaultModules = (config?: DefaultModulesConfig) => {
  return [
    defineCageModule((ctx) => {
      const fetch = config?.hoppFetchHook
      // 只有工作台的执行线程提供受限消息桥，脚本无法自行指定调用方和提交时机。
      if(fetch?.tableCall){
        const host=ctx.scope.manage(ctx.vm.newFunction("tableCommand",input=>ctx.vm.newString(fetch.tableCall!(ctx.vm.getString(input)))))
        const factory=ctx.scope.manage(ctx.vm.unwrapResult(ctx.vm.evalCode("(function(perform,scope){"+tableFacade+";return db})")))
        const db=ctx.scope.manage(ctx.vm.unwrapResult(ctx.vm.callFunction(factory,ctx.vm.undefined,host,ctx.scope.manage(ctx.vm.newString("")))))
        ctx.vm.setProp(ctx.vm.global,"db",db)
      }
      if (fetch?.executionDeadline !== undefined || fetch?.executionSignal) {
        ctx.runtime.setInterruptHandler(
          () =>
            !!fetch.executionSignal?.aborted ||
            (fetch.executionDeadline !== undefined &&
              Date.now() >= fetch.executionDeadline)
        )
      }
    }),
    urlPolyfill,
    blobPolyfill,
    ConsoleModule({
      onLog(level, ...args) {
        console[level](...args)

        if (config?.handleConsoleEntry) {
          config.handleConsoleEntry({
            type: level,
            args,
            timestamp: Date.now(),
          })
        }
      },
      onCount(...args) {
        console.count(args[0])
      },
      onTime(...args) {
        console.timeEnd(args[0])
      },
      onTimeLog(...args) {
        console.timeLog(...args)
      },
      onGroup(...args) {
        console.group(...args)
      },
      onGroupEnd(...args) {
        console.groupEnd(...args)
      },
      onClear(...args) {
        console.clear(...args)
      },
      onAssert(...args) {
        console.assert(...args)
      },
      onDir(...args) {
        console.dir(...args)
      },
      onTable(...args) {
        console.table(...args)
      },
    }),
    customCryptoModule({
      cryptoImpl: globalThis.crypto,
    }),

    esmModuleLoader,
    // Use custom fetch module with HoppFetchHook
    customFetchModule({
      fetchImpl: config?.hoppFetchHook,
    }),
    encoding(),
    timers(),
  ]
}
