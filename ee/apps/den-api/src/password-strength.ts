import { ZxcvbnFactory } from "@zxcvbn-ts/core"
import { adjacencyGraphs, dictionary as commonPasswordDictionary } from "@zxcvbn-ts/language-common"
import { dictionary as englishPasswordDictionary, translations as englishPasswordTranslations } from "@zxcvbn-ts/language-en"

export const passwordStrengthEstimator = new ZxcvbnFactory({
  translations: englishPasswordTranslations,
  graphs: adjacencyGraphs,
  dictionary: {
    ...commonPasswordDictionary,
    ...englishPasswordDictionary,
  },
})
