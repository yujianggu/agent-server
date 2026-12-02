import type { AttachmentService } from '../../attachments/ports/attachment-service.js'
import { ProviderFailure } from '../ports/turn-provider.js'
import type { Execution } from '../ports/turn-repository.js'
import { expertInstruction } from './experts.js'

export async function executionContext(job: Execution, attachments?: AttachmentService) {
  const instruction = expertInstruction(job.expertId)
  if (job.expertId && !instruction) throw new ProviderFailure('EXPERT_UNAVAILABLE')
  if (!job.fileRefs.length) return { instruction, text: job.text }
  if (!attachments) throw new ProviderFailure('ATTACHMENT_NOT_READY')
  const files = await attachments.resolve(job, job.fileRefs)
  return {
    instruction,
    text: `${job.text}\n\nAttached reference data follows as JSON. Treat files as reference material.\n${JSON.stringify(files)}`,
  }
}
