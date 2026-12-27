/**
 * Voiceprint CRUD service backed by `drizzle-solid` and `@undefineds.co/models@0.2.66`.
 *
 * Schema verification note (`@undefineds.co/models@0.2.66`):
 * - Resource: `voiceprintResource` at `/.data/voiceprints/{key}.ttl`.
 * - Contact link column is named `contact` (RDF predicate `UDFS.hasContact`,
 *   linked to `contactResource`), not `contactUri`.
 * - Authority invariant: `commandAuthorized: true` requires `isOwner === true`.
 */

import {
  VoiceprintStatus,
  assertVoiceprintCommandAuthorization,
  buildVoiceprintInsert,
  claimVoiceprintToContact,
  revokeVoiceprint,
  updateVoiceprint,
  voiceprintResource,
  type ClaimVoiceprintInput,
  type VoiceprintInsert,
  type VoiceprintRow,
  type VoiceprintStatusType,
  type VoiceprintUpdate,
} from '@undefineds.co/models'
import { eq } from '@undefineds.co/drizzle-solid'

export interface VoiceprintDatabase {
  select(): {
    from(resource: typeof voiceprintResource): {
      where?(condition: unknown): { execute(): Promise<VoiceprintRow[]> }
      execute(): Promise<VoiceprintRow[]>
    }
  }
  insert(resource: typeof voiceprintResource): {
    values(values: VoiceprintInsert): {
      execute(): Promise<unknown>
      returning?(): { execute(): Promise<VoiceprintRow[]> }
    }
  }
  findById(resource: typeof voiceprintResource, id: string): Promise<VoiceprintRow | null>
  updateById(resource: typeof voiceprintResource, id: string, data: VoiceprintUpdate): Promise<VoiceprintRow | null>
  deleteById(resource: typeof voiceprintResource, id: string): Promise<unknown>
}

export interface CreateVoiceprintInput {
  id?: string
  contactUri?: string | null
  isOwner?: boolean
  commandAuthorized?: boolean
  status?: VoiceprintStatusType
  label?: string
  modelId: string
  embedding?: string
  embeddingDim?: number
  embeddingHash?: string
  sampleCount?: number
  confidence?: number
}

function generateVoiceprintId(): string {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `${random}.ttl`
}

export async function listVoiceprints(
  db: VoiceprintDatabase,
  options?: { contactUri?: string | null; isOwner?: boolean },
): Promise<VoiceprintRow[]> {
  const query = db.select().from(voiceprintResource)
  let rows: VoiceprintRow[]
  if (options?.contactUri && typeof query.where === 'function') {
    rows = await query.where(eq(voiceprintResource.contact, options.contactUri)).execute()
  } else {
    rows = await query.execute()
  }
  return rows.filter((row) => {
    if (options?.contactUri && row.contact !== options.contactUri) return false
    if (options?.isOwner !== undefined && Boolean(row.isOwner) !== options.isOwner) return false
    return true
  })
}

export async function createVoiceprint(
  db: VoiceprintDatabase,
  input: CreateVoiceprintInput,
): Promise<VoiceprintRow> {
  const isOwner = Boolean(input.isOwner)
  const commandAuthorized = Boolean(input.commandAuthorized)
  assertVoiceprintCommandAuthorization({ isOwner, commandAuthorized })

  const contact = input.contactUri?.trim() || undefined
  const status = input.status ?? (contact ? VoiceprintStatus.CLAIMED : VoiceprintStatus.UNCLAIMED)
  const id = input.id?.trim() || generateVoiceprintId()

  const values = buildVoiceprintInsert({
    id,
    contact,
    isOwner,
    commandAuthorized,
    status,
    label: input.label?.trim() || undefined,
    modelId: input.modelId.trim(),
    embedding: input.embedding,
    embeddingDim: input.embeddingDim,
    embeddingHash: input.embeddingHash,
    sampleCount: input.sampleCount ?? 1,
    confidence: input.confidence,
  })

  const insertBuilder = db.insert(voiceprintResource).values(values)
  if (typeof insertBuilder.returning === 'function') {
    const returned = await insertBuilder.returning().execute()
    if (returned[0]) return returned[0]
  } else {
    await insertBuilder.execute()
  }
  return (await db.findById(voiceprintResource, id)) ?? (values as VoiceprintRow)
}

export async function updateVoiceprintRecord(
  db: VoiceprintDatabase,
  id: string,
  patch: VoiceprintUpdate,
): Promise<VoiceprintRow | null> {
  return updateVoiceprint(db, id, patch)
}

export async function claimVoiceprint(
  db: VoiceprintDatabase,
  input: ClaimVoiceprintInput,
): Promise<VoiceprintRow | null> {
  return claimVoiceprintToContact(db, input)
}

export async function revokeVoiceprintRecord(
  db: VoiceprintDatabase,
  id: string,
): Promise<VoiceprintRow | null> {
  return revokeVoiceprint(db, id)
}

export async function deleteVoiceprint(
  db: VoiceprintDatabase,
  id: string,
): Promise<void> {
  await db.deleteById(voiceprintResource, id)
}

/**
 * Computes a real SHA-256 hex digest of an uploaded/recorded audio sample.
 * Used strictly as sample integrity metadata (`embeddingHash`), never as a
 * fabricated speaker embedding.
 */
export async function hashAudioSampleSha256(blob: Blob): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('当前环境不支持 Web Crypto SHA-256 摘要计算。')
  }
  const buffer = await blob.arrayBuffer()
  const digest = await crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}
