import * as O from "fp-ts/Option";
import * as TE from "fp-ts/TaskEither";

import { safeParseJSON } from "~/helpers/functional/json";
import { IMPORTER_INVALID_FILE_FORMAT } from ".";

import { Environment } from "@apirequest/data";
import { z } from "zod";

export const hoppEnvImporter = (contents: string[]) => {
  const parsedContents = contents.map((str) => safeParseJSON(str, true))

  if (parsedContents.some((parsed) => O.isNone(parsed))) {
    return TE.left(IMPORTER_INVALID_FILE_FORMAT)
  }

  const parsedValues = parsedContents.flatMap((content) => O.getOrElse(() => [] as unknown[])(content))

  const validationResult = z
    .array(Environment)
    .safeParse(parsedValues)

  if (!validationResult.success) {
    return TE.left(IMPORTER_INVALID_FILE_FORMAT)
  }

  const environments = validationResult.data

  return TE.right(environments)
}
