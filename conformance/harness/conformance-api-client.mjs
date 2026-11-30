// A chapter 7 client addressed by path template, as `7-http-api.yaml` names
// its paths: request('GET', '/libraries/{address}', { address }). Every
// (method, template) sent is recorded so the coverage case can fail when an
// implementation passes without some endpoint ever being exercised.
//
// node --test runs each case file in its own process, so an in-memory record
// cannot reach the coverage case. When RECORD_CONFORMANCE_COVERAGE_FILE is
// set, each operation is also appended to that file as one JSON line,
// {"method":"GET","template":"/libraries/{address}"}; the coverage case reads
// the file the whole run appended to.

import { randomBytes } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { request as http_request } from 'node:http'

const sent_operations = new Set()

const record_operation = (method, template) => {
  const line = JSON.stringify({ method, template })
  if (sent_operations.has(line)) return
  sent_operations.add(line)
  const coverage_file = process.env.RECORD_CONFORMANCE_COVERAGE_FILE
  if (coverage_file !== undefined && coverage_file !== '') appendFileSync(coverage_file, `${line}\n`)
}

export const expand_path_template = (template, path_parameters = {}) =>
  template.replace(/\{([a-z_]+)\}/g, (_placeholder, name) => {
    const value = path_parameters[name]
    if (value === undefined) throw new Error(`${template} needs the path parameter ${name}`)
    return encodeURIComponent(String(value))
  })

// Percent-encodes every value (a space as %20, not URLSearchParams' +), the
// RFC 3986 form an OpenAPI form-style query parameter takes.
const query_string = (query) => {
  if (query === undefined) return ''
  const pairs = []
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined) continue
    for (const item of Array.isArray(value) ? value : [value]) pairs.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(item))}`)
  }
  return pairs.length === 0 ? '' : `?${pairs.join('&')}`
}

const read_body = async (response, response_type) => {
  const content_type = response.headers.get('content-type') ?? ''
  const type = response_type ?? (content_type.includes('json') ? 'json' : 'text')
  if (type === 'bytes') return new Uint8Array(await response.arrayBuffer())
  const text = await response.text()
  if (type === 'json' && text !== '') return JSON.parse(text)
  return text
}

// `json` sends a JSON body and `form` a FormData (multipart) body. `token`
// sends Authorization: Bearer; null sends none even when the client has one.
export const create_api_client = ({ base_url, token } = {}) => {
  const request = async (method, template, path_parameters = {}, {
    query,
    json,
    form,
    token: request_token = token,
    headers = {},
    response_type
  } = {}) => {
    record_operation(method, template)
    const request_headers = { ...headers }
    if (request_token !== undefined && request_token !== null) request_headers.authorization = `Bearer ${request_token}`
    let body
    if (json !== undefined) {
      request_headers['content-type'] = 'application/json'
      body = JSON.stringify(json)
    } else if (form !== undefined) {
      body = form
    }
    const url = `${base_url}${expand_path_template(template, path_parameters)}${query_string(query)}`
    const response = await fetch(url, { method, headers: request_headers, body })
    return { status: response.status, headers: response.headers, body: await read_body(response, response_type) }
  }

  return {
    base_url,
    request,
    open_event_socket: async (options = {}) => await open_event_socket({ base_url, token, ...options })
  }
}

// Opens /api/ws offering the `record` subprotocol and, with a token,
// `bearer.<token>` (7-http-api.yaml, x-websocket-events). Rejects when the
// upgrade is refused. Events are buffered, so a wait that starts after an
// event arrived still sees it. A frame that is not JSON fails every pending
// and later wait rather than throwing in the listener, and the socket
// closing fails the pending waits, so no wait timer outlives the socket.
export const open_event_socket = async ({ base_url, token, timeout_ms = 10_000 }) => {
  const url = `${base_url.replace(/^http/, 'ws')}/ws`
  const protocols = token === undefined || token === null ? ['record'] : ['record', `bearer.${token}`]
  const socket = new WebSocket(url, protocols)
  const events = []
  const waiters = new Set()
  let failure

  const fail_every_waiter = (error) => {
    for (const waiter of [...waiters]) waiter.fail(error)
  }
  socket.addEventListener('message', (message) => {
    let event
    try {
      event = JSON.parse(String(message.data))
    } catch (error) {
      failure ??= new Error(`a /api/ws frame is not JSON (${error.message}): ${String(message.data).slice(0, 200)}`)
      fail_every_waiter(failure)
      return
    }
    events.push(event)
    for (const waiter of [...waiters]) waiter.see(event)
  })
  const closed = new Promise((resolve) => {
    socket.addEventListener('close', (event) => {
      fail_every_waiter(failure ?? new Error(`the /api/ws socket closed (code ${event.code})`))
      resolve({ code: event.code, reason: event.reason })
    })
  })

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error(`WebSocket ${url} did not open within ${timeout_ms} ms`)) }, timeout_ms)
    socket.addEventListener('open', () => { clearTimeout(timer); resolve() })
    // Node's WebSocket reports a refused upgrade as an error event and may never close.
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`WebSocket upgrade to ${url} was refused`)) })
    closed.then(({ code }) => { clearTimeout(timer); reject(new Error(`WebSocket upgrade to ${url} was refused (close code ${code})`)) })
  })

  const wait_for_event = async (type, { matches = () => true, timeout_ms: wait_timeout_ms = 30_000 } = {}) => {
    const is_wanted = (event) => event.type === type && matches(event.payload)
    const earlier = events.find(is_wanted)
    if (earlier !== undefined) return earlier
    if (failure !== undefined) throw failure
    if (socket.readyState === WebSocket.CLOSED) throw new Error(`no ${type} event before the /api/ws socket closed`)
    return await new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer)
        waiters.delete(waiter)
      }
      const timer = setTimeout(() => {
        finish()
        reject(new Error(`no ${type} event within ${wait_timeout_ms} ms`))
      }, wait_timeout_ms)
      const waiter = {
        see: (event) => {
          if (!is_wanted(event)) return
          finish()
          resolve(event)
        },
        fail: (error) => {
          finish()
          reject(error)
        }
      }
      waiters.add(waiter)
    })
  }

  return {
    socket,
    protocol: socket.protocol,
    events,
    closed,
    wait_for_event,
    close: async () => {
      if (socket.readyState !== WebSocket.CLOSED) socket.close()
      return await closed
    }
  }
}

// The HTTP status a /api/ws upgrade gets (101 when accepted), which the
// WebSocket API does not expose for a refused upgrade.
export const event_socket_upgrade_status = async ({ base_url, token, timeout_ms = 10_000 }) => {
  const protocols = token === undefined || token === null ? 'record' : `record, bearer.${token}`
  return await new Promise((resolve, reject) => {
    const upgrade = http_request(`${base_url}/ws`, {
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': randomBytes(16).toString('base64'),
        'sec-websocket-protocol': protocols
      },
      timeout: timeout_ms
    })
    upgrade.once('upgrade', (_response, socket) => { socket.destroy(); resolve(101) })
    upgrade.once('response', (response) => { response.resume(); resolve(response.statusCode) })
    upgrade.once('timeout', () => { upgrade.destroy(new Error(`no answer to the upgrade within ${timeout_ms} ms`)) })
    upgrade.once('error', reject)
    upgrade.end()
  })
}
