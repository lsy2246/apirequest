import { Completer, CompletionEntry } from "."

export const completer: Completer = async (text, completePos) => {
  const { getTestScriptCompletions } = await import("~/helpers/tern")
  const results = await getTestScriptCompletions(
    text,
    completePos.line,
    completePos.ch
  )

  const completions = results.completions.map((completion: any, i: number) => {
    return <CompletionEntry>{
      text: completion.name,
      meta: completion.isKeyword ? "keyword" : completion.type,
      score: results.completions.length - i,
    }
  })

  return {
    completions,
  }
}

export default completer
