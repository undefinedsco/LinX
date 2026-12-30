import type { ApprovalRow } from '@undefineds.co/models'
import { useAssistantDecision } from '../../data/assistant-decision'
import { AssistantDecisionCard, AssistantDecisionDetail } from '../../ui/AssistantDecision'

/** What a worker on the person's computer stopped to ask, as a card in the conversation. */
export function WorkerRequestCard(props: { approval: ApprovalRow; title: string; onOpenDetail?: () => void }) {
  return <AssistantDecisionCard {...props} decision={useAssistantDecision(props.approval, { attended: true })} />
}

/** The same request with its whole story, in the inbox. */
export function WorkerRequestDetail(props: { approval: ApprovalRow; title: string; onOpenConversation?: () => void; meta?: string | null }) {
  return <AssistantDecisionDetail {...props} decision={useAssistantDecision(props.approval, { attended: true })} />
}
