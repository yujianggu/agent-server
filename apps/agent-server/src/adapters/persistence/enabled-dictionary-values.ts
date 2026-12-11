import type { Transaction } from './database.js'

export const dictionaryValuesFrom = `FROM data_dictionary_types t JOIN data_dictionary_values v ON v.type_id = t.id
  LEFT JOIN data_dictionary_values parent ON parent.id = v.parent_id`
export const enabledDictionaryValue = 't.code = $1 AND t.enabled = TRUE AND v.enabled = TRUE AND (v.parent_id IS NULL OR parent.enabled = TRUE)'

export async function hasEnabledDictionaryValue(tx: Transaction, type: string, code: string) {
  // Serialize type validation with dictionary edits/imports so a checked value survives the write.
  await tx.rows('SELECT id FROM data_dictionary_types WHERE code = $1 FOR UPDATE', [type])
  const [value] = await tx.rows(`SELECT v.id ${dictionaryValuesFrom} WHERE ${enabledDictionaryValue} AND v.code = $2`, [type, code])
  return !!value
}
