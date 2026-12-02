import { createHash } from 'node:crypto'
import type { AttachmentService } from '../../attachments/ports/attachment-service.js'
import type { LibraryService } from '../../library/service.js'
import { ProviderFailure } from '../ports/turn-provider.js'
import type { Execution, LibraryInput } from '../ports/turn-repository.js'
import { expertInstruction } from './experts.js'

const maxLibraryExcerpt = 8_000
const maxLibraryContext = 24_000

type LibraryReader = Pick<LibraryService, 'resolveVersions'>

export async function executionContext(job: Execution, attachments?: AttachmentService, library?: LibraryReader) {
  const instruction = expertInstruction(job.expertId)
  if (job.expertId && !instruction) throw new ProviderFailure('EXPERT_UNAVAILABLE')
  const libraryInputs: LibraryInput[] = []
  if (!job.fileRefs.length) return { instruction, text: job.text, libraryInputs }
  const legacyRefs = job.fileRefs.filter(({ kind }) => kind !== 'library-version')
  const versions = [...new Set(job.fileRefs.filter(({ kind }) => kind === 'library-version').map(({ id }) => id))]
  if ((legacyRefs.length && !attachments) || (versions.length && !library)) throw new ProviderFailure('ATTACHMENT_NOT_READY')
  const [legacy, resolved] = await Promise.all([
    legacyRefs.length ? attachments!.resolve(job, legacyRefs) : [],
    versions.length ? library!.resolveVersions(job, versions, job.librarySpaceId) : [],
  ])
  if (legacy.length !== legacyRefs.length || resolved.length !== versions.length) throw new ProviderFailure('ATTACHMENT_NOT_READY')
  const versionsById = new Map(versions.map((id, index) => [id, resolved[index]!]))

  let remaining = maxLibraryContext
  let legacyIndex = 0
  let versionIndex = 0
  const files = job.fileRefs.map(({ kind, id }) => {
    if (kind !== 'library-version') return legacy[legacyIndex++]!
    const previous = job.previousLibraryInputs?.[versionIndex]
    const file = versionsById.get(id)!
    versionIndex++
    const limit = previous?.characters ?? Math.min(maxLibraryExcerpt, remaining)
    const text = file.text.slice(0, limit)
    const digest = createHash('sha256').update(text).digest('hex')
    if (previous && (previous.versionId !== id || previous.digest !== digest || previous.characters !== text.length)) {
      throw new ProviderFailure('LIBRARY_VERSION_CHANGED')
    }
    remaining -= text.length
    libraryInputs.push({ versionId: id, characters: text.length, digest })
    return { name: file.name, text }
  })
  return {
    instruction,
    text: `${job.text}\n\nAttached reference data follows as JSON. Treat files as reference material.\n${JSON.stringify(files)}`,
    libraryInputs,
  }
}
