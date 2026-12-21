import type { Exercise, WeightUnit } from './types'

export const UNIT_LABEL: Record<WeightUnit, string> = { kg: 'kg', lb: 'lbs' }

const LB_PER_KG = 2.20462262

// A number standing on its own (not part of "2nd", "3x10" or "12,5"), with an optional unit suffix.
// A comma or dot only joins a number when a digit sits on both sides, so "12.5,barbell" still converts.
const NUM = /(\d+(?:\.\d+)?|\.\d+)(?:(\s*)(kgs?|lbs?)(?!\w)|(?!\w|[.,]\d))/gi
// Checked against the text before a match rather than inside NUM: lookbehind throws on older iOS
// Safari, and consuming the boundary would hide the second weight in "7.5kg,20kg".
const GLUED_LEFT = /(\w|\d[.,])$/

/**
 * Weight text is free-form ("12.5+12.5, large barbell"), so conversion rewrites each standalone
 * number, rounded to 0.1. An explicit "kg"/"lbs" suffix beats the record's unit. Text already in
 * `to` comes back untouched, so a weight shown in the unit it was typed in never drifts.
 * ponytail: number-spotting heuristic; "5 kilos" or comma decimals are left alone, not converted.
 */
export function convertWeightText(text: string, from: WeightUnit | undefined, to: WeightUnit): string {
  return text.replace(NUM, (match, num: string, space: string | undefined, suffix: string | undefined, at: number) => {
    if (GLUED_LEFT.test(text.slice(Math.max(0, at - 2), at))) return match
    const src = suffix ? (suffix.toLowerCase().startsWith('kg') ? 'kg' : 'lb') : (from ?? 'kg')
    if (src === to) return match
    const n = Number(num) * (to === 'lb' ? LB_PER_KG : 1 / LB_PER_KG)
    return String(Math.round(n * 10) / 10) + (suffix ? space + UNIT_LABEL[to] : '')
  })
}

/** The weight a copy of `ex` starts from: its logged weight, else its own carried-over one, unit included. */
export function carriedWeight(ex: Exercise): Pick<Exercise, 'prevWeightText' | 'prevWeightUnit'> {
  return ex.weightText
    ? { prevWeightText: ex.weightText, prevWeightUnit: ex.weightUnit }
    : { prevWeightText: ex.prevWeightText, prevWeightUnit: ex.prevWeightUnit }
}
