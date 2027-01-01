export interface VoteCountUpdateEvent {
  type: 'vote-count-update'
  voteId: string
  eventId: string
  minimumVotes: number | null
  maxWinners: number | null
  confettiEnabled: boolean
  options: Array<{
    id: string
    label: string
    color: string | null
    count: number
    /** Bumped by every count change; newer counts have higher versions. */
    version: number
    canWin: boolean
    thresholdReached: boolean
  }>
}

export interface VoteStatusChangeEvent {
  type: 'vote-status-change'
  voteId: string
  eventId: string
  open: boolean
  visible: boolean
  startedAt: string | null
  endedAt: string | null
}

export interface VoteClosedEvent {
  type: 'vote-closed'
  voteId: string
  eventId: string
  winnerIds: string[]
  /** Options level on votes for the last place: a tie, none of them won. */
  tiedIds: string[]
  minimumVotes: number | null
  maxWinners: number | null
  confettiEnabled: boolean
}

export interface ContentChangedEvent {
  type: 'content-changed'
  scope: 'events' | 'event' | 'vote' | 'options'
  eventId?: string
  voteId?: string
}

export type SSEEvent =
  | VoteCountUpdateEvent
  | VoteStatusChangeEvent
  | VoteClosedEvent
  | ContentChangedEvent
