import { describe, expect, it } from 'vitest'

import {
  type ChartBox,
  chartDifference,
  chartLines,
  chartProblem,
  marksAfter,
  marksSeen,
  MAX_BOXES,
  mergeCharts,
  NO_MARKS,
  sameChart,
} from './decisionChart'

/** A chart from its titles: a box's id is its title's first word, so a renamed one is written `id=New name`. */
const chart = (...titles: string[]): ChartBox[] =>
  titles.map((t) => {
    const [id, title] = t.includes('=') ? (t.split('=') as [string, string]) : [t.split(' ')[0]!, t]
    return { id, title }
  })
const split = (boxes: ChartBox[], id: string, title: string): ChartBox[] =>
  boxes.map((b) => (b.id === id ? { ...b, no: { id: `no-${id}`, title } } : b))
const titles = (boxes: ChartBox[]) => boxes.map((b) => b.title)
const merged = (base: ChartBox[], mine: ChartBox[], now: ChartBox[]) => {
  const out = mergeCharts(base, mine, now)
  if ('clash' in out) throw new Error(`clash: ${out.clash.join()}`)
  return out.chart
}

const base = chart('Ask it', 'Draw it', 'Read it', 'Build it')

describe('the limits of a chart', () => {
  it('takes a short one, with one question between two boxes', () => {
    expect(chartProblem(base)).toBeNull()
    expect(chartProblem(split(base, 'Read', 'Correct it'))).toBeNull()
  })

  it('refuses more than ten boxes, the No side counted, and says how to put it right', () => {
    const ten = chart(...Array.from({ length: MAX_BOXES }, (_, i) => `b${i} step`))
    expect(chartProblem(ten)).toBeNull()
    expect(chartProblem(split(ten, 'b4', 'Again'))).toMatch(/at most 10 boxes.*has 11.*more simply/)
  })

  it('refuses a long title and names it with its length', () => {
    const long = `Press ${'very '.repeat(12)}hard`
    expect(chartProblem([...base, { id: 'x', title: long }])).toMatch(/at most 50.*has 70.*more simply/)
  })

  it('refuses a blank title, a lone box, two questions and a question at an end', () => {
    expect(chartProblem([...base, { id: 'x', title: '' }])).toMatch(/no title/)
    expect(chartProblem(chart('Alone here'))).toMatch(/at least 2/)
    expect(chartProblem(split(split(base, 'Draw', 'a'), 'Read', 'b'))).toMatch(/splits once/)
    expect(chartProblem(split(base, 'Ask', 'a'))).toMatch(/first or the last/)
    expect(chartProblem(split(base, 'Build', 'a'))).toMatch(/first or the last/)
  })
})

describe('two changes at once', () => {
  it('keeps both when they touch different boxes', () => {
    const mine = chart('Ask it', 'Draw=Sketch it', 'Read it', 'Build it')
    const theirs = chart('Ask it', 'Draw it', 'Check it', 'Read it', 'Build=Make it')
    expect(titles(merged(base, mine, theirs))).toEqual([
      'Ask it',
      'Sketch it',
      'Check it',
      'Read it',
      'Make it',
    ])
  })

  it('keeps both added boxes, one added first and one last too', () => {
    const mine = chart('Think first', 'Ask it', 'Draw it', 'Read it', 'Build it')
    const theirs = chart('Ask it', 'Draw it', 'Read it', 'Build it', 'Use it')
    expect(titles(merged(base, mine, theirs))).toEqual([
      'Think first',
      'Ask it',
      'Draw it',
      'Read it',
      'Build it',
      'Use it',
    ])
  })

  it('moves a box without taking back a new name someone gave it', () => {
    const mine = chart('Ask it', 'Read it', 'Draw it', 'Build it')
    const theirs = chart('Ask it', 'Draw it', 'Read=Look at it', 'Build it')
    expect(titles(merged(base, mine, theirs))).toEqual(['Ask it', 'Look at it', 'Draw it', 'Build it'])
  })

  it('refuses two new names for one box, and a new name for a box that is gone, either way round', () => {
    const mine = chart('Ask it', 'Draw=Sketch it', 'Read it', 'Build it')
    const named = chart('Ask it', 'Draw=Paint it', 'Read it', 'Build it')
    const gone = chart('Ask it', 'Read it', 'Build it')
    expect(mergeCharts(base, mine, named)).toEqual({ clash: ['Paint it'] })
    expect(mergeCharts(base, mine, gone)).toEqual({ clash: ['Sketch it'] })
    expect(mergeCharts(base, gone, mine)).toEqual({ clash: ['Sketch it'] })
  })

  it('takes the same new name twice as one change', () => {
    const mine = chart('Ask it', 'Draw=Sketch it', 'Read it', 'Build it')
    expect(titles(merged(base, mine, mine))).toEqual(titles(mine))
  })

  it('refuses two splits, and two halves that are too many boxes together', () => {
    const out = mergeCharts(base, split(base, 'Draw', 'a'), split(base, 'Read', 'b'))
    expect(out).toEqual({ clash: [expect.stringMatching(/splits once/)] })
    const more = (p: string) => [...base, ...chart(...[1, 2, 3, 4].map((i) => `${p}${i} more`))]
    expect(mergeCharts(base, more('m'), more('t'))).toEqual({
      clash: [expect.stringMatching(/at most 10 boxes/)],
    })
  })

  it('leaves the chart it was given as it was', () => {
    const now = split(base, 'Read', 'Correct it')
    const before = structuredClone(now)
    mergeCharts(base, chart('Read it', 'Ask=Say it', 'Draw it', 'Build it'), now)
    expect(now).toEqual(before)
  })
})

describe('the marks', () => {
  const agent = (version: number) => ({ by: 'claude', agent: true, version })
  const person = (version: number) => ({ by: 'me', agent: false, version })

  it('marks what an agent adds, renames, moves and takes out', () => {
    const after = chart('Ask it', 'Read=Look at it', 'Check it', 'Build it')
    const marks = marksAfter(NO_MARKS, base, after, agent(2))
    expect(marks.boxes).toEqual({
      Read: { kind: 'changed', by: 'claude', was: 'Read it', version: 2 },
      Check: { kind: 'new', by: 'claude', version: 2 },
    })
    expect(marks.removed).toEqual([{ title: 'Draw it', by: 'claude', version: 2 }])
    const moved = marksAfter(NO_MARKS, base, chart('Ask it', 'Read it', 'Draw it', 'Build it'), agent(2))
    expect(Object.values(moved.boxes)).toEqual([{ kind: 'changed', by: 'claude', version: 2 }])
  })

  it('goes by what the person last saw over several changes', () => {
    const one = chart('Ask it', 'Draw=Sketch it', 'Read it', 'Build it')
    const two = chart('Ask it', 'Draw=Paint it', 'Read it', 'Build it')
    const first = marksAfter(NO_MARKS, base, one, agent(2))
    expect(marksAfter(first, one, two, agent(3)).boxes.Draw).toMatchObject({ was: 'Draw it', version: 3 })
    expect(marksAfter(first, one, base, agent(3))).toEqual(NO_MARKS)
  })

  it('says nothing of a box an agent added and took out again unseen', () => {
    const more = [...base, ...chart('Extra step')]
    expect(marksAfter(marksAfter(NO_MARKS, base, more, agent(2)), more, base, agent(3))).toEqual(NO_MARKS)
  })

  it("marks nothing of the person's own, and clears what they touch", () => {
    const one = chart('Ask it', 'Draw=Sketch it', 'Read it', 'Build=Make it')
    const marks = marksAfter(NO_MARKS, base, one, agent(2))
    const mine = chart('Ask it', 'Draw=Paint it', 'Read it', 'Build=Make it', 'Use it')
    expect(Object.keys(marksAfter(marks, one, mine, person(3)).boxes)).toEqual(['Build'])
  })

  it('keeps the mark of a box the person moved another one past', () => {
    const one = chart('Ask it', 'Draw=Sketch it', 'Read it', 'Build it')
    const marks = marksAfter(NO_MARKS, base, one, agent(2))
    for (const order of [
      ['Draw=Sketch it', 'Ask it', 'Read it', 'Build it'],
      ['Ask it', 'Read it', 'Draw=Sketch it', 'Build it'],
    ])
      expect(marksAfter(marks, one, chart(...order), person(3))).toEqual(marks)
  })

  it('clears what was there when the person looked, not what came after', () => {
    const one = chart('Ask it', 'Draw=Sketch it', 'Read it', 'Build it')
    const two = chart('Ask it', 'Draw=Sketch it', 'Read=Look at it', 'Build it')
    const marks = marksAfter(marksAfter(NO_MARKS, base, one, agent(2)), one, two, agent(3))
    expect(Object.keys(marksSeen(marks, 2).boxes)).toEqual(['Read'])
  })
})

describe('a chart in words', () => {
  it('reads as numbered lines, the question with both ways', () => {
    expect(chartLines(split(chart('Ask it', 'Is it right?', 'Done now'), 'Is', 'Correct it'))).toBe(
      '1. Ask it\n2. Is it right? No: Correct it, then back to the question. Yes: go on.\n3. Done now',
    )
  })

  it('says what differs between two', () => {
    const to = chart('Ask it', 'Read=Look at it', 'Check it', 'Build it')
    expect(chartDifference(base, to)).toBe(
      '- Changed: Read it → Look at it\n- New: Check it\n- Removed: Draw it',
    )
    expect(chartDifference(base, base)).toBe('')
    expect(sameChart(base, structuredClone(base))).toBe(true)
  })
})
