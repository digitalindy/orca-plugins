import { z } from 'zod'
import type { OrcaWorkerApi } from 'orca/worker'

function commaList(text: string): string[] {
  return text
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '')
}

/** The plugin's settings; their defaults live in `orca-plugin.json`. */
export const ConfigSchema = z.object({
  pollSeconds: z.number().int(),
  ciSettleSeconds: z.number().int(),
  batchSeconds: z.number().int(),
  forwardCi: z.boolean(),
  forwardConflicts: z.boolean(),
  forwardReviews: z.boolean(),
  forwardComments: z.boolean(),
  forwardMerges: z.boolean(),
  ignoreChecks: z.string().transform(commaList),
  ignoreAuthors: z.string().transform(commaList),
  botReviews: z.boolean(),
  botComments: z.boolean(),
  ownComments: z.enum(['auto', 'always', 'never']),
  instructionsCi: z.string(),
  instructionsConflict: z.string(),
  instructionsReview: z.string(),
  instructionsComment: z.string(),
  instructionsMerge: z.string()
})
export type Config = z.infer<typeof ConfigSchema>

export async function readConfig(orca: OrcaWorkerApi): Promise<Config> {
  return ConfigSchema.parse(await orca.settings.get())
}
