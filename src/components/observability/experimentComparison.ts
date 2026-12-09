import type { FactoryExperimentCase, FactoryExperimentScore } from '@/types/os'

export const CASE_CHANGES = {
  improved: 'Improved',
  regression: 'Regression',
  unchanged: 'Unchanged',
  higher: 'Higher',
  lower: 'Lower',
  'category-changed': 'Category changed',
  'one-sided': 'One-sided',
  missing: 'Missing score',
  incompatible: 'Incompatible scores',
  incomplete: 'Incomplete data'
} as const

type CaseChange = keyof typeof CASE_CHANGES
type ScoreValue = FactoryExperimentScore['value']
export type ExperimentPair = {
  id: string
  a?: FactoryExperimentCase
  b?: FactoryExperimentCase
}

const readScore = (item: FactoryExperimentCase | undefined, name: string) => {
  const matches = item?.scores.filter((score) => score.name === name) ?? []
  return { score: matches.length === 1 ? matches[0] : undefined, ambiguous: matches.length > 1 }
}

const scoreType = (score: FactoryExperimentScore) =>
  score.data_type?.toUpperCase() || (typeof score.value === 'number' ? 'NUMERIC' : 'CATEGORICAL')

export function compareExperimentCase(
  pair: ExperimentPair,
  name: string,
  options: { sameEvaluator: boolean; aIncomplete: boolean; bIncomplete: boolean }
): { change: CaseChange; a: ScoreValue | undefined; b: ScoreValue | undefined; delta?: number; reason?: string } {
  const left = readScore(pair.a, name)
  const right = readScore(pair.b, name)
  const a = left.score?.value
  const b = right.score?.value
  const result = { a, b }

  if ((!pair.a && options.aIncomplete) || (!pair.b && options.bIncomplete)) {
    return { ...result, change: 'incomplete', reason: 'One side is truncated or unavailable.' }
  }
  if (!pair.a || !pair.b) return { ...result, change: 'one-sided' }
  if (left.ambiguous || right.ambiguous) {
    return { ...result, change: 'incompatible', reason: 'A run reported more than one score with this name.' }
  }
  if (!left.score || !right.score || a === undefined || b === undefined) {
    return { ...result, change: 'missing', reason: 'The selected score is missing from at least one side.' }
  }
  if (!options.sameEvaluator) {
    return { ...result, change: 'incompatible', reason: 'Evaluator versions differ or are unavailable.' }
  }
  if (scoreType(left.score) !== scoreType(right.score) || typeof a !== typeof b || left.score.source !== right.score.source) {
    return { ...result, change: 'incompatible', reason: 'The reported score types or sources differ.' }
  }
  if (typeof a !== 'number' || typeof b !== 'number') {
    return { ...result, change: a === b ? 'unchanged' : 'category-changed' }
  }
  const delta = b - a
  if (!Number.isFinite(delta)) return { ...result, change: 'incompatible', reason: 'A score or its difference is not finite.' }
  if (delta === 0) return { ...result, change: 'unchanged', delta }

  // The POC evaluator defines these as binary correctness scores.
  const higherIsBetter = name === 'finding_correct' || name === 'outcome_correct'
  const change = higherIsBetter
    ? (delta > 0 ? 'improved' : 'regression')
    : (delta > 0 ? 'higher' : 'lower')
  return { ...result, change, delta }
}

export function summarizeExperimentScores(comparisons: ReturnType<typeof compareExperimentCase>[]) {
  const numeric = comparisons.filter((comparison) => comparison.delta !== undefined)
  const distribution = (side: 'a' | 'b') => {
    const categories = new Map<string, number>()
    for (const comparison of comparisons) {
      const value = comparison[side]
      if (typeof value === 'string') categories.set(value, (categories.get(value) ?? 0) + 1)
    }
    return Array.from(categories.entries())
  }
  const mean = (side: 'a' | 'b') => numeric.length > 0
    ? numeric.reduce((total, comparison) => total + Number(comparison[side]) / numeric.length, 0)
    : null

  return {
    count: numeric.length,
    meanA: mean('a'),
    meanB: mean('b'),
    categoriesA: distribution('a'),
    categoriesB: distribution('b')
  }
}
