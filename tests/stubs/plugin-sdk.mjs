// Stand-ins for the Desktop plugin SDK surface desktop/plugin.js imports. Components are element
// types only (nothing renders them); host and useQuery are wired so the pane's render path runs.
const query_results = new Map()

export function __setQueryResult(key, value) {
  query_results.set(key, value)
}

export function __reset() {
  query_results.clear()
  host.workspaces.length = 0
  host.submissions.length = 0
  host.errors.length = 0
  host.queries.length = 0
  host.workspace = null
  visibility.set(false)
  __focus('test-session')
  host.submitResult = true
}

export const STATUSBAR_AREAS = { right: 'statusbar.right' }
export const TRANSCRIPT_DIRECTIVE_AREA = 'transcript.directive'

export const Badge = function Badge() {}
export const Button = function Button() {}
export const Codicon = function Codicon() {}
export const Input = function Input() {}
export const MessageTextContent = function MessageTextContent() {}
export const Textarea = function Textarea() {}

export function atom(value) {
  const listeners = new Set()
  return {
    get: () => value,
    set(next) { value = next; listeners.forEach((listen) => listen(next)) },
    listen(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
}
export const queryClient = { setQueryData: (key, data) => query_results.set(JSON.stringify(key), data), invalidateQueries() {} }
export const useValue = (state) => state.get()
export const useQuery = (options) => {
  host.queries.push(options)
  const { queryKey } = options
  return { data: query_results.get(JSON.stringify(queryKey)) ?? query_results.get(queryKey[0]), isPending: false, isError: false }
}

const visibility = atom(false)
export function __focus(id, owner = { connectionId: 'local', profile: 'default' }, runtime = id) {
  host.state.focusedSessionId.set(runtime)
  host.state.focusedStoredSessionId.set(id)
  host.state.focusedSessionOwner.set(owner)
}

export const host = {
  workspaces: [],
  submissions: [],
  errors: [],
  queries: [],
  workspace: null,
  submitResult: true,
  notify() {},
  notifyError(message) { host.errors.push(message) },
  composer: { submit: (sessionId, message) => {
    host.submissions.push({ sessionId, message })
    return host.submitResult
  } },
  state: { focusedSessionId: atom(null), focusedStoredSessionId: atom(null), focusedSessionOwner: atom(null),
    gatewayProfile: atom('default'), connectionId: atom('local'), profile: atom('default') },
  paneVisibility: () => visibility,
  revealPane: () => visibility.set(true),
  openWorkspace(_id, options) {
    const close = () => {
      host.workspace = null // The real disposer removes by pane ID, even if called stale.
      visibility.set(false)
      options.onClose()
    }
    host.workspaces.push(options)
    host.workspace = { ...options, close }
    visibility.set(true)
    return close
  },
}
