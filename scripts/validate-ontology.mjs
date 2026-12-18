import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseDocument, visit } from 'yaml'
import { schemaTables } from '../apps/agent-server/schema/index.mjs'

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url))
const version = 'agent-server.ontology/v1'
const sections = ['valueTypes', 'interfaces', 'objectTypes', 'linkTypes', 'actionTypes', 'functions', 'governance', 'knownGaps', 'systemFacts', 'recommendations']
const topLevelFields = new Set(['schemaVersion', 'id', 'title', 'status', 'imports', 'parts', ...sections])
const parameterSources = new Set(['path', 'query', 'body', 'header', 'context'])
const changeOperations = new Set(['create', 'update', 'delete', 'upsert'])
const isText = value => typeof value === 'string' && value.trim() !== ''
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isInside = (directory, path) => path === directory || path.startsWith(directory + sep)
const isUniqueTextList = value => Array.isArray(value) && value.every(isText) && new Set(value).size === value.length

function markdownFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = join(directory, entry.name)
    if (entry.isDirectory()) return markdownFiles(file)
    return entry.isFile() && extname(file) === '.md' ? [file] : []
  }).sort()
}

function markdownContent(content) {
  return content.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[\x20\t]*$/gm, '')
}

function markdownLinks(file, content, issue) {
  const links = []
  const inline = [...content.matchAll(/\[[^\]\n]+\]\([ \t]*(?:<([^>\n]+)>|([^\s)]+))/g)]
  const definitions = [...content.matchAll(/^ {0,3}\[[^\]\n]+\]:[ \t]*(?:<([^>\n]+)>|(\S+))/gm)]
  const targets = [
    ...inline.map(([, angle, plain]) => ({ target: angle ?? plain, inline: true })),
    ...definitions.map(([, angle, plain]) => ({ target: angle ?? plain, inline: false })),
  ]
  for (const { target, inline } of targets) {
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target) && !target.startsWith('file:')) continue
    try {
      const [path, fragment] = target.split('#', 2)
      const destination = path.startsWith('file:') ? fileURLToPath(path) : path ? resolve(dirname(file), decodeURIComponent(path)) : file
      links.push({ target, destination, fragment: fragment ? decodeURIComponent(fragment) : '', inline })
    } catch {
      issue(file, `malformed link ${target}`)
    }
  }
  return links
}

function markdownHeadings(content) {
  const slugs = new Set()
  for (const [, heading] of content.matchAll(/^ {0,3}#{1,6}[ \t]+(.+)$/gm)) {
    const base = heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, '').replaceAll(' ', '-')
    let slug = base
    for (let suffix = 1; slugs.has(slug); suffix++) slug = `${base}-${suffix}`
    slugs.add(slug)
  }
  return slugs
}

function isDetailedDesign(destination, design) {
  return isInside(design.path, destination) ||
    (existsSync(destination) && isInside(design.canonical, realpathSync(destination)))
}

function validateLinks(documents, design, issue) {
  const headingsByFile = new Map()
  let linkCount = 0
  for (const [file, document] of documents) {
    for (const link of document.links) {
      const { target, destination, fragment } = link
      const exists = existsSync(destination)
      linkCount++
      if (isDetailedDesign(destination, design)) {
        issue(file, `link to docs/design is not allowed: ${target}`)
      }
      if (!exists) {
        issue(file, `broken link ${target}`)
        continue
      }
      if (!fragment) continue
      const headingFile = statSync(destination).isDirectory() ? join(destination, 'README.md') : destination
      if (extname(headingFile) !== '.md') continue
      if (!headingsByFile.has(headingFile)) {
        const content = documents.get(headingFile)?.content ?? (existsSync(headingFile) ? markdownContent(readFileSync(headingFile, 'utf8')) : '')
        headingsByFile.set(headingFile, markdownHeadings(content))
      }
      if (!headingsByFile.get(headingFile).has(fragment)) issue(file, `unknown heading #${fragment} in ${target}`)
    }
  }
  return linkCount
}

function validateNavigation(documents, source, target, issue) {
  if (!documents.has(source)) return
  const links = documents.get(source).links
  if (!links.some(link => link.inline && (link.destination === target || join(link.destination, 'README.md') === target))) {
    issue(source, `missing navigation link to ${relative(dirname(source), target)}`)
  }
}

function validateYamlReferences(yaml, file, root, design, issue) {
  visit(yaml, {
    Scalar(_key, { value }) {
      if (typeof value !== 'string') return
      for (const [, target] of value.matchAll(/(?:^|[\s`'"(<])((?:(?:\.\.?\/)+|\/|docs\/)[^\s`'"()\[\]<>，。；,{}]+)/gu)) {
        let path
        try {
          path = decodeURIComponent(target.split('#', 1)[0])
        } catch {
          continue
        }
        const base = path.startsWith('.') ? dirname(file) : root
        const destination = resolve(base, path.startsWith('/docs/') ? path.slice(1) : path)
        if (isDetailedDesign(destination, design)) issue(file, `reference to docs/design is not allowed: ${target}`)
      }
    },
  })
}

function readMapping(file, root, design, issue) {
  const yaml = parseDocument(readFileSync(file, 'utf8'))
  for (const error of yaml.errors) issue(file, error.message)
  if (yaml.errors.length) return {}
  validateYamlReferences(yaml, file, root, design, issue)
  try {
    const model = yaml.toJS()
    if (!isRecord(model)) {
      issue(file, 'ontology must be a YAML mapping')
      return {}
    }
    return model
  } catch (error) {
    issue(file, error.message)
    return {}
  }
}

function readModel(file, topicId, root, design, issue) {
  const model = readMapping(file, root, design, issue)
  if (model.id !== topicId) issue(file, `topic id must be ${topicId}`)
  if (model.schemaVersion !== version) issue(file, `schemaVersion must be ${version}`)
  for (const field of ['title', 'status']) {
    if (!isText(model[field])) issue(file, `missing ${field}`)
  }
  for (const field of Object.keys(model)) {
    if (!topLevelFields.has(field)) issue(file, `unknown top-level field ${field}`)
  }
  return model
}

function addEvidence(evidence, content, file, issue) {
  for (const [, id] of content.matchAll(/^\|\s*`?([a-z][\w-]*)`?\s*\|/gim)) {
    if (id === 'ID') continue
    if (evidence.has(id)) issue(file, `duplicate evidence ID ${id}`)
    evidence.add(id)
  }
}

function addCatalog(catalog, content) {
  for (const [, id] of content.matchAll(/\x60([a-z]\w*)\x60/gi)) catalog.add(id)
}

function pageSection(content, heading) {
  return content.split(/^##[ \t]+/m).slice(1)
    .filter(section => section.split('\n', 1)[0].trim() === heading).join('\n')
}

function partDirectories(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .filter(name => ['README.md', 'ontology.yaml'].some(file => existsSync(join(directory, name, file))))
}

// Parts share the parent topic's imports and ID space. Retain the file for diagnostics.
function loadParts(topic, { documents, root, design, issue }) {
  const { file, model, evidence, catalog, origins } = topic
  if (!isUniqueTextList(model.parts) || !model.parts.length) {
    issue(file, 'parts must be a non-empty list of unique names')
    return
  }
  const directory = dirname(file)
  for (const name of topic.directories) {
    if (!model.parts.includes(name)) issue(file, `unlisted ontology part ${name}`)
  }
  for (const name of model.parts) {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) {
      issue(file, `invalid part name ${name}`)
      continue
    }
    const subdirectory = join(directory, name)
    const yaml = join(subdirectory, 'ontology.yaml')
    const page = join(subdirectory, 'README.md')
    if (!topic.directories.includes(name) || !documents.has(page) ||
        !readdirSync(subdirectory, { withFileTypes: true }).some(entry => entry.name === 'ontology.yaml' && entry.isFile())) {
      issue(file, `missing part file for ${name}`)
      continue
    }
    for (const index of ['README.md', 'sources.md', 'capability-catalog.md']) {
      validateNavigation(documents, join(directory, index), page, issue)
    }
    validateNavigation(documents, page, yaml, issue)
    const { content } = documents.get(page)
    addEvidence(evidence, pageSection(content, '实现证据'), page, issue)
    addCatalog(catalog, pageSection(content, '能力目录'))
    const part = readMapping(yaml, root, design, issue)
    for (const [section, entries] of Object.entries(part)) {
      if (!sections.includes(section)) issue(yaml, `unknown part field ${section}`)
      else if (!Array.isArray(entries)) issue(yaml, `${section} must be a list`)
      else if (!Object.hasOwn(model, section) || Array.isArray(model[section])) {
        model[section] = [...(model[section] ?? []), ...entries]
        for (const entry of entries) if (isRecord(entry)) origins.set(entry, yaml)
      }
    }
  }
}

function resolveTables(entry, schemaByName, report) {
  if (!Object.hasOwn(entry, 'tables')) return []
  if (!isUniqueTextList(entry.tables) || !entry.tables.length) {
    report('tables must be a non-empty list of unique table names')
    return []
  }
  return entry.tables.flatMap(name => {
    const table = schemaByName.get(name)
    if (!table) report(`unknown schema table ${name}`)
    return table ? [table] : []
  })
}

function validateObject(entry, valueTypes, schemaByName, report) {
  const primaryKey = Array.isArray(entry.primaryKey) ? entry.primaryKey : [entry.primaryKey]
  const properties = Array.isArray(entry.properties) ? entry.properties : []
  const names = new Set(properties.map(property => property?.name).filter(isText))
  if (!properties.length || names.size !== properties.length) report('properties must have unique names')
  for (const property of properties.filter(isRecord)) checkValueType(property, valueTypes, report)
  if (!primaryKey.length || !primaryKey.every(isText)) report('primaryKey must name one or more properties')
  for (const key of primaryKey.filter(isText)) {
    if (!names.has(key)) report(`primaryKey refers to unknown property ${key}`)
  }
  const columns = new Set()
  for (const model of resolveTables(entry, schemaByName, report)) {
    if (JSON.stringify(model.constraints.find(item => item.kind === 'primary')?.columns) !== JSON.stringify(primaryKey)) {
      report(`primaryKey does not match schema table ${model.name}`)
    }
    for (const { name } of model.columns) columns.add(name)
  }
  if (!columns.size) return
  for (const property of properties.filter(isRecord)) {
    if (!isText(property.derivedFrom) && !columns.has(property.name)) {
      report(`property ${property.name} is neither a schema column nor a documented projection`)
    }
  }
}

function sectionIds(entries) {
  return new Set(Array.isArray(entries) ? entries.map(entry => entry?.id).filter(isText) : [])
}

function indexObjects(topics, issue) {
  const objects = new Map()
  for (const { file, topic, model } of topics) {
    const entries = Array.isArray(model.objectTypes) ? model.objectTypes : []
    for (const entry of entries) {
      if (!isRecord(entry) || !isText(entry.id)) continue
      const existing = objects.get(entry.id)
      if (existing) {
        if (existing.topic !== topic) issue(file, `duplicate object type ${entry.id}`)
        continue
      }
      const properties = Array.isArray(entry.properties) ? entry.properties : []
      objects.set(entry.id, { topic, properties: new Set(properties.map(property => property?.name).filter(isText)) })
    }
  }
  return objects
}

function resolveImports({ model, topic }, objects, valuesByTopic, report) {
  const visible = {
    objects: sectionIds(model.objectTypes),
    valueTypes: new Set(valuesByTopic.get(topic)),
  }
  const imports = Object.hasOwn(model, 'imports') ? model.imports : []
  if (!Array.isArray(imports)) {
    report('imports must be a list')
    return visible
  }
  const importedTopics = new Set()
  for (const entry of imports) {
    if (!isRecord(entry) || !isText(entry.topic) || entry.topic === topic || !valuesByTopic.has(entry.topic)) {
      report('each import must name another known topic')
      continue
    }
    const { objects: objectIds = [], valueTypes: valueIds = [] } = entry
    if (!isUniqueTextList(objectIds) || !isUniqueTextList(valueIds) || objectIds.length + valueIds.length === 0) {
      report(`import ${entry.topic} must list unique object or value type IDs`)
      continue
    }
    if (importedTopics.has(entry.topic)) report(`duplicate import topic ${entry.topic}`)
    importedTopics.add(entry.topic)
    for (const id of objectIds) {
      if (objects.get(id)?.topic !== entry.topic) report(`import ${entry.topic} does not define object ${id}`)
      else visible.objects.add(id)
    }
    for (const id of valueIds) {
      if (!valuesByTopic.get(entry.topic).has(id)) report(`import ${entry.topic} does not define value type ${id}`)
      else visible.valueTypes.add(`${entry.topic}.${id}`)
    }
  }
  return visible
}

function checkValueType(entry, valueTypes, report) {
  if (Object.hasOwn(entry, 'valueType') && !valueTypes.has(entry.valueType)) {
    report(`unknown value type ${entry.valueType}`)
  }
}

function checkProperties(object, properties, objects, report) {
  if (!isUniqueTextList(properties) || properties.length === 0) {
    report('properties must be a non-empty list of unique property names')
    return
  }
  const fields = objects.get(object)?.properties
  for (const property of properties) {
    if (fields && !fields.has(property)) report(`unknown property ${object}.${property}`)
  }
}

function validateParameters(parameters, valueTypes, report) {
  if (!Array.isArray(parameters)) {
    report('parameters must be a list')
    return
  }
  const conditionsByParameter = new Map()
  for (const parameter of parameters) {
    if (!isRecord(parameter) || !isText(parameter.name) || !parameterSources.has(parameter.source) ||
        !isText(parameter.type) || typeof parameter.required !== 'boolean') {
      report('each parameter must declare its name, source, type and required flag')
      continue
    }
    const key = `${parameter.source}:${parameter.name}`
    const condition = isText(parameter.when) ? parameter.when.trim() : ''
    if (Object.hasOwn(parameter, 'when') && !condition) report(`parameter ${key} has an invalid condition`)
    if (!conditionsByParameter.has(key)) conditionsByParameter.set(key, new Set())
    const conditions = conditionsByParameter.get(key)
    if (conditions.size && (!condition || conditions.has('') || conditions.has(condition))) {
      report(`duplicate parameter ${key}`)
    }
    conditions.add(condition)
    checkValueType(parameter, valueTypes, report)
  }
}

function validateChanges(entry, objects, report) {
  if (!Array.isArray(entry.changes)) {
    report('changes must be a list')
    return
  }
  const targets = new Set(Array.isArray(entry.targets) ? entry.targets : [])
  for (const change of entry.changes) {
    if (!isRecord(change) || !isText(change.object) || !changeOperations.has(change.operation)) {
      report('each change must declare an object and a supported operation')
      continue
    }
    if (!targets.has(change.object)) report(`changed object ${change.object} must be listed in targets`)
    if (Object.hasOwn(change, 'when') && !isText(change.when)) report(`change to ${change.object} has an invalid condition`)
    if (Object.hasOwn(change, 'properties')) checkProperties(change.object, change.properties, objects, report)
  }
}

function validateAction({ entry, objects, valueTypes, catalog, report }) {
  if (!catalog.has(entry.id)) report('action must be listed in capability-catalog.md')
  const entryPoints = Array.isArray(entry.entryPoint) ? entry.entryPoint : [entry.entryPoint]
  if (!isUniqueTextList(entryPoints) || entryPoints.length === 0) {
    report('entryPoint must name one or more unique implementation entry points')
  }
  for (const field of ['preconditions', 'effects', 'sideEffects']) {
    if (field === 'sideEffects' && !Object.hasOwn(entry, field)) continue
    if (!Array.isArray(entry[field]) || !entry[field].every(isText)) report(`${field} must be a list of text`)
  }
  validateParameters(entry.parameters, valueTypes, report)
  validateChanges(entry, objects, report)
}

function collectReferences(entry, fields, references, report) {
  for (const [field, validIds] of Object.entries(fields)) {
    const optional = field === 'linkEffects'
    if (optional && !Object.hasOwn(entry, field)) continue
    const ids = entry[field]
    if (!Array.isArray(ids) || !ids.every(isText) || (!optional && ids.length === 0)) {
      report(`${field} must be a ${optional ? '' : 'non-empty '}list of IDs`)
      continue
    }
    const seen = new Set()
    for (const id of ids) {
      if (seen.has(id)) report(`duplicate ${field} reference ${id}`)
      else references.push({ field, id, validIds, report })
      seen.add(id)
    }
  }
}

function validateEntries(topic, { objects, valuesByTopic, schemaByName, references, counts }, issue) {
  const { file, model, evidence, catalog } = topic
  const { objects: visible, valueTypes } = resolveImports(topic, objects, valuesByTopic, message => issue(file, message))
  const actionFields = {
    targets: visible,
    logic: sectionIds(model.functions),
    policies: sectionIds(model.governance),
    linkEffects: sectionIds(model.linkTypes),
  }
  for (const section of sections) {
    if (!Object.hasOwn(model, section)) continue
    const entries = model[section]
    if (!Array.isArray(entries)) {
      issue(file, `${section} must be a list`)
      continue
    }
    const ids = new Set()
    for (const [index, entry] of entries.entries()) {
      if (!isRecord(entry) || !isText(entry.id)) {
        issue(file, `${section}[${index}] must have an id`)
        continue
      }
      const report = message => issue(topic.origins.get(entry) ?? file, `${section}.${entry.id}: ${message}`)
      if (ids.has(entry.id)) report(`duplicate ${section} id ${entry.id}`)
      ids.add(entry.id)
      if (!isText(entry.description)) report('missing description')
      if (!Array.isArray(entry.evidence) || !entry.evidence.length) report('evidence must be a non-empty list')
      else for (const id of entry.evidence) {
        if (!evidence.has(id)) report(`unknown evidence ID ${id}`)
      }

      if (section === 'valueTypes') {
        if (entry.baseType !== 'text') report('baseType must be text')
        if (!isUniqueTextList(entry.values) || entry.values.length === 0) report('values must be a non-empty list of unique text values')
      } else if (section === 'interfaces') {
        collectReferences(entry, { implementations: visible }, references, report)
        if (Array.isArray(entry.implementations)) {
          for (const object of entry.implementations) checkProperties(object, entry.requiredProperties, objects, report)
        }
      } else if (section === 'objectTypes') {
        validateObject(entry, valueTypes, schemaByName, report)
      } else if (section === 'linkTypes') {
        if (!visible.has(entry.from)) report(`unknown link source ${entry.from}`)
        if (!visible.has(entry.to)) report(`unknown link target ${entry.to}`)
        resolveTables(entry, schemaByName, report)
      } else if (section === 'actionTypes') {
        counts.actions++
        collectReferences(entry, actionFields, references, report)
        validateAction({ entry, objects, valueTypes, catalog, report })
      } else if (section === 'functions') {
        counts.functions++
        collectReferences(entry, { objects: visible }, references, report)
        if (!isText(entry.implementation)) report('missing implementation')
      } else if (section === 'systemFacts') {
        counts.systemFacts++
        if (!isText(entry.page) && !isText(entry.feature)) report('missing page or feature')
      } else if (section === 'recommendations') {
        counts.recommendations++
        for (const field of ['scope', 'rationale']) {
          if (!isText(entry[field])) report(`missing ${field}`)
        }
      }
    }
  }
}

function validateDataEntities({ file, documents, topics, schemaByName }, issue) {
  const document = documents.get(file)
  if (!document) {
    issue(file, 'missing data entity catalog')
    return 0
  }
  const definitions = new Map()
  for (const { model } of topics) {
    for (const section of ['objectTypes', 'linkTypes']) {
      for (const entry of Array.isArray(model[section]) ? model[section] : []) {
        if (!isText(entry?.id) || !Array.isArray(entry.tables)) continue
        for (const table of entry.tables) {
          const ids = definitions.get(table) ?? new Set()
          ids.add(entry.id)
          definitions.set(table, ids)
        }
      }
    }
  }
  const seen = new Set()
  const rows = document.content.matchAll(/^\|[ \t]*`(\w+)`[ \t]*\|[ \t]*(`\w+`(?:、`\w+`)*|—)[ \t]*\|(.*)$/gm)
  for (const [, name, cell, details] of rows) {
    if (seen.has(name)) issue(file, `duplicate data entity table ${name}`)
    seen.add(name)
    if (!schemaByName.has(name)) issue(file, `unknown data entity table ${name}`)
    const ids = definitions.get(name)
    if (cell !== '—') {
      const listed = new Set()
      for (const [, id] of cell.matchAll(/`(\w+)`/g)) {
        if (listed.has(id)) issue(file, `duplicate definition ${id} for ${name}`)
        if (!ids?.has(id)) issue(file, `${name} does not map to ${id}`)
        listed.add(id)
      }
    } else {
      if (ids?.size) issue(file, `${name} must reference its ontology definition`)
      const purpose = details.split('[', 1)[0].trim()
      if (!purpose || !markdownLinks(file, details, issue).some(link => link.inline)) {
        issue(file, `${name} must document its purpose and link to implementation`)
      }
    }
  }
  for (const name of schemaByName.keys()) {
    if (!seen.has(name)) issue(file, `missing data entity table ${name}`)
  }
  return seen.size
}

export function validateOntology(root = repositoryRoot, { tables = schemaTables } = {}) {
  const schemaByName = new Map(tables.map(table => [table.name, table]))
  const ontologyRoot = resolve(root, 'docs/ontology')
  const designDirectory = resolve(root, 'docs/design')
  const design = { path: designDirectory, canonical: existsSync(designDirectory) ? realpathSync(designDirectory) : designDirectory }
  const rootIndex = join(ontologyRoot, 'README.md')
  const errors = []
  const counts = { topics: 0, dataEntities: 0, markdownFiles: 0, links: 0, actions: 0, functions: 0, systemFacts: 0, recommendations: 0 }
  const issue = (file, message) => errors.push(`${relative(root, file)}: ${message}`)
  if (!existsSync(rootIndex)) issue(rootIndex, 'missing index')
  if (!existsSync(ontologyRoot)) return { ...counts, errors }

  const documents = new Map(markdownFiles(ontologyRoot).map(file => {
    const content = markdownContent(readFileSync(file, 'utf8'))
    return [file, { content, links: markdownLinks(file, content, issue) }]
  }))
  counts.markdownFiles = documents.size
  counts.links = validateLinks(documents, design, issue)
  const dataEntities = join(ontologyRoot, 'data-entities.md')
  validateNavigation(documents, rootIndex, dataEntities, issue)

  const topics = []
  for (const topic of readdirSync(ontologyRoot, { withFileTypes: true }).filter(entry => entry.isDirectory())) {
    counts.topics++
    const path = join(ontologyRoot, topic.name)
    const readme = join(path, 'README.md')
    const file = join(path, 'ontology.yaml')
    const sources = join(path, 'sources.md')
    for (const required of [readme, file, sources]) {
      if (!existsSync(required)) issue(required, 'missing topic file')
    }
    validateNavigation(documents, rootIndex, readme, issue)
    const companions = [...documents.keys()].filter(markdown => dirname(markdown) === path && markdown !== readme)
    for (const companion of [file, ...companions]) validateNavigation(documents, readme, companion, issue)
    if (!existsSync(file)) continue
    const model = readModel(file, topic.name, root, design, issue)
    const definition = {
      file, topic: topic.name, model, directories: partDirectories(path),
      evidence: new Set(), catalog: new Set(), origins: new WeakMap(),
    }
    addEvidence(definition.evidence, documents.get(sources)?.content ?? '', sources, issue)
    addCatalog(definition.catalog, documents.get(join(path, 'capability-catalog.md'))?.content ?? '')
    if (Object.hasOwn(model, 'parts') || definition.directories.length) {
      loadParts(definition, { documents, root, design, issue })
    }
    topics.push(definition)
  }
  const objects = indexObjects(topics, issue)
  const valuesByTopic = new Map(topics.map(({ topic, model }) => [topic, sectionIds(model.valueTypes)]))
  const references = []
  for (const topic of topics) validateEntries(topic, { objects, valuesByTopic, schemaByName, references, counts }, issue)
  for (const { id, field, validIds, report } of references) {
    if (!validIds.has(id)) report(`unknown ${field} reference ${id}`)
  }
  counts.dataEntities = validateDataEntities({ file: dataEntities, documents, topics, schemaByName }, issue)
  return { ...counts, errors }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { errors, ...counts } = validateOntology()
  if (errors.length) {
    console.error(errors.join('\n'))
    process.exitCode = 1
  } else {
    console.log(`本体校验通过。专题 ${counts.topics} 个，数据实体 ${counts.dataEntities} 张表，动作 ${counts.actions} 项，逻辑函数 ${counts.functions} 项，Markdown ${counts.markdownFiles} 份，本地链接 ${counts.links} 条，系统事实 ${counts.systemFacts} 条，建议方案 ${counts.recommendations} 条。`)
  }
}
