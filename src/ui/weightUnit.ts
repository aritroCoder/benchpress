import { useSyncExternalStore } from 'react'
import type { WeightUnit } from '../domain/types'

const KEY = 'benchpress.weightUnit'
const listeners = new Set<() => void>()

function read(): WeightUnit {
  try {
    return localStorage.getItem(KEY) === 'lb' ? 'lb' : 'kg'
  } catch {
    return 'kg'
  }
}

let current = read()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Display/entry unit for weights. Stored records keep the unit they were typed in. */
export function useWeightUnit(): WeightUnit {
  return useSyncExternalStore(subscribe, () => current)
}

export function setWeightUnit(unit: WeightUnit) {
  current = unit
  try {
    localStorage.setItem(KEY, unit)
  } catch {
    // Keep the choice active for this session when storage is unavailable.
  }
  listeners.forEach((l) => l())
}
