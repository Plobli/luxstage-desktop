const net = require('node:net')
const { encodeFramed, decode, FrameReader, SlipReader, detectFraming } = require('./osc')

const DEFAULT_PORT = 3037
const CONNECT_TIMEOUT_MS = 5000
const IDLE_TIMEOUT_MS = 4000
// Eos meldet sich beim Verbinden von selbst; kommt nichts, wird OSC 1.0 (Längenpräfix) angenommen.
const DETECT_TIMEOUT_MS = 1500
const MAX_RETRIES = 3
// So viele Kreise höchstens gleichzeitig angefragt: Eos verwirft Anfragen, wenn tausende auf einmal kommen.
const PATCH_WINDOW = 50

// Holt Patch (Kreis, Adresse, Label, Gerät, Notiz) per OSC vom Pult.
// Ablauf: Filter setzen, /eos/get/patch/count, dann index/<i> je Kreis, höchstens PATCH_WINDOW offen.
// Eos antwortet je Index mit list + notes + augment3d; gezählt wird je Kreis/Part.
// Bei Stillstand werden genau die Indizes erneut angefragt, zu denen die Antwort fehlt.
// Eos schickt den Namen der geladenen Vorstellung nach /eos/subscribe.
const SHOW_NAME = '/eos/out/show/name'

function fetchPatch({ host, port = DEFAULT_PORT, onProgress }) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port })
    let reader = null
    let framing = null
    let detectTimer = null
    const entries = new Map()
    const notes = new Map()
    const answered = new Set()
    const noted = new Set()
    // Offene Anfragen je Index: was noch fehlt ('list', 'notes'). Eos nennt den Index als erste Zahl jeder Antwort.
    const open = new Map()
    let next = 0
    let expected = null
    let retries = 0
    let idleTimer = null
    let settled = false
    let showName = ''

    const send = (address, ...args) => socket.write(encodeFramed(framing, address, ...args))

    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(idleTimer)
      clearTimeout(detectTimer)
      socket.destroy()
      if (error) return reject(error)
      const patch = [...entries.values()]
        .map(e => ({ ...e, notes: notes.get(e.channel) ?? '' }))
        .sort((a, b) => Number(a.channel) - Number(b.channel))
      resolve({ patch, expected: expected ?? 0, complete: answered.size >= (expected ?? 0), showName })
    }

    const armIdle = (ms = IDLE_TIMEOUT_MS) => {
      clearTimeout(idleTimer)
      idleTimer = setTimeout(onIdle, ms)
    }

    const onIdle = () => {
      if (expected === null) return finish(new Error('Keine Antwort vom Pult (Eos OSC-TCP aktiv?)'))
      if (retries < MAX_RETRIES && open.size) {
        retries++
        for (const i of open.keys()) request(i)
        return armIdle()
      }
      finish()
    }

    const request = (i) => send('/eos/get/patch/index/' + i)
    const fill = () => {
      while (next < expected && open.size < PATCH_WINDOW) {
        open.set(next, new Set(['list', 'notes']))
        request(next++)
      }
    }
    const settle = (index, kind) => {
      const missing = open.get(index)
      if (!missing) return
      missing.delete(kind)
      if (missing.size) return
      open.delete(index)
      retries = 0
      fill()
    }

    const maybeDone = () => {
      if (expected !== null && answered.size >= expected && noted.size >= expected) finish()
    }

    socket.setTimeout(CONNECT_TIMEOUT_MS, () => {
      if (!socket.connecting) return
      finish(new Error(`Pult nicht erreichbar (${host}:${port})`))
    })
    socket.on('error', (err) => finish(new Error(`Verbindung fehlgeschlagen: ${err.message}`)))
    socket.on('close', () => finish())

    const start = (mode) => {
      if (framing) return
      framing = mode
      reader = mode === 'slip' ? new SlipReader() : new FrameReader()
      send('/eos/subscribe', 1)
      send('/eos/filter/add', '/eos/out/get/patch/*', SHOW_NAME)
      send('/eos/get/patch/count')
      armIdle(CONNECT_TIMEOUT_MS)
    }

    socket.on('connect', () => {
      socket.setTimeout(0)
      detectTimer = setTimeout(() => start('length'), DETECT_TIMEOUT_MS)
    })

    socket.on('data', (chunk) => {
      if (!framing) {
        clearTimeout(detectTimer)
        start(detectFraming(chunk))
      }
      for (const raw of reader.push(chunk)) {
        const msg = decode(raw)
        if (!msg) continue
        if (msg.address === SHOW_NAME) { showName = msg.strings[0] ?? ''; continue }
        if (msg.address === '/eos/out/get/patch/count') {
          expected = msg.ints[0] ?? 0
          if (expected === 0) return finish()
          fill()
          armIdle()
          continue
        }
        if (!msg.address.startsWith('/eos/out/get/patch/')) continue
        const parts = msg.address.slice('/eos/out/get/patch/'.length).split('/')
        const channel = parseInt(parts[0], 10)
        const part = parseInt(parts[1], 10)
        if (Number.isNaN(channel) || Number.isNaN(part)) continue
        const key = `${channel}/${part}`
        const kind = parts[2] ?? ''
        if (kind === 'list') {
          // Strings: UID, Label, Hersteller, Modell. Ints: Index, Adresse, ...
          if (!answered.has(key) && part <= 1) {
            const [, label = '', manufacturer = '', model = '', gel = '', ...texts] = msg.strings
            // Gel und Text1–10 (Strings 4–14); wie die CSV-Spalten benannt.
            const fields = { gel }
            for (let n = 1; n <= 10; n++) fields['text' + n] = texts[n - 1] ?? ''
            entries.set(String(channel), {
              channel: String(channel),
              address: msg.ints[1] ? String(msg.ints[1]) : '',
              label,
              manufacturer,
              model,
              fields,
            })
          }
          answered.add(key)
          settle(msg.ints[0], 'list')
        } else if (kind === 'notes') {
          noted.add(key)
          settle(msg.ints[0], 'notes')
          if (part <= 1 && msg.strings[1]) notes.set(String(channel), msg.strings[1])
        } else if (kind === '') {
          answered.add(key)
          noted.add(key)
          settle(msg.ints[0], 'list')
          settle(msg.ints[0], 'notes')
        }
        if (expected !== null) onProgress?.(Math.min(answered.size, expected), expected)
        armIdle()
        maybeDone()
      }
    })
  })
}

// Kreisliste aus Eos-Argumenten: Ints sind einzelne Kreise, Strings außer der UID Bereiche wie "11-12".
function channelsFromArgs(ints, ranges) {
  const out = new Set(ints)
  for (const r of ranges) {
    for (const part of r.match(/\d+\s*-\s*\d+|\d+/g) ?? []) {
      const m = part.match(/^(\d+)\s*-\s*(\d+)$/)
      if (!m) { out.add(Number(part)); continue }
      for (let n = Number(m[1]); n <= Number(m[2]) && n - Number(m[1]) < 10000; n++) out.add(n)
    }
  }
  return [...out].filter(n => n > 0).sort((a, b) => a - b)
}

// Holt Gruppen (Nummer, Label, Kreise) per OSC vom Pult: /eos/get/group/count, dann index/<i>.
// Eos antwortet je Gruppe mit .../<nr>/list (UID, Label) und .../<nr>/channels/list (UID, Kreise).
function fetchGroups({ host, port = DEFAULT_PORT, onProgress }) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port })
    let reader = null
    let framing = null
    let detectTimer = null
    const groups = new Map()
    const listed = new Set()
    const channed = new Set()
    let expected = null
    let retries = 0
    let idleTimer = null
    let settled = false

    const send = (address, ...args) => socket.write(encodeFramed(framing, address, ...args))

    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(idleTimer)
      clearTimeout(detectTimer)
      socket.destroy()
      if (error) return reject(error)
      const list = [...groups.values()].sort((a, b) => Number(a.number) - Number(b.number))
      resolve({ groups: list, expected: expected ?? 0, complete: listed.size >= (expected ?? 0) })
    }

    const armIdle = (ms = IDLE_TIMEOUT_MS) => {
      clearTimeout(idleTimer)
      idleTimer = setTimeout(onIdle, ms)
    }

    const onIdle = () => {
      if (expected === null) return finish(new Error('Keine Antwort vom Pult (Eos OSC-TCP aktiv?)'))
      if ((listed.size < expected || channed.size < listed.size) && retries < MAX_RETRIES) {
        retries++
        for (let i = 0; i < expected; i++) send('/eos/get/group/index/' + i)
        return armIdle()
      }
      finish()
    }

    const maybeDone = () => {
      if (expected !== null && listed.size >= expected && channed.size >= expected) finish()
    }

    socket.setTimeout(CONNECT_TIMEOUT_MS, () => {
      if (!socket.connecting) return
      finish(new Error(`Pult nicht erreichbar (${host}:${port})`))
    })
    socket.on('error', (err) => finish(new Error(`Verbindung fehlgeschlagen: ${err.message}`)))
    socket.on('close', () => finish())

    const start = (mode) => {
      if (framing) return
      framing = mode
      reader = mode === 'slip' ? new SlipReader() : new FrameReader()
      send('/eos/subscribe', 1)
      send('/eos/filter/add', '/eos/out/get/group/*')
      send('/eos/get/group/count')
      armIdle(CONNECT_TIMEOUT_MS)
    }

    socket.on('connect', () => {
      socket.setTimeout(0)
      detectTimer = setTimeout(() => start('length'), DETECT_TIMEOUT_MS)
    })

    socket.on('data', (chunk) => {
      if (!framing) {
        clearTimeout(detectTimer)
        start(detectFraming(chunk))
      }
      for (const raw of reader.push(chunk)) {
        const msg = decode(raw)
        if (!msg) continue
        if (msg.address === '/eos/out/get/group/count') {
          expected = msg.ints[0] ?? 0
          if (expected === 0) return finish()
          for (let i = 0; i < expected; i++) send('/eos/get/group/index/' + i)
          armIdle()
          continue
        }
        if (!msg.address.startsWith('/eos/out/get/group/')) continue
        const parts = msg.address.slice('/eos/out/get/group/'.length).split('/')
        const number = parseInt(parts[0], 10)
        if (Number.isNaN(number)) continue
        const entry = groups.get(String(number)) ?? { number: String(number), label: '', channels: [] }
        groups.set(String(number), entry)
        if (parts[1] === 'list') {
          entry.label = msg.strings[1] ?? ''
          listed.add(number)
        } else if (parts[1] === 'channels') {
          entry.channels = channelsFromArgs(msg.ints.slice(1), msg.strings.slice(1))
          channed.add(number)
        }
        if (expected !== null) onProgress?.(Math.min(listed.size, expected), expected)
        armIdle()
        maybeDone()
      }
    })
  })
}

const CSV_FIRST_TIMEOUT_MS = 20000
const CSV_IDLE_TIMEOUT_MS = 8000
const CSV_MAX_BYTES = 64 * 1024 * 1024

// Holt den Show-Export als CSV per OSC: /eos/get/csv, Antwort /eos/out/get/csv = <offset>, <filesize>, <blob>.
// Eos kann die Datei in mehreren Stücken schicken; zusammengesetzt wird nach offset, fertig bei filesize Bytes.
// Inhalt wie Datei › Export › CSV (START_LEVELS: Pegel aus Cues, Submastern usw.).
function fetchCsv({ host, port = DEFAULT_PORT, onProgress }) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port })
    let reader = null
    let framing = null
    let detectTimer = null
    let idleTimer = null
    let settled = false
    let total = null
    const pieces = new Map()
    let received = 0
    let showName = ''

    const send = (address, ...args) => socket.write(encodeFramed(framing, address, ...args))

    const finish = (error, data) => {
      if (settled) return
      settled = true
      clearTimeout(idleTimer)
      clearTimeout(detectTimer)
      socket.destroy()
      if (error) return reject(error)
      resolve(data)
    }

    const assemble = () => {
      const out = Buffer.alloc(total)
      for (const [offset, buf] of pieces) buf.copy(out, offset, 0, Math.min(buf.length, total - offset))
      return out
    }

    const covered = () => {
      // Lückenlos ab 0 bis total?
      let pos = 0
      for (const offset of [...pieces.keys()].sort((a, b) => a - b)) {
        if (offset > pos) return false
        pos = Math.max(pos, offset + pieces.get(offset).length)
      }
      return total !== null && pos >= total
    }

    const armIdle = (ms) => {
      clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        if (total === null) return finish(new Error('Pult liefert keine CSV (Eos OSC-TCP aktiv? Eos-Version unterstützt /eos/get/csv?)'))
        finish(new Error(`CSV unvollständig (${received} von ${total} Bytes), bitte erneut abrufen`))
      }, ms)
    }

    socket.setTimeout(CONNECT_TIMEOUT_MS, () => {
      if (!socket.connecting) return
      finish(new Error(`Pult nicht erreichbar (${host}:${port})`))
    })
    socket.on('error', (err) => finish(new Error(`Verbindung fehlgeschlagen: ${err.message}`)))
    socket.on('close', () => {
      if (total !== null && covered()) return finish(null, { csv: assemble(), size: total, showName })
      finish(new Error('Verbindung zum Pult beendet, bevor die CSV vollständig war'))
    })

    const start = (mode) => {
      if (framing) return
      framing = mode
      reader = mode === 'slip' ? new SlipReader() : new FrameReader()
      // Showname: Eos schickt /eos/out/show/name nach dem Abonnieren.
      send('/eos/filter/add', '/eos/out/get/csv', '/eos/out/show/name')
      send('/eos/subscribe', 1)
      send('/eos/get/csv')
      armIdle(CSV_FIRST_TIMEOUT_MS)
    }

    socket.on('connect', () => {
      socket.setTimeout(0)
      detectTimer = setTimeout(() => start('length'), DETECT_TIMEOUT_MS)
    })

    socket.on('data', (chunk) => {
      if (!framing) {
        clearTimeout(detectTimer)
        start(detectFraming(chunk))
      }
      for (const raw of reader.push(chunk)) {
        const msg = decode(raw)
        if (msg?.address === SHOW_NAME) { showName = msg.strings[0] ?? ''; continue }
        if (!msg || msg.address !== '/eos/out/get/csv') continue
        const [offset = 0, size = 0] = msg.ints
        const blob = msg.blobs?.[0]
        if (!blob || size <= 0 || size > CSV_MAX_BYTES || offset < 0 || offset >= size) continue
        if (total === null) total = size
        if (!pieces.has(offset)) {
          pieces.set(offset, Buffer.from(blob))
          received += blob.length
        }
        onProgress?.(Math.min(received, total), total)
        if (covered()) return finish(null, { csv: assemble(), size: total, showName })
        armIdle(CSV_IDLE_TIMEOUT_MS)
      }
    })
  })
}

module.exports = { fetchPatch, fetchGroups, fetchCsv, channelsFromArgs, DEFAULT_PORT }
