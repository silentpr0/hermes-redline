import assert from 'node:assert/strict'
import { test } from 'node:test'

import { find, loadPlugin } from './load-plugin.mjs'
import * as react from './stubs/react.mjs'
import * as sdk from './stubs/plugin-sdk.mjs'

const FILE = '/tmp/redline-session.md'
const DOC = '# Review\n\nParagraph.\n'
const OWNER = { connectionId: 'local', profile: 'default' }
const OTHER = { ...OWNER, connectionId: 'remote' }
const openAnnotation = { id: 'a1', kind: 'comment', block: 1, quote: 'Paragraph.', note: 'Check this.', status: 'open' }
const draftAnnotation = { ...openAnnotation, draft: true, note: '' }

async function setup(items = [openAnnotation]) {
  sdk.__reset()
  react.__reset()
  sdk.__setQueryResult('redline:doc', { content: DOC })
  sdk.__setQueryResult('redline:ann', { items })
  globalThis.document ??= { createElement: () => ({ remove() {} }), head: { appendChild() {} } }

  let directive
  let rest = async () => ({})
  const saves = []
  const stops = []
  const plugin = await loadPlugin()
  plugin.default.register({
    rest: (...args) => { saves.push(args); return rest(...args) },
    onDispose(fn) { stops.push(fn) },
    registerMany(entries) { directive = entries.find((entry) => entry.id === 'directive') },
  })
  const card = (sessionId, file = FILE) => {
    const tree = directive.data.render({ attrs: { file }, sessionId })
    return find(tree, (node) => node.type === sdk.Button)[0]
  }
  let key
  const render = () => {
    const root = sdk.host.workspace?.render()
    const pane = root?.type(root.props)
    if (pane?.key !== key) react.__reset()
    key = pane?.key
    if (!pane) return null
    react.__beginRender()
    return pane.type(pane.props)
  }
  const focus = async (...args) => { sdk.__focus(...args); await Promise.resolve() }
  return { card, render, focus, saves, setRest: (fn) => { rest = fn }, dispose: () => stops.forEach((stop) => stop()) }
}

const send = (tree) => find(tree, (node) => node.type === sdk.Button && String(node.props.children).startsWith('Send '))[0]
const pathOf = (tree) => find(tree, (node) => node.props.className === 'rl-path')[0]?.props.title
const draft = (tree) => find(tree, (node) => node.props.a?.draft)[0]?.props
const marker = (tree) => find(tree, (node) => node.props.className === 'rl-marker')[0]

test('only clicked reviews follow focus; wrong, hidden, and unowned views cannot send or poll', async () => {
  const { card, render, focus, saves, dispose } = await setup()
  await focus('session-A', OWNER, 'runtime-A')
  const a = card('session-A')
  const b = card('session-B', '/tmp/b.md')
  assert.equal(sdk.host.workspace, null, 'rendering cards never opens a workspace')
  b.props.onClick()
  card(undefined).props.onClick()
  assert.equal(sdk.host.workspace, null, 'only matching, identified cards can open')
  a.props.onClick()
  const action = send(render())
  const oldRead = sdk.host.queries.at(-1).queryFn
  sdk.host.paneVisibility().set(false)
  assert.equal(render(), null)
  action.props.onClick()
  assert.throws(oldRead, /no longer visible/)
  sdk.host.revealPane()
  sdk.__focus('session-B', OWNER, 'runtime-B')
  action.props.onClick() // Before the microtask closes the workspace.
  assert.throws(oldRead, /no longer visible/)
  assert.equal(saves.length, 0)
  assert.equal(sdk.host.submissions.length, 0)
  await Promise.resolve()
  assert.equal(sdk.host.workspace, null)
  b.props.onClick()
  assert.equal(pathOf(render()), '/tmp/b.md')
  await focus('session-A', OWNER, 'replacement-runtime-A')
  assert.equal(pathOf(render()), FILE)
  assert.equal(sdk.host.workspaces.length, 2, 'switching between eligible chats does not re-front the workspace')
  await send(render()).props.onClick()
  assert.equal(sdk.host.submissions[0].sessionId, 'session-A')
  assert.equal(saves.length, 1)
  await focus('session-A', null)
  assert.equal(render(), null)
  a.props.onClick()
  assert.equal(sdk.host.workspace, null)
  await focus('session-A', OWNER)
  assert.equal(pathOf(render()), FILE)
  sdk.host.workspace.close()
  await focus('session-B', OWNER)
  assert.equal(pathOf(render()), '/tmp/b.md')
  await focus('session-A', OWNER)
  assert.equal(sdk.host.workspace, null, 'manual close disarms that chat')
  dispose()
})

test('drafts survive remounts and stay isolated by chat, profile, connection and file', async () => {
  const { card, render, focus, dispose } = await setup([draftAnnotation])
  await focus('shared-id', OWNER)
  card('shared-id').props.onClick()
  marker(render()).props.onClick()
  draft(render()).onDraftText('draft on A')
  const keyA = sdk.host.queries.at(-1).queryKey
  await focus(null, OWNER)
  assert.equal(render(), null)
  await focus('shared-id', OWNER)
  assert.equal(draft(render()).draftText, 'draft on A')
  for (const [id, owner] of [['chat-B', OWNER], ['shared-id', { ...OWNER, profile: 'other' }], ['shared-id', OTHER]]) {
    await focus(id, owner)
    assert.equal(render(), null)
    card(id).props.onClick()
    marker(render()).props.onClick()
    assert.equal(draft(render()).draftText, '')
    assert.notDeepEqual(sdk.host.queries.at(-1).queryKey.slice(0, -1), keyA.slice(0, -1))
    draft(render()).onDraftText('draft elsewhere')
  }
  await focus('shared-id', OWNER)
  assert.equal(draft(render()).draftText, 'draft on A')
  card('shared-id', '/tmp/another.md').props.onClick()
  assert.equal(pathOf(render()), '/tmp/another.md')
  await focus('chat-B', OWNER)
  await focus('shared-id', OWNER)
  assert.equal(pathOf(render()), '/tmp/another.md')
  card('shared-id').props.onClick()
  assert.equal(draft(render()).draftText, 'draft on A')
  dispose()
})

test('unavailable composer and failed writes keep the draft; late success cannot clear a newer edit', async () => {
  const { card, render, focus, saves, setRest, dispose } = await setup([draftAnnotation])
  await focus(null, OWNER, 'runtime-A')
  card('runtime-A').props.onClick()
  marker(render()).props.onClick()
  assert.equal(send(render()).props.disabled, true, 'drafts are not included in the batch')
  draft(render()).onDraftText('first')
  sdk.host.submitResult = false
  await draft(render()).onSend('a1', 'first')
  assert.equal(sdk.host.submissions[0].sessionId, 'runtime-A')
  assert.equal(saves.length, 0)
  assert.match(sdk.host.errors.at(-1), /target chat is unavailable/)
  assert.equal(draft(render()).draftText, 'first')
  setRest(async () => { throw new Error('unavailable') })
  await draft(render()).onSaveDraft('a1', 'first')
  assert.equal(draft(render()).draftText, 'first')
  let finish
  setRest(() => new Promise((resolve) => { finish = resolve }))
  const pending = draft(render()).onSaveDraft('a1', 'first')
  await focus('session-B', OWNER)
  assert.equal(render(), null)
  await focus(null, OWNER, 'runtime-A')
  draft(render()).onDraftText('newer')
  finish()
  await pending
  assert.equal(draft(render()).draftText, 'newer')
  assert.equal(saves.at(-1)[1].body.items[0].note, 'first')
  dispose()
})

test('a newly selected draft is local until added, even across a pane close', async () => {
  const { card, render, focus, saves, dispose } = await setup([])
  await focus('session-A')
  const a = card('session-A')
  a.props.onClick()
  const tree = render()
  const doc = find(tree, (node) => node.props.className === 'rl-doc')[0]
  const main = find(tree, (node) => node.props.className === 'rl-main')[0]
  const rect = { top: 100, left: 0, right: 90, bottom: 120, width: 600, height: 500 }
  const block = { dataset: { rlBlock: '1' }, contains: () => true, getBoundingClientRect: () => rect }
  const text = { nodeType: 3, nodeValue: 'Paragraph.', parentElement: { closest: () => block } }
  block.childNodes = [text]
  doc.props.ref.current = { contains: () => true, querySelector: () => block }
  main.props.ref.current = { getBoundingClientRect: () => rect }
  const range = { startContainer: text, endContainer: text, startOffset: 0, endOffset: 10, getBoundingClientRect: () => rect }
  const prevWindow = globalThis.window
  globalThis.window = { getSelection: () => ({ toString: () => 'Paragraph.', rangeCount: 1, getRangeAt: () => range, removeAllRanges() {} }) }
  try {
    doc.props.onMouseUp()
    find(render(), (node) => node.props.children === '◆ comment')[0].props.onClick()
    const selected = draft(render())
    assert.equal(selected.a.quote, 'Paragraph.')
    selected.onDraftText('Local note')
    assert.equal(saves.length, 0)
    sdk.host.workspace.close()
    a.props.onClick()
    const restored = draft(render())
    assert.equal(restored.draftText, 'Local note')
    await restored.onSaveDraft(restored.a.id, restored.draftText)
    assert.equal(draft(render()), undefined)
    assert.equal(saves[0][1].body.items[0].note, 'Local note')
    assert.equal(saves[0][1].body.items[0].draft, undefined)
  } finally {
    globalThis.window = prevWindow
    dispose()
  }
})

test('legacy ambient REST fails closed when the active backend is not the focused owner', async () => {
  const { gatewayProfile } = sdk.host.state
  delete sdk.host.state.gatewayProfile
  const { card, focus, render, dispose } = await setup()
  try {
    await focus('session-A', OTHER)
    card('session-A').props.onClick()
    assert.equal(render(), null)
    sdk.host.state.connectionId.set(OTHER.connectionId)
    card('session-A').props.onClick()
    assert.equal(pathOf(render()), FILE)
    sdk.host.state.profile.set('another')
    await Promise.resolve()
    assert.equal(render(), null)
  } finally {
    dispose()
    sdk.host.state.gatewayProfile = gatewayProfile
    sdk.host.state.connectionId.set(OWNER.connectionId)
    sdk.host.state.profile.set(OWNER.profile)
  }
})
