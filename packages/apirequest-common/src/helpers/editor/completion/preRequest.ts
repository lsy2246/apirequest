import { Completer, CompletionEntry } from "."

const completer: Completer = async (text, completePos) => {
  const { getPreRequestScriptCompletions } = await import("~/helpers/tern")
  const results = await getPreRequestScriptCompletions(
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
