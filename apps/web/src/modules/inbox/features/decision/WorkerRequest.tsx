import type { ApprovalRow } from '@undefineds.co/models'
import { useAssistantDecision } from '../../data/assistant-decision'
import { useDecisionEvidence } from '../../data/decision-evidence'
import { AssistantDecisionCard, AssistantDecisionDetail } from '../../ui/AssistantDecision'

/** What a worker on the person's computer stopped to ask, as a card in the conversation. */
export function WorkerRequestCard(props: { approval: ApprovalRow; title: string; onOpenDetail?: () => void }) {
  const decision = useAssistantDecision(props.approval, { attended: true })
  return <AssistantDecisionCard {...props} decision={decision} evidence={useDecisionEvidence(props.approval, decision.iri)} />
}

/** The same request with its whole story, in the inbox. */
export function WorkerRequestDetail(props: { approval: ApprovalRow; title: string; onOpenConversation?: () => void; meta?: string | null }) {
  const decision = useAssistantDecision(props.approval, { attended: true })
  return <AssistantDecisionDetail {...props} decision={decision} evidence={useDecisionEvidence(props.approval, decision.iri, { material: true })} />
}
