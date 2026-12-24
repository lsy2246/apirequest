import type { Environment } from "@apirequest/data"

export function requestEnvironment(
  id: string,
  environments: Environment[]
): Environment {
  return (
    environments.find((env) => env.id === id) ?? {
      id: "",
      name: "",
      variables: [],
    }
  )
}
