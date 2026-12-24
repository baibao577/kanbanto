import { afterEach, describe, expect, it, vi } from 'vitest'
import { newId } from './ids'

afterEach(() => void vi.useRealTimers())

describe('new ids', () => {
  it('sort in the order they were made, also within the same millisecond', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 })
    const ids = Array.from({ length: 1000 }, () => newId())
    expect([...ids].sort()).toEqual(ids)
    expect(new Set(ids).size).toBe(ids.length)
    vi.setSystemTime(1_800_000_000_001)
    expect(newId() > ids.at(-1)!).toBe(true)
  })

  it('are UUIDv7 with the time they were made, even after thousands in one millisecond or a clock set back', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_100_000 })
    const ids = Array.from({ length: 6000 }, () => newId())
    vi.setSystemTime(1_800_000_000_000)
    ids.push(newId())
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(new Set(ids).size).toBe(ids.length)
    const madeAt = (id: string) => parseInt(id.replace(/-/g, '').slice(0, 12), 16)
    expect(madeAt(ids[0])).toBe(1_800_000_100_000)
    expect(madeAt(ids.at(-1)!)).toBe(1_800_000_000_000)
  })
})
