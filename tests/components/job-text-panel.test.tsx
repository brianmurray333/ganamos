/**
 * @vitest-environment jsdom
 */
import React from 'react'
import { it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { JobTextPanel } from '@/components/job-text-panel'
import { jobHeading } from '@/lib/job-heading'

const description = 'Clean the kids bathroom including spraying down countertops, sinks and taking down laundry'

it('shows all the words, not the 50-character title, and keeps a title of its own', () => {
  expect(jobHeading({ title: description.substring(0, 50), description })).toBe(description)
  expect(jobHeading({ title: 'Pothole', description: 'Big hole on Main St' })).toBe('Pothole')
  expect(jobHeading({ title: null, description })).toBe(description)
  expect(jobHeading({ title: 'Pothole', description: null })).toBe('Pothole')
})

it('is the feed card’s shape on the job page, uncut, and never splits ordinary words', () => {
  const { container, rerender } = render(<JobTextPanel full text={description} />)
  expect(container.firstElementChild!.className).toContain('aspect-golden')
  const p = screen.getByText(description)
  expect(p.className).not.toMatch(/line-clamp|break-all/)
  rerender(<JobTextPanel text={description} />)
  expect(screen.getByText(description).className).toContain('line-clamp-5')
  expect(screen.getByText(description).className).not.toContain('break-all')
})
