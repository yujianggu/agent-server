import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { schemaTables } from '../apps/agent-server/schema/index.mjs'
import { validateOntology as validate } from './validate-ontology.mjs'

const fixtureTables = schemaTables.filter(table => ['projects', 'schema_migrations'].includes(table.name))
const validateOntology = root => validate(root, { tables: fixtureTables })

const domainModel = `
schemaVersion: agent-server.ontology/v1
id: projects
title: 项目
status: source_verified
objectTypes:
  - id: Project
    description: 项目。
    primaryKey: id
    tables: [projects]
    properties:
      - name: id
    evidence: [E1]
linkTypes:
  - id: OwnedProjectLink
    description: 项目持有关系。
    from: Project
    to: Project
    evidence: [E1]
functions:
  - id: LoadProject
    description: 加载项目。
    implementation: loadProject
    objects: [Project]
    evidence: [E1]
governance:
  - id: CheckProjectOwner
    description: 核验项目所有者。
    evidence: [E1]
`.trimStart()

const productModel = `
schemaVersion: agent-server.ontology/v1
id: product-interaction
title: 产品交互
status: source_verified
imports:
  - topic: projects
    objects: [Project]
linkTypes:
  - id: ProjectLink
    description: 项目关系。
    from: Project
    to: Project
    evidence: [E2]
actionTypes:
  - id: UpdateProject
    description: 修改项目。
    entryPoint: 'PATCH /projects/{id}'
    targets: [Project]
    logic: [ResolveProject]
    policies: [AuthorizeChanges]
    parameters:
      - {name: id, source: path, type: bigint, required: true}
    changes:
      - {object: Project, operation: update}
    preconditions: [项目存在]
    effects: [写入修改后的项目]
    linkEffects: [ProjectLink]
    evidence: [E2]
functions:
  - id: ResolveProject
    description: 解析目标项目。
    implementation: resolveProject
    objects: [Project]
    evidence: [E2]
governance:
  - id: AuthorizeChanges
    description: 确认当前人可更新项目。
    evidence: [E2]
systemFacts:
  - id: ProjectDetail
    page: /projects
    description: 项目详情通过抽屉打开。
    evidence: [E2]
recommendations:
  - id: Drawers
    scope: 列表操作
    description: 可以采用抽屉。
    rationale: 便于回到列表。
    evidence: [E2]
`.trimStart()

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ontology-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = name => join(root, name)
  function write(name, content) {
    mkdirSync(dirname(path(name)), { recursive: true })
    writeFileSync(path(name), content)
  }
  function update(name, from, to) {
    write(name, readFileSync(path(name), 'utf8').replace(from, to))
  }
  const index = 'docs/ontology/README.md'
  const project = 'docs/ontology/projects'
  const product = 'docs/ontology/product-interaction'
  const entities = 'docs/ontology/data-entities.md'
  write(index, '[项目](projects/README.md) · [产品交互](product-interaction/) · [数据实体](data-entities.md)\n')
  write(entities, '| `projects` | `Project` |\n| `schema_migrations` | — | 版本标记。 [实现](projects/README.md) |\n')
  write(project + '/README.md', '[本体](ontology.yaml) · [证据](sources.md)\n')
  write(project + '/ontology.yaml', domainModel)
  write(project + '/sources.md', '| ID | 证据 |\n| --- | --- |\n| E1 | 项目表 |\n')
  write(product + '/README.md', '[本体](ontology.yaml) · [证据](sources.md) · [页面](admin-pages.md#页面详情) · [能力](capability-catalog.md)\n')
  write(product + '/ontology.yaml', productModel)
  write(product + '/sources.md', '| 证据 | 来源 |\n| --- | --- |\n| E2 | [示例](../projects/README.md) |\n')
  write(product + '/admin-pages.md', '## 页面详情\n')
  write(product + '/capability-catalog.md', '\x60UpdateProject\x60\n')
  return { root, write, update, index, entities, project, product }
}

test('accepts domain and product topics with cross-topic objects and linked evidence', t => {
  const { root } = fixture(t)
  const result = validateOntology(root)
  assert.deepEqual(result.errors, [])
  assert.equal(result.topics, 2)
  assert.equal(result.dataEntities, 2)
  assert.equal(result.actions, 1)
  assert.equal(result.functions, 2)
  assert.equal(result.systemFacts, 1)
  assert.equal(result.recommendations, 1)
})

test('reports duplicate YAML keys, mismatched topic ID, and missing navigation', t => {
  const { root, write, update, index, project, product } = fixture(t)
  update(product + '/ontology.yaml', 'id: product-interaction', 'id: misplaced')
  write(project + '/ontology.yaml', domainModel + 'status: legacy_compatibility\n')
  update(index, ' · [产品交互](product-interaction/)', '')
  update(product + '/README.md', ' · [页面](admin-pages.md#页面详情)', '')
  const errors = validateOntology(root).errors.join('\n')
  assert.match(errors, /Map keys must be unique/)
  assert.match(errors, /topic id must be product-interaction/)
  assert.match(errors, /missing navigation link to product-interaction\/README.md/)
  assert.match(errors, /missing navigation link to admin-pages.md/)
})

test('reports invalid primary keys, schema tables, and unresolved cross-topic links', t => {
  const { root, update, project, product } = fixture(t)
  update(project + '/ontology.yaml', 'primaryKey: id', 'primaryKey: missing')
  update(project + '/ontology.yaml', 'tables: [projects]', 'tables: [missing_table]')
  update(product + '/ontology.yaml', 'to: Project', 'to: Unknown')
  const errors = validateOntology(root).errors.join('\n')
  assert.match(errors, /primaryKey refers to unknown property missing/)
  assert.match(errors, /unknown schema table missing_table/)
  assert.match(errors, /unknown link target Unknown/)
})

test('requires each current table to have one catalog row with the matching ontology definition', t => {
  const { root, write, entities } = fixture(t)
  write(entities, '| `projects` | `UnknownProject` | 项目。 |\n| `projects` | — | 重复。 |\n| `project_memberships` | — | 旧表。 |\n')
  const errors = validateOntology(root).errors.join('\n')
  assert.match(errors, /projects does not map to UnknownProject/)
  assert.match(errors, /projects must reference its ontology definition/)
  assert.match(errors, /duplicate data entity table projects/)
  assert.match(errors, /unknown data entity table project_memberships/)
  assert.match(errors, /missing data entity table schema_migrations/)
})

test('accepts a table that persists an ontology link', t => {
  const { root, update, project, entities } = fixture(t)
  update(project + '/ontology.yaml', '    tables: [projects]\n', '')
  update(project + '/ontology.yaml', '    to: Project', '    to: Project\n    tables: [projects]')
  update(entities, '`Project`', '`OwnedProjectLink`')
  assert.deepEqual(validateOntology(root).errors, [])
  update(project + '/ontology.yaml', 'tables: [projects]', 'tables: [missing_table]')
  assert.match(validateOntology(root).errors.join('\n'), /linkTypes\.OwnedProjectLink: unknown schema table missing_table/)
})

test('requires the data entity catalog and navigation to it', t => {
  const { root, update, index, entities } = fixture(t)
  update(index, ' · [数据实体](data-entities.md)', '')
  assert.match(validateOntology(root).errors.join('\n'), /missing navigation link to data-entities\.md/)
  rmSync(join(root, entities))
  assert.match(validateOntology(root).errors.join('\n'), /missing data entity catalog/)
})

test('requires a purpose and local implementation evidence for a support table', t => {
  const { root, update, entities } = fixture(t)
  const support = '| `schema_migrations` | — |'
  const full = `${support} 版本标记。 [实现](projects/README.md) |`
  const onlyPurpose = `${support} 版本标记。 |`
  update(entities, full, onlyPurpose)
  assert.match(validateOntology(root).errors.join('\n'), /schema_migrations must document its purpose and link to implementation/)
  update(entities, onlyPurpose, `${support} [实现](projects/README.md) |`)
  assert.match(validateOntology(root).errors.join('\n'), /schema_migrations must document its purpose and link to implementation/)
})

test('requires nonempty action and function references and rejects duplicates', t => {
  const { root, update, product } = fixture(t)
  const file = product + '/ontology.yaml'
  update(file, '    targets: [Project]\n', '')
  update(file, 'logic: [ResolveProject]', 'logic: []')
  update(file, 'policies: [AuthorizeChanges]', 'policies: AuthorizeChanges')
  update(file, 'linkEffects: [ProjectLink]', 'linkEffects: [ProjectLink, ProjectLink]')
  update(file, '    implementation: resolveProject\n    objects: [Project]\n', '    implementation: resolveProject\n')
  const errors = validateOntology(root).errors.join('\n')
  assert.match(errors, /actionTypes\.UpdateProject: targets must be a non-empty list of IDs/)
  assert.match(errors, /actionTypes\.UpdateProject: logic must be a non-empty list of IDs/)
  assert.match(errors, /actionTypes\.UpdateProject: policies must be a non-empty list of IDs/)
  assert.match(errors, /actionTypes\.UpdateProject: duplicate linkEffects reference ProjectLink/)
  assert.match(errors, /functions\.ResolveProject: objects must be a non-empty list of IDs/)
})

test('resolves action and function objects globally and other action references within their own topic', t => {
  const { root, update, product } = fixture(t)
  const file = product + '/ontology.yaml'
  update(file, 'targets: [Project]', 'targets: [UnknownTarget]')
  update(file, 'logic: [ResolveProject]', 'logic: [LoadProject]')
  update(file, 'policies: [AuthorizeChanges]', 'policies: [CheckProjectOwner]')
  update(file, 'linkEffects: [ProjectLink]', 'linkEffects: [OwnedProjectLink]')
  update(file, '    implementation: resolveProject\n    objects: [Project]', '    implementation: resolveProject\n    objects: [UnknownObject]')
  const errors = validateOntology(root).errors.join('\n')
  assert.match(errors, /actionTypes\.UpdateProject: unknown targets reference UnknownTarget/)
  assert.match(errors, /actionTypes\.UpdateProject: unknown logic reference LoadProject/)
  assert.match(errors, /actionTypes\.UpdateProject: unknown policies reference CheckProjectOwner/)
  assert.match(errors, /actionTypes\.UpdateProject: unknown linkEffects reference OwnedProjectLink/)
  assert.match(errors, /functions\.ResolveProject: unknown objects reference UnknownObject/)
})

test('allows actions without link effects and validates the optional list when provided', t => {
  const { root, update, product } = fixture(t)
  const file = product + '/ontology.yaml'
  update(file, 'linkEffects: [ProjectLink]', 'linkEffects: []')
  assert.deepEqual(validateOntology(root).errors, [])
  update(file, 'linkEffects: []', 'linkEffects: ProjectLink')
  assert.match(validateOntology(root).errors.join('\n'), /linkEffects must be a list of IDs/)
  update(file, '    linkEffects: ProjectLink\n', '')
  assert.deepEqual(validateOntology(root).errors, [])
})

test('reports duplicate object IDs and per-section IDs', t => {
  const { root, write, product } = fixture(t)
  write(product + '/ontology.yaml', productModel + `  - id: Drawers
    scope: 列表
    description: 抽屉。
    rationale: 回到列表。
    evidence: [E2]
objectTypes:
  - id: Project
    description: 项目。
    properties: [{ name: id }]
    primaryKey: id
    evidence: [E2]
`)
  const errors = validateOntology(root).errors.join('\n')
  assert.match(errors, /duplicate recommendations id Drawers/)
  assert.match(errors, /duplicate object type Project/)
})

test('requires scoped facts and recommendations with valid evidence', t => {
  const { root, update, product } = fixture(t)
  update(product + '/ontology.yaml', 'page: /projects', 'page: ""')
  update(product + '/ontology.yaml', 'evidence: [E2]\nrecommendations:', 'evidence: [Unknown]\nrecommendations:')
  update(product + '/ontology.yaml', 'scope: 列表操作', 'scope: ""')
  update(product + '/ontology.yaml', 'rationale: 便于回到列表。\n    evidence: [E2]', 'evidence: []')
  const errors = validateOntology(root).errors.join('\n')
  assert.match(errors, /systemFacts\.ProjectDetail: missing page or feature/)
  assert.match(errors, /unknown evidence ID Unknown/)
  assert.match(errors, /recommendations\.Drawers: missing scope/)
  assert.match(errors, /recommendations\.Drawers: missing rationale/)
  assert.match(errors, /recommendations\.Drawers: evidence must be a non-empty list/)
})

test('reports broken files and headings and rejects normalized detailed-design links', t => {
  const { root, write, product } = fixture(t)
  write('docs/design/draft.md', '# Detail\n')
  write(product + '/admin-pages.md', `## 页面详情

[缺失页面](missing.md)
[缺失标题](#未定义)
[过渡设计](../../%64esign/draft.md#detail)
[过渡设计][design]

[design]: ../../design/draft.md
`)
  const errors = validateOntology(root).errors.join('\n')
  assert.match(errors, /broken link missing\.md/)
  assert.match(errors, /unknown heading #未定义/)
  assert.match(errors, /link to docs\/design is not allowed/)
  assert.match(errors, /link to docs\/design is not allowed: \.\.\/\.\.\/design\/draft.md/)
})

test('reports unknown model fields, duplicate evidence IDs, and explicit YAML design paths', t => {
  const { root, write, update, product } = fixture(t)
  write('docs/design/draft.md', '# Detail\n')
  write(product + '/ontology.yaml', productModel.replace('systemFacts:', 'systemFactz:') +
    'workflow: ../../%64esign/draft.md\n')
  update(product + '/sources.md', '| E2 | [示例](../projects/README.md) |',
    '| E2 | [示例](../projects/README.md) |\n| E2 | 重复的行 |')
  const errors = validateOntology(root).errors.join('\n')
  assert.match(errors, /unknown top-level field systemFactz/)
  assert.match(errors, /duplicate evidence ID E2/)
  assert.match(errors, /reference to docs\/design is not allowed: \.\.\/\.\.\/%64esign\/draft.md/)
})

test('reports missing and malformed files without stopping the other checks', t => {
  const { root, update, project, product } = fixture(t)
  rmSync(join(root, product, 'sources.md'))
  update(project + '/ontology.yaml', domainModel, 'text\n')
  update(product + '/ontology.yaml', 'linkTypes:', 'linkTypes: not-a-list\nremoved:')
  update(product + '/README.md', 'admin-pages.md#页面详情', 'admin-pages.md#%xx')
  const errors = validateOntology(root).errors.join('\n')
  assert.match(errors, /ontology must be a YAML mapping/)
  assert.match(errors, /sources.md: missing topic file/)
  assert.match(errors, /linkTypes must be a list/)
  assert.match(errors, /malformed link admin-pages.md#%xx/)
})
