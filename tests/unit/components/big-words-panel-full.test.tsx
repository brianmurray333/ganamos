/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import { BigWordsPanel, rememberBigWordsColor, rememberedBigWordsColor, bigWordsColor } from '@/components/big-words-panel'

describe("BigWordsPanel on the job's own page", () => {
  beforeEach(() => sessionStorage.clear())

  it('shows every word: no line clamp, and line breaks kept', () => {
    const text = 'Clean the bathroom\nwipe the counters and sinks, then take the laundry down, fold it and put it away in every room'
    const { getByTestId } = render(<BigWordsPanel full id="p1" text={text} />)
    const p = getByTestId('big-words-panel').querySelector('p')!
    expect(p.className).not.toMatch(/line-clamp/)
    expect(p.className).toMatch(/whitespace-pre-line/)
    expect(getByTestId('big-words-panel').className).not.toMatch(/overflow-hidden/)
  })

  it("uses the colour the card showed, else the post's own", () => {
    expect(rememberedBigWordsColor('p2')).toBeUndefined()
    const own = bigWordsColor('p2').name
    const other = (['green', 'purple', 'orange'] as const).find((c) => c !== own)!
    rememberBigWordsColor('p2', other)
    expect(rememberedBigWordsColor('p2')).toBe(other)
    const { getByTestId } = render(<BigWordsPanel full id="p2" color={rememberedBigWordsColor('p2')} text="Rake leaves" />)
    expect(getByTestId('big-words-panel').getAttribute('data-color')).toBe(other)
  })

  it('ignores a stored value that is not a palette colour', () => {
    sessionStorage.setItem('bigwords:p3', 'pink')
    expect(rememberedBigWordsColor('p3')).toBeUndefined()
  })
})
