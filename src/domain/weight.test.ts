import { describe, expect, it } from 'vitest'
import { carriedWeight, convertWeightText } from './weight'

describe('convertWeightText', () => {
  it('treats legacy (unitless) records as kg', () => {
    expect(convertWeightText('12.5+12.5, large barbell', undefined, 'kg')).toBe('12.5+12.5, large barbell')
    expect(convertWeightText('12.5+12.5, large barbell', undefined, 'lb')).toBe('27.6+27.6, large barbell')
  })

  it('converts lbs back to kg and leaves same-unit text untouched', () => {
    expect(convertWeightText('45', 'lb', 'kg')).toBe('20.4')
    expect(convertWeightText('45.0 lbs', 'lb', 'lb')).toBe('45.0 lbs')
  })

  it('only touches standalone numbers', () => {
    expect(convertWeightText('7.5kg, 2nd groove', undefined, 'lb')).toBe('16.5lbs, 2nd groove')
    expect(convertWeightText('3x10 @ 20', 'kg', 'lb')).toBe('3x10 @ 44.1')
    expect(convertWeightText('12,5', 'kg', 'lb')).toBe('12,5')
    expect(convertWeightText('5+5 medium barbell', 'kg', 'lb')).toBe('11+11 medium barbell')
    expect(convertWeightText('12.5+12.5,barbell', 'kg', 'lb')).toBe('27.6+27.6,barbell')
    expect(convertWeightText('barbell,20', 'kg', 'lb')).toBe('barbell,44.1')
    expect(convertWeightText('7.5kg,2nd groove', 'lb', 'lb')).toBe('16.5lbs,2nd groove')
    expect(convertWeightText('.5', 'kg', 'lb')).toBe('1.1')
    expect(convertWeightText('7.5kg,20kg', 'kg', 'lb')).toBe('16.5lbs,44.1lbs')
    expect(convertWeightText('x10.5 a.5', 'kg', 'lb')).toBe('x10.5 a.5')
  })

  it('honours an explicit suffix over the record unit', () => {
    expect(convertWeightText('20kg', 'lb', 'kg')).toBe('20kg')
    expect(convertWeightText('20 kg + 10', 'lb', 'lb')).toBe('44.1 lbs + 10')
  })
})

it('carriedWeight keeps text and unit together', () => {
  const base = { id: 'a', sourceId: null, name: 'x', description: '', setReps: [] }
  expect(carriedWeight({ ...base, weightText: '45', weightUnit: 'lb', prevWeightText: '20' })).toEqual({
    prevWeightText: '45',
    prevWeightUnit: 'lb',
  })
  expect(carriedWeight({ ...base, weightText: '', prevWeightText: '20', prevWeightUnit: 'kg' })).toEqual({
    prevWeightText: '20',
    prevWeightUnit: 'kg',
  })
})
