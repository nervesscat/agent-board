import { shared } from '#/i18n'
import type { LiveWorkPayload } from '#/lib/api'
import { byName } from '#/lib/byName'
import { LEASE_TTL_MINUTES } from '#/lib/constants'
import { escapeMarkdown } from '#/lib/markdownPlain'
import { gerund, workDuration, workStateName } from '#/lib/workStatus'

/**
 * The Overview's Agents at work card, as data: one character per agent on a ticket, from the live
 * work read (who is on which ticket, in what phase, since when it was heard). A ticket in Done,
 * Approved or Cancelled has no one at work, so none of its agents is drawn. Pure: the clock is passed
 * in, and nothing here reads the board.
 */

export type PetState = 'working' | 'waiting' | 'asleep'

export interface Pet {
  /** One per ticket and agent name. */
  key: string
  ticketId: number
  title: string
  /** "#12 The title", whole: the page cuts it at the room there is. */
  short: string
  /** The agent's name; null when the board knows none. */
  agent: string | null
  /** A subagent ("parent/child" whose parent is another character on the same ticket) is drawn smaller, after its parent. */
  size: 'normal' | 'small'
  state: PetState
  /** What it is doing: "Building", "Reviewing round 2", "Waiting: human", "Building · No word". */
  phase: string
  /** What the card says beside the name: the phase, or how long a sleeping one has been quiet ("No word 2h", "Lost contact 2h"). */
  doing: string
  /** When it was last heard, or when the ticket's work began while it has not been. */
  at: string
  /** "last heard 3 min ago", "not heard from yet". */
  since: string
  /** The whole line, for a screen reader and the tooltip. */
  label: string
}

export interface Pets {
  pets: Pet[]
  /** Characters beyond `MAX_PETS`, not drawn. */
  more: number
  /** Every agent at work, waiting or asleep: what the heading counts. */
  live: number
}

export const MAX_PETS = 24

const RANK: Record<PetState, number> = { waiting: 0, working: 1, asleep: 2 }

/** The whole line's texts: with what the agent does, or only when it was heard from; with its name, or without one. */
const LABEL = {
  doing: { agent: 'agentsAtWork.labelAgent', none: 'agentsAtWork.label' },
  heard: { agent: 'agentsAtWork.heardAgent', none: 'agentsAtWork.heard' },
} as const

type Live = LiveWorkPayload['liveNow'][number] | LiveWorkPayload['recentlyActive'][number]

/** "just now", "3 min ago", "2 h ago", "4 d ago": the time from `iso` to `now`, in the language shown. */
export function heardAgo(iso: string, now: number): string {
  const m = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000))
  if (m < 1) return shared.t('time.justNow')
  if (m < 60) return shared.t('time.minutesAgo', { count: m })
  if (m < 60 * 24) return shared.t('time.hoursAgo', { count: Math.floor(m / 60) })
  return shared.t('time.daysAgo', { count: Math.floor(m / 1440) })
}

/** "Building", "Reviewing round 2", "CI": the open span's phase; the raw phase when it is none of those. */
export function phaseLabel(phase: string | null, round: number | null): string {
  if (!phase) return ''
  const base = phase === 'ci' ? 'CI' : gerund(phase, shared.t, false) || escapeMarkdown(phase)
  return round ? shared.t('agentsAtWork.round', { phase: base, round }) : base
}

/** The stages whose tickets show no agent: Done, Cancelled and Approved (the human's go-ahead to merge). */
export const hiddenStage = (stage: Live['stage']): boolean =>
  stage.kind === 'done' || stage.kind === 'cancelled' || stage.kind === 'approved'

export function petsOf(
  work: Pick<LiveWorkPayload, 'liveNow' | 'recentlyActive'> | undefined,
  now: number,
): Pets {
  const all: Pet[] = []
  const seen = new Set<string>()
  const add = (pet: Pet) => {
    if (seen.has(pet.key)) return
    seen.add(pet.key)
    all.push(pet)
  }
  const fromLive = (e: Live, state: PetState) => {
    if (hiddenStage(e.stage)) return
    // The words of its ticket's card, its row and the Lost contact card, for the same silence.
    const silence = e.stalled ? 'no-word' : 'lost'
    const phase =
      state === 'waiting' && 'waitingFor' in e && e.waitingFor
        ? shared.t('agentsAtWork.waiting', { what: e.waitingFor.note || e.waitingFor.reason })
        : state === 'waiting'
          ? shared.t('agentsAtWork.blocked')
          : state === 'asleep'
            ? [phaseLabel(e.phase, e.round), workStateName(silence)].filter(Boolean).join(' · ')
            : phaseLabel(e.phase, e.round) || shared.t('workStatus.verb.work')
    // No run open and its lease over: its ticket's card says when it was last heard, not that it works, and so does this.
    const unsaid =
      state === 'working' && !e.phase && now - Date.parse(e.lastHeardAt) > LEASE_TTL_MINUTES * 60_000
    for (const agent of e.agents.length ? e.agents : [null]) {
      const since = e.heard
        ? shared.t('agentsAtWork.lastHeard', { time: heardAgo(e.lastHeardAt, now) })
        : shared.t('agentsAtWork.notHeard')
      add({
        key: `${e.ticketId}:${agent ?? ''}`,
        ticketId: e.ticketId,
        title: e.title,
        short: `#${e.ticketId} ${e.title}`,
        agent,
        size: 'normal',
        state,
        phase,
        doing:
          state === 'asleep'
            ? shared.t(silence === 'lost' ? 'workStatus.line.lost' : 'workStatus.line.noWord', {
                duration: workDuration(now - Date.parse(e.lastHeardAt)),
              })
            : unsaid
              ? shared.t('workStatus.lastWord', { duration: workDuration(now - Date.parse(e.lastHeardAt)) })
              : phase,
        at: e.lastHeardAt,
        since,
        label: shared.t(LABEL[unsaid ? 'heard' : 'doing'][agent ? 'agent' : 'none'], {
          id: e.ticketId,
          title: escapeMarkdown(e.title),
          agent: agent ? escapeMarkdown(agent) : agent,
          phase,
          since,
          state: shared.t(`agentsAtWork.state.${state}`),
        }),
      })
    }
  }
  // The stage kind is a wait on the human too, whatever the timeline says.
  for (const e of work?.liveNow ?? [])
    fromLive(e, e.waitingFor || e.stage.kind === 'blocked' ? 'waiting' : 'working')
  // Quiet but not live: stalled, or lost contact (an open span whose lease ran out: stalled is false but the
  // phase is that of the open span). One with no open span is not an agent at work and draws nothing.
  for (const e of work?.recentlyActive ?? []) if (e.stalled || e.phase !== null) fromLive(e, 'asleep')

  // A pet is small only when its nearest ancestor ("a/b/c" -> "a/b", then "a") is another pet on the same
  // ticket; a "a/b" whose "a" is not there is drawn as any other.
  const names = new Set(all.map((p) => p.key))
  const parents = new Map<Pet, string>()
  for (const p of all) {
    for (let n = p.agent; n && n.includes('/'); ) {
      n = n.slice(0, n.lastIndexOf('/'))
      if (names.has(`${p.ticketId}:${n}`)) {
        parents.set(p, n)
        p.size = 'small'
        break
      }
    }
  }

  // Waiting, working, asleep; ties by ticket then name. A subagent follows its parent's character.
  const order = (a: Pet, b: Pet) =>
    RANK[a.state] - RANK[b.state] || a.ticketId - b.ticketId || byName(a.agent ?? '', b.agent ?? '')
  const kids = all.filter((p) => parents.has(p))
  const ordered: Pet[] = []
  const place = (p: Pet) => {
    ordered.push(p)
    for (const k of kids.filter((k) => k.ticketId === p.ticketId && parents.get(k) === p.agent).sort(order))
      place(k)
  }
  for (const p of all.filter((p) => !parents.has(p)).sort(order)) place(p)
  return {
    pets: ordered.slice(0, MAX_PETS),
    more: Math.max(0, ordered.length - MAX_PETS),
    live: ordered.length,
  }
}
